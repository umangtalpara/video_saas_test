import { Injectable, Logger } from '@nestjs/common';
import { ProjectsRepository } from '../../projects/projects.repository';
import { ProviderAdapterRegistry } from '../adapters/provider-adapter.registry';
import { ProviderError } from '../adapters/errors/provider-error';
import { ProviderConnectionsService } from '../../provider-connections/provider-connections.service';
import { SafeDownloaderService } from './safe-downloader.service';
import { MediaInspectorService } from '../../media/services/media-inspector.service';
import { S3StorageService } from '../../media/services/s3-storage.service';
import { MediaRepository } from '../../media/media.repository';
import { VideoAssemblyService } from '../../media/services/video-assembly.service';
import { AssetType } from '../../media/schemas/media-asset.schema';
import { VideoSceneDocument, SceneStatus } from '../../projects/schemas/scene.schema';
import { VideoProjectDocument, ProjectStatus } from '../../projects/schemas/project.schema';
import { DecryptedCredentials, ProviderUsageMetadata } from '../adapters/interfaces/video-provider-adapter.interface';
import { UsageService } from '../../usage/usage.service';
import { UsageOperation, UsageStatus } from '../../usage/schemas/provider-usage.schema';

@Injectable()
export class SceneProcessorService {
  private readonly logger = new Logger(SceneProcessorService.name);

  constructor(
    private readonly projectsRepository: ProjectsRepository,
    private readonly adapterRegistry: ProviderAdapterRegistry,
    private readonly providerConnectionsService: ProviderConnectionsService,
    private readonly safeDownloader: SafeDownloaderService,
    private readonly mediaInspector: MediaInspectorService,
    private readonly s3Storage: S3StorageService,
    private readonly mediaRepository: MediaRepository,
    private readonly videoAssembly: VideoAssemblyService,
    private readonly usageService?: UsageService,
  ) {}

  public async getCredentials(project: VideoProjectDocument): Promise<DecryptedCredentials> {
    const providerId = project.providerId || 'mock';
    if (providerId === 'mock') return { apiKey: 'mock-valid-key' };
    if (!project.providerConnectionId) {
      throw new Error(`Project ${project._id} has no providerConnectionId configured`);
    }
    return this.providerConnectionsService.getDecryptedCredentials(
      project.providerConnectionId.toString(),
      project.userId.toString(),
    );
  }

  public async pollUntilComplete(
    adapter: ReturnType<ProviderAdapterRegistry['getAdapter']>,
    credentials: DecryptedCredentials,
    jobId: string,
    maxWaitSec: number = 300,
  ): Promise<{ videoUrl: string; usage?: ProviderUsageMetadata }> {
    const deadline = Date.now() + maxWaitSec * 1000;
    let delayMs = 2000;

    while (Date.now() < deadline) {
      const status = await adapter.getGenerationStatus(credentials, jobId);
      if (status.status === 'succeeded' && status.videoUrl) {
        return { videoUrl: status.videoUrl, usage: status.usage };
      }
      if (status.status === 'failed') {
        throw new Error(status.errorMessage || status.errorCode || 'Remote generation failed');
      }
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      delayMs = Math.min(delayMs * 1.5, 10000);
    }
    throw new Error(`Generation timed out after ${maxWaitSec}s`);
  }

