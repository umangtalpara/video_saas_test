import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';
import { GenerationQueueService } from './generation-queue.service';
import { ProjectsRepository } from '../../projects/projects.repository';
import { ProvidersRepository } from '../../providers/providers.repository';
import { SceneProcessorService } from './scene-processor.service';
import { ProjectStatus } from '../../projects/schemas/project.schema';
import { SceneStatus } from '../../projects/schemas/scene.schema';

describe('GenerationQueueService', () => {
  let service: GenerationQueueService;
  let mockProjectsRepository: Partial<ProjectsRepository>;
  let mockSceneProcessor: Partial<SceneProcessorService>;
  let mockProvidersRepository: Partial<ProvidersRepository>;

  const userId = new Types.ObjectId().toString();
  const projectId = new Types.ObjectId().toString();
  const sceneId = new Types.ObjectId().toString();

  beforeEach(() => {
    mockProjectsRepository = {
      findByIdAndUser: jest.fn(),
      findScenesForProject: jest.fn(),
      updateByIdAndUser: jest.fn(),
      updateScene: jest.fn(),
      findProjectsByStatuses: jest.fn().mockResolvedValue([]),
    };

    mockSceneProcessor = {
      executeScene: jest.fn().mockResolvedValue(undefined),
    };

    mockProvidersRepository = {
      findProviderById: jest.fn().mockResolvedValue({ isEnabled: true, isMaintenance: false }),
    };

    service = new GenerationQueueService(
      mockProjectsRepository as ProjectsRepository,
      mockSceneProcessor as SceneProcessorService,
      mockProvidersRepository as ProvidersRepository,
    );
  });

  it('should return initial queue stats', () => {
    const stats = service.getQueueStats();
    expect(stats.activeCount).toBe(0);
    expect(stats.maxConcurrency).toBe(2);
  });

  describe('startProjectGeneration', () => {
    it('should throw NotFoundException if project does not exist', async () => {
      (mockProjectsRepository.findByIdAndUser as jest.Mock).mockResolvedValue(null);

      await expect(
        service.startProjectGeneration(projectId, userId),
      ).rejects.toThrow(NotFoundException);
    });

    it('should throw BadRequestException if project has 0 scenes', async () => {
      (mockProjectsRepository.findByIdAndUser as jest.Mock).mockResolvedValue({
        _id: new Types.ObjectId(projectId),
        userId: new Types.ObjectId(userId),
        status: ProjectStatus.AWAITING_APPROVAL,
      });
      (mockProjectsRepository.findScenesForProject as jest.Mock).mockResolvedValue([]);

      await expect(
        service.startProjectGeneration(projectId, userId),
      ).rejects.toThrow(BadRequestException);
    });

    it('should queue project and uncompleted scenes', async () => {
      (mockProjectsRepository.findByIdAndUser as jest.Mock).mockResolvedValue({
        _id: new Types.ObjectId(projectId),
        userId: new Types.ObjectId(userId),
        status: ProjectStatus.AWAITING_APPROVAL,
      });
      (mockProjectsRepository.findScenesForProject as jest.Mock).mockResolvedValue([
        {
          _id: new Types.ObjectId(sceneId),
          status: SceneStatus.DRAFT,
          sceneNumber: 1,
        },
      ]);

      await service.startProjectGeneration(projectId, userId);

      expect(mockProjectsRepository.updateByIdAndUser).toHaveBeenCalledWith(
        projectId,
        userId,
        expect.objectContaining({ status: ProjectStatus.QUEUED }),
      );
      expect(mockProjectsRepository.updateScene).toHaveBeenCalledWith(
        sceneId,
        projectId,
        userId,
        expect.objectContaining({ status: SceneStatus.QUEUED }),
      );
    });
  });

  describe('retryScene', () => {
    it('should re-queue scene and set project back to generating if failed', async () => {
      (mockProjectsRepository.findByIdAndUser as jest.Mock).mockResolvedValue({
        _id: new Types.ObjectId(projectId),
        userId: new Types.ObjectId(userId),
        status: ProjectStatus.FAILED,
      });
      (mockProjectsRepository.findScenesForProject as jest.Mock).mockResolvedValue([
        {
          _id: new Types.ObjectId(sceneId),
          status: SceneStatus.FAILED,
          sceneNumber: 1,
        },
      ]);

      await service.retryScene(projectId, sceneId, userId);

      expect(mockProjectsRepository.updateScene).toHaveBeenCalledWith(
        sceneId,
        projectId,
        userId,
        expect.objectContaining({ status: SceneStatus.QUEUED }),
      );
      expect(mockProjectsRepository.updateByIdAndUser).toHaveBeenCalledWith(
        projectId,
        userId,
        expect.objectContaining({ status: ProjectStatus.GENERATING }),
      );
    });

    it('should persist optional visualPrompt, negativePrompt, providerId and modelId overrides', async () => {
      (mockProjectsRepository.findByIdAndUser as jest.Mock).mockResolvedValue({
        _id: new Types.ObjectId(projectId),
        userId: new Types.ObjectId(userId),
        providerId: 'wan',
        status: ProjectStatus.COMPLETED,
      });
      (mockProjectsRepository.findScenesForProject as jest.Mock).mockResolvedValue([
        {
          _id: new Types.ObjectId(sceneId),
          status: SceneStatus.COMPLETED,
          sceneNumber: 1,
          providerId: 'wan',
        },
      ]);

      await service.retryScene(projectId, sceneId, userId, {
        visualPrompt: '  Updated sunrise over ocean  ',
        negativePrompt: 'blurry, watermark',
        providerId: 'google-ai',
        modelId: 'veo-2',
      });

      expect(mockProvidersRepository.findProviderById).toHaveBeenCalledWith('google-ai');
      expect(mockProjectsRepository.updateScene).toHaveBeenCalledWith(
        sceneId,
        projectId,
        userId,
        {
          status: SceneStatus.QUEUED,
          errorMessage: '',
          visualPrompt: 'Updated sunrise over ocean',
          negativePrompt: 'blurry, watermark',
          providerId: 'google-ai',
          modelId: 'veo-2',
        },
      );
    });

    it('should reject empty visualPrompt override', async () => {
      (mockProjectsRepository.findByIdAndUser as jest.Mock).mockResolvedValue({
        _id: new Types.ObjectId(projectId),
        userId: new Types.ObjectId(userId),
        status: ProjectStatus.FAILED,
      });
      (mockProjectsRepository.findScenesForProject as jest.Mock).mockResolvedValue([
        {
          _id: new Types.ObjectId(sceneId),
          status: SceneStatus.FAILED,
          sceneNumber: 1,
        },
      ]);

      await expect(
        service.retryScene(projectId, sceneId, userId, { visualPrompt: '   ' }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('cancelProject', () => {
    it('should cancel queued scenes and mark project failed', async () => {
      (mockProjectsRepository.findByIdAndUser as jest.Mock).mockResolvedValue({
        _id: new Types.ObjectId(projectId),
        userId: new Types.ObjectId(userId),
      });
      (mockProjectsRepository.findScenesForProject as jest.Mock).mockResolvedValue([
        {
          _id: new Types.ObjectId(sceneId),
          status: SceneStatus.QUEUED,
          sceneNumber: 1,
        },
      ]);

      await service.cancelProject(projectId, userId);

      expect(mockProjectsRepository.updateScene).toHaveBeenCalledWith(
        sceneId,
        projectId,
        userId,
        expect.objectContaining({ status: SceneStatus.DRAFT }),
      );
      expect(mockProjectsRepository.updateByIdAndUser).toHaveBeenCalledWith(
        projectId,
        userId,
        expect.objectContaining({ status: ProjectStatus.FAILED }),
      );
    });
  });

  describe('provider killswitch enforcement', () => {
    it('blocks startProjectGeneration when provider is disabled', async () => {
      (mockProjectsRepository.findByIdAndUser as jest.Mock).mockResolvedValue({
        _id: new Types.ObjectId(projectId),
        userId: new Types.ObjectId(userId),
        providerId: 'wan',
        status: ProjectStatus.AWAITING_APPROVAL,
      });
      (mockProvidersRepository.findProviderById as jest.Mock).mockResolvedValueOnce({
        providerId: 'wan',
        isEnabled: false,
        isMaintenance: false,
      });

      await expect(service.startProjectGeneration(projectId, userId)).rejects.toThrow(
        ForbiddenException,
      );
    });

    it('blocks retryScene when provider is disabled', async () => {
      (mockProjectsRepository.findByIdAndUser as jest.Mock).mockResolvedValue({
        _id: new Types.ObjectId(projectId),
        userId: new Types.ObjectId(userId),
        providerId: 'wan',
        status: ProjectStatus.FAILED,
      });
      (mockProjectsRepository.findScenesForProject as jest.Mock).mockResolvedValue([
        { _id: new Types.ObjectId(sceneId), providerId: 'wan', status: SceneStatus.FAILED, sceneNumber: 1 },
      ]);
      (mockProvidersRepository.findProviderById as jest.Mock).mockResolvedValueOnce({
        providerId: 'wan',
        isEnabled: false,
        isMaintenance: false,
      });

      await expect(service.retryScene(projectId, sceneId, userId)).rejects.toThrow(
        ForbiddenException,
      );
    });
  });
});

