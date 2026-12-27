import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { Types } from 'mongoose';
import { UsageService } from './usage.service';
import { UsageRepository } from './usage.repository';
import { ProvidersRepository } from '../providers/providers.repository';
import { BillingClassification } from '../providers/schemas/provider.schema';
import { UsageOperation, UsageStatus } from './schemas/provider-usage.schema';
import { AspectRatio, ProjectStatus, VideoProjectDocument } from '../projects/schemas/project.schema';

describe('UsageService', () => {
  let service: UsageService;
  let mockUsageRepo: Partial<UsageRepository>;
  let mockProvidersRepo: Partial<ProvidersRepository>;

  const userId = new Types.ObjectId().toString();
  const projectId = new Types.ObjectId().toString();

  const mockLimits = {
    userId: new Types.ObjectId(userId),
    dailyJobCap: 10,
    monthlyJobCap: 100,
    maxCostPerProjectUsd: 5.0,
    blockPaidProviders: true,
    allowedProviders: [],
  };

  const mockProject = {
    _id: new Types.ObjectId(projectId),
    userId: new Types.ObjectId(userId),
    title: 'Test Video',
    providerId: 'mock',
    modelId: 'mock-model',
    targetDurationSeconds: 10,
    aspectRatio: AspectRatio.LANDSCAPE,
    status: ProjectStatus.AWAITING_APPROVAL,
  } as unknown as VideoProjectDocument;

  beforeEach(async () => {
    mockUsageRepo = {
      createUsage: jest.fn().mockImplementation((data) => Promise.resolve({ _id: new Types.ObjectId(), ...data })),
      getLimits: jest.fn().mockResolvedValue(mockLimits),
      upsertLimits: jest.fn().mockImplementation((uId, update) => Promise.resolve({ ...mockLimits, ...update })),
      countByUserAndPeriod: jest.fn().mockResolvedValue(2),
      sumCostByUserAndPeriod: jest.fn().mockResolvedValue(0.15),
      aggregateByUserAndProvider: jest.fn().mockResolvedValue([
        { providerId: 'mock', totalUnits: 20, totalCost: 0, callCount: 2 },
      ]),
      findByUser: jest.fn().mockResolvedValue([]),
    };

    mockProvidersRepo = {
      findProviderById: jest.fn().mockResolvedValue(null),
      findModel: jest.fn().mockResolvedValue(null),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        UsageService,
        { provide: UsageRepository, useValue: mockUsageRepo },
        { provide: ProvidersRepository, useValue: mockProvidersRepo },
      ],
    }).compile();

    service = module.get<UsageService>(UsageService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('estimateCost', () => {
    it('estimates zero cost for mock and free_verified providers', () => {
      expect(service.estimateCost('mock', 10)).toEqual({ costUsd: 0, isPaid: false });
      expect(service.estimateCost('nvidia-cosmos', 10)).toEqual({ costUsd: 0, isPaid: false });
    });

    it('estimates paid costs across all paid catalog providers', () => {
      expect(service.estimateCost('runway', 10)).toEqual({ costUsd: 0.8, isPaid: true });
      expect(service.estimateCost('google-ai', 10)).toEqual({ costUsd: 0.695, isPaid: true });
      expect(service.estimateCost('xai-grok', 10)).toEqual({ costUsd: 0.5, isPaid: true });
      expect(service.estimateCost('luma-ai', 10)).toEqual({ costUsd: 0.8, isPaid: true });
      expect(service.estimateCost('aws-bedrock', 10)).toEqual({ costUsd: 0.8, isPaid: true });
    });
  });

  describe('recordProviderCall', () => {
    it('creates usage record using DB provider pricing when available', async () => {
      (mockProvidersRepo.findProviderById as jest.Mock).mockResolvedValueOnce({
        providerId: 'runway',
        billingClassification: BillingClassification.PAID,
        isEnabled: true,
        isMaintenance: false,
      });
      (mockProvidersRepo.findModel as jest.Mock).mockResolvedValueOnce({
        modelId: 'gen4.5',
        estimatedCostPerSecond: 0.08,
      });

      const res = await service.recordProviderCall({
        userId,
        projectId,
        providerId: 'runway',
        modelId: 'gen4.5',
        operation: UsageOperation.VIDEO_GENERATION,
        status: UsageStatus.SUCCESS,
        unitsConsumed: 10,
        durationSeconds: 10,
      });

      expect(mockUsageRepo.createUsage).toHaveBeenCalled();
      expect(res.costEstimatedUsd).toBe(0.8);
      expect(res.isPaid).toBe(true);
    });
  });

  describe('getUsageSummary', () => {
    it('returns combined metrics, limits, and provider breakdowns', async () => {
      const summary = await service.getUsageSummary(userId);
      expect(summary.jobsToday).toBe(2);
      expect(summary.jobsThisMonth).toBe(2);
      expect(summary.dailyLimit).toBe(10);
      expect(summary.monthlyLimit).toBe(100);
      expect(summary.blockPaidProviders).toBe(true);
      expect(summary.providerBreakdown.length).toBe(1);
    });
  });

  describe('validateGenerationEligibility', () => {
    it('permits valid generation within limits', async () => {
      await expect(service.validateGenerationEligibility(userId, mockProject)).resolves.not.toThrow();
    });

    it('blocks generation when admin killswitch disabled provider', async () => {
      (mockProvidersRepo.findProviderById as jest.Mock).mockResolvedValueOnce({
        providerId: 'wan',
        billingClassification: BillingClassification.TRIAL,
        isEnabled: false,
        isMaintenance: false,
      });

      await expect(
        service.validateGenerationEligibility(userId, {
          ...mockProject,
          providerId: 'wan',
        } as unknown as VideoProjectDocument),
      ).rejects.toThrow(ForbiddenException);
    });

    it('blocks paid providers like google-ai when blockPaidProviders is enabled', async () => {
      const paidProject = {
        ...mockProject,
        providerId: 'google-ai',
      } as unknown as VideoProjectDocument;

      await expect(service.validateGenerationEligibility(userId, paidProject)).rejects.toThrow(
        ForbiddenException,
      );
    });

    it('blocks generation if provider is not in whitelist', async () => {
      (mockUsageRepo.getLimits as jest.Mock).mockResolvedValueOnce({
        ...mockLimits,
        allowedProviders: ['wan'],
      });

      await expect(service.validateGenerationEligibility(userId, mockProject)).rejects.toThrow(
        ForbiddenException,
      );
    });

    it('blocks generation if daily limit is reached', async () => {
      (mockUsageRepo.countByUserAndPeriod as jest.Mock).mockResolvedValueOnce(10);

      await expect(service.validateGenerationEligibility(userId, mockProject)).rejects.toThrow(
        ForbiddenException,
      );
    });

    it('blocks generation if project cost exceeds max cost cap', async () => {
      const expensiveProject = {
        ...mockProject,
        providerId: 'runway',
        targetDurationSeconds: 120,
      } as unknown as VideoProjectDocument;

      (mockUsageRepo.getLimits as jest.Mock).mockResolvedValueOnce({
        ...mockLimits,
        blockPaidProviders: false,
        maxCostPerProjectUsd: 5.0,
      });

      await expect(service.validateGenerationEligibility(userId, expensiveProject)).rejects.toThrow(
        BadRequestException,
      );
    });
  });
});