  public async executeScene(
    scene: VideoSceneDocument,
    project: VideoProjectDocument,
  ): Promise<void> {
    const sceneId = scene._id.toString();
    const projectId = project._id.toString();
    const userId = project.userId.toString();
    const providerId = scene.providerId || project.providerId || 'mock';

    try {
      const credentials = await this.getCredentials(project);
      const adapter = this.adapterRegistry.getAdapter(providerId);

      const requestedResolution = typeof project.metadata?.['resolution'] === 'string' ? project.metadata['resolution'] : undefined;
      const projectReferenceImage =
        typeof project.metadata?.['referenceImageUrl'] === 'string' && project.metadata['referenceImageUrl'].trim().length > 0
          ? project.metadata['referenceImageUrl'].trim()
          : undefined;
      const referenceImageUrl =
        (typeof scene.referenceImageUrl === 'string' && scene.referenceImageUrl.trim().length > 0
          ? scene.referenceImageUrl.trim()
          : undefined) || projectReferenceImage;
      const generationMode =
        (typeof scene.generationMode === 'string' && scene.generationMode !== 'text_to_video'
          ? scene.generationMode
          : undefined) ||
        (typeof project.metadata?.['generationMode'] === 'string'
          ? project.metadata['generationMode']
          : undefined) ||
        (referenceImageUrl ? 'image_to_video' : 'text_to_video');

      const accepted = await adapter.generateVideo(
        credentials,
        {
          modelId: scene.modelId || project.modelId, prompt: scene.visualPrompt, negativePrompt: scene.negativePrompt,
          aspectRatio: project.aspectRatio || '16:9', durationSeconds: scene.plannedDurationSeconds || 5,
          ...(requestedResolution ? { resolution: requestedResolution } : {}),
          ...(referenceImageUrl ? { imageUrl: referenceImageUrl } : {}),
          metadata: { generationMode },
        },
        `scene-${sceneId}-${Date.now()}`,
      );

      await this.projectsRepository.updateScene(sceneId, projectId, userId, {
        providerJobId: accepted.providerJobId,
        status: SceneStatus.GENERATING,
      });

      const pollResult =
        accepted.status === 'succeeded' && accepted.videoUrl
          ? { videoUrl: accepted.videoUrl, usage: undefined }
          : await this.pollUntilComplete(adapter, credentials, accepted.providerJobId);
      const remoteVideoUrl = pollResult.videoUrl;

      const { buffer, contentType } = await this.safeDownloader.downloadVideoBuffer(remoteVideoUrl);
      const mediaInfo = this.mediaInspector.inspectVideoBufferWithFfprobe
        ? await this.mediaInspector.inspectVideoBufferWithFfprobe(buffer, scene.plannedDurationSeconds)
        : this.mediaInspector.inspectVideoBuffer(buffer, scene.plannedDurationSeconds);

      const s3Result = await this.s3Storage.uploadSceneClip(userId, projectId, sceneId, buffer, contentType);
      if (providerId === 'google-ai') {
        const job = accepted.providerJobId;
        const tempKey = job.startsWith('s3:') ? job.slice(3) : job.startsWith('interactions/') ? `providers/google-ai/${job.replace(/[^a-zA-Z0-9_-]/g, '-')}.mp4` : null;
        if (tempKey) this.s3Storage.deleteObject(tempKey).catch(() => {});
      }
      await this.mediaRepository.create({
        userId: project.userId,
        projectId: project._id,
        sceneId: scene._id,
        assetType: AssetType.SCENE_CLIP,
        s3Bucket: s3Result.bucket,
        s3Key: s3Result.s3Key,
        publicUrl: s3Result.publicUrl,
        fileSizeBytes: s3Result.fileSizeBytes,
        mimeType: contentType,
        durationSeconds: mediaInfo.durationSeconds,
        resolution: mediaInfo.resolution,
        codec: mediaInfo.codec,
      });

      // Update Scene to COMPLETED
      await this.projectsRepository.updateScene(sceneId, projectId, userId, {
        status: SceneStatus.COMPLETED,
        videoAssetUrl: s3Result.publicUrl,
        actualDurationSeconds: mediaInfo.durationSeconds,
        resolution: mediaInfo.resolution,
      });

      if (this.usageService) {
        const u = pollResult.usage;
        this.usageService.recordProviderCall({
          userId, projectId, sceneId, providerId, modelId: u?.actualModel || scene.modelId || project.modelId,
          operation: UsageOperation.VIDEO_GENERATION, status: UsageStatus.SUCCESS,
          unitsConsumed: u?.totalTokens || mediaInfo.durationSeconds, durationSeconds: mediaInfo.durationSeconds,
          resolution: mediaInfo.resolution || requestedResolution,
          inputTokens: u?.inputTokens, outputTokens: u?.outputTokens, videoOutputTokens: u?.videoOutputTokens,
          thoughtTokens: u?.thoughtTokens, cachedTokens: u?.cachedTokens,
          metadata: { requestedModel: scene.modelId || project.modelId, actualModel: u?.actualModel || null },
        }).catch(() => {});
      }

      await this.checkProjectCompletion(project);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unknown generation error';
      const errorCode = err instanceof ProviderError ? err.code : 'UNKNOWN_ERROR';
      const statusCode = err instanceof ProviderError ? (err.statusCode ?? null) : null;
      const modelId = scene.modelId || project.modelId;
      this.logger.error(
        JSON.stringify({ event: 'scene_generation_failed', projectId, sceneId, sceneNumber: scene.sceneNumber, userId, providerId, modelId, errorCode, statusCode, message: msg }),
      );
      if (this.usageService) {
        this.usageService.recordProviderCall({
          userId, projectId, sceneId, providerId, modelId,
          operation: UsageOperation.VIDEO_GENERATION,
          status: UsageStatus.FAILED,
          unitsConsumed: 0,
          durationSeconds: scene.plannedDurationSeconds || 5,
          errorMessage: msg,
          metadata: { errorCode, statusCode, sceneNumber: scene.sceneNumber, failedAt: new Date().toISOString() },
        }).catch(() => {});
      }
      await this.projectsRepository.updateScene(sceneId, projectId, userId, { status: SceneStatus.FAILED, errorMessage: msg });
      await this.projectsRepository.updateByIdAndUser(projectId, userId, { status: ProjectStatus.FAILED, errorMessage: `Scene ${scene.sceneNumber} failed: ${msg}` });
    }
  }

  public async checkProjectCompletion(project: VideoProjectDocument): Promise<void> {
    const projectId = project._id.toString();
    const userId = project.userId.toString();
    const scenes = await this.projectsRepository.findScenesForProject(projectId);
    const allCompleted = scenes.length > 0 && scenes.every((s) => s.status === SceneStatus.COMPLETED);

    if (allCompleted) {
      this.logger.log(`All scenes completed for project ${projectId}. Transitioning to RENDERING`);
      await this.projectsRepository.updateByIdAndUser(projectId, userId, {
        status: ProjectStatus.RENDERING,
      });
      // Trigger media assembly asynchronously
      this.videoAssembly.assembleProject(project).catch((err: unknown) => {
        this.logger.error(`Media assembly error for project ${projectId}: ${err}`);
      });
    }
  }
}

