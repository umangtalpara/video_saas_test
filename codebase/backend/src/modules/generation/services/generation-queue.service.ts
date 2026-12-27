import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { ProjectsRepository } from '../../projects/projects.repository';
import { ProvidersRepository } from '../../providers/providers.repository';
import { SceneProcessorService } from './scene-processor.service';
import { ProjectStatus } from '../../projects/schemas/project.schema';
import { SceneStatus } from '../../projects/schemas/scene.schema';
import { RetrySceneDto } from '../dto/retry-scene.dto';

const MAX_CONCURRENT_SCENES = 2;

@Injectable()
export class GenerationQueueService {
  private readonly logger = new Logger(GenerationQueueService.name);
  private readonly activeSceneIds = new Set<string>();
  private isProcessingTick = false;

  constructor(
    private readonly projectsRepository: ProjectsRepository,
    private readonly sceneProcessor: SceneProcessorService,
    @Optional() private readonly providersRepository?: ProvidersRepository,
  ) {}

  private async assertProviderEnabled(providerId?: string): Promise<void> {
    if (!providerId || providerId === 'mock' || !this.providersRepository) {
      return;
    }
    const provider = await this.providersRepository.findProviderById(providerId);
    if (provider && (!provider.isEnabled || provider.isMaintenance)) {
      throw new ForbiddenException(
        `Provider "${providerId}" is currently disabled or under maintenance by the platform administrator.`,
      );
    }
  }

  public getQueueStats(): { activeCount: number; maxConcurrency: number } {
    return {
      activeCount: this.activeSceneIds.size,
      maxConcurrency: MAX_CONCURRENT_SCENES,
    };
  }

  public async startProjectGeneration(projectId: string, userId: string): Promise<void> {
    const project = await this.projectsRepository.findByIdAndUser(projectId, userId);
    if (!project) throw new NotFoundException('Project not found');

    await this.assertProviderEnabled(project.providerId);

    const scenes = await this.projectsRepository.findScenesForProject(projectId);
    if (scenes.length === 0) {
      throw new BadRequestException('Project has no scenes to generate');
    }

    await this.projectsRepository.updateByIdAndUser(projectId, userId, {
      status: ProjectStatus.QUEUED,
      errorMessage: '',
    });

    for (const scene of scenes) {
      if (scene.status !== SceneStatus.COMPLETED) {
        await this.projectsRepository.updateScene(
          scene._id.toString(),
          projectId,
          userId,
          {
            status: SceneStatus.QUEUED,
            errorMessage: '',
            providerId: project.providerId,
            modelId: project.modelId,
          },
        );
      }
    }

    this.logger.log(`Project ${projectId} queued for video generation with ${scenes.length} scenes`);
    setImmediate(() => this.processQueueTick());
  }

  public async retryScene(
    projectId: string,
    sceneId: string,
    userId: string,
    overrides?: RetrySceneDto,
  ): Promise<void> {
    const project = await this.projectsRepository.findByIdAndUser(projectId, userId);
    if (!project) throw new NotFoundException('Project not found');

    const scenes = await this.projectsRepository.findScenesForProject(projectId);
    const scene = scenes.find((s) => s._id.toString() === sceneId);
    if (!scene) throw new NotFoundException('Scene not found in project');

    const targetProviderId = overrides?.providerId?.trim() || scene.providerId || project.providerId;
    await this.assertProviderEnabled(targetProviderId);

    const updatePayload: Record<string, unknown> = {
      status: SceneStatus.QUEUED,
      errorMessage: '',
    };

    if (overrides?.visualPrompt !== undefined) {
      const trimmed = overrides.visualPrompt.trim();
      if (!trimmed) {
        throw new BadRequestException('Visual prompt cannot be empty');
      }
      updatePayload['visualPrompt'] = trimmed;
    }

    if (overrides?.negativePrompt !== undefined) {
      updatePayload['negativePrompt'] = overrides.negativePrompt.trim();
    }

    if (overrides?.providerId !== undefined) {
      updatePayload['providerId'] = overrides.providerId.trim();
    }

    if (overrides?.modelId !== undefined) {
      updatePayload['modelId'] = overrides.modelId.trim();
    }

    await this.projectsRepository.updateScene(sceneId, projectId, userId, updatePayload);

    if (project.status === ProjectStatus.FAILED) {
      await this.projectsRepository.updateByIdAndUser(projectId, userId, {
        status: ProjectStatus.GENERATING,
        errorMessage: '',
      });
    }

    setImmediate(() => this.processQueueTick());
  }

  public async cancelProject(projectId: string, userId: string): Promise<void> {
    const project = await this.projectsRepository.findByIdAndUser(projectId, userId);
    if (!project) throw new NotFoundException('Project not found');

    const scenes = await this.projectsRepository.findScenesForProject(projectId);
    for (const scene of scenes) {
      if (scene.status === SceneStatus.QUEUED) {
        await this.projectsRepository.updateScene(
          scene._id.toString(),
          projectId,
          userId,
          { status: SceneStatus.DRAFT },
        );
      }
    }

    await this.projectsRepository.updateByIdAndUser(projectId, userId, {
      status: ProjectStatus.FAILED,
      errorMessage: 'Generation cancelled by user',
    });
  }

  @Interval(3000)
  public async handleInterval(): Promise<void> {
    await this.processQueueTick();
  }

  public async processQueueTick(): Promise<void> {
    if (this.isProcessingTick) return;
    this.isProcessingTick = true;

    try {
      if (this.activeSceneIds.size >= MAX_CONCURRENT_SCENES) return;

      const targetProjects = await this.projectsRepository.findProjectsByStatuses([
        ProjectStatus.QUEUED,
        ProjectStatus.GENERATING,
      ]);

      for (const project of targetProjects) {
        if (this.activeSceneIds.size >= MAX_CONCURRENT_SCENES) break;

        const projectId = project._id.toString();
        const scenes = await this.projectsRepository.findScenesForProject(projectId);
        const nextScene = scenes.find(
          (s) => s.status === SceneStatus.QUEUED && !this.activeSceneIds.has(s._id.toString()),
        );

        if (nextScene) {
          const sceneId = nextScene._id.toString();
          const providerId = nextScene.providerId || project.providerId;
          try {
            await this.assertProviderEnabled(providerId);
          } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : 'Provider disabled';
            await this.projectsRepository.updateScene(sceneId, projectId, project.userId.toString(), {
              status: SceneStatus.FAILED,
              errorMessage: msg,
            });
            await this.projectsRepository.updateByIdAndUser(projectId, project.userId.toString(), {
              status: ProjectStatus.FAILED,
              errorMessage: msg,
            });
            continue;
          }

          this.activeSceneIds.add(sceneId);
          if (project.status === ProjectStatus.QUEUED) {
            await this.projectsRepository.updateByIdAndUser(projectId, project.userId.toString(), {
              status: ProjectStatus.GENERATING,
            });
          }

          this.sceneProcessor
            .executeScene(nextScene, project)
            .finally(() => {
              this.activeSceneIds.delete(sceneId);
              setImmediate(() => this.processQueueTick());
            });
        }
      }
    } catch (err: unknown) {
      this.logger.error(`Error in generation queue tick: ${err}`);
    } finally {
      this.isProcessingTick = false;
    }
  }
}
