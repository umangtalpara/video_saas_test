import { BadRequestException, ForbiddenException, Injectable, Optional } from '@nestjs/common';
import { Types } from 'mongoose';
import { UsageRepository } from './usage.repository';
import { ProvidersRepository } from '../providers/providers.repository';
import { SEED_PROVIDERS } from '../providers/providers.seed';
import { BillingClassification } from '../providers/schemas/provider.schema';
import { ProviderUsageDocument, UsageOperation, UsageStatus } from './schemas/provider-usage.schema';
import { UserLimitsDocument } from './schemas/user-limits.schema';
import { UpdateLimitsDto } from './dto/update-limits.dto';
import { VideoProjectDocument } from '../projects/schemas/project.schema';
import { calculateGeminiVideoCost, DEFAULT_USD_TO_INR } from './gemini-cost-calculator';

function isPaidClassification(classification?: BillingClassification): boolean {
  return (
    classification === BillingClassification.PAID ||
    classification === BillingClassification.UNKNOWN ||
    classification === BillingClassification.USER_MANAGED
  );
}

export interface RecordProviderCallParams {
  userId: string; projectId?: string; sceneId?: string; providerId: string; modelId: string;
  operation: UsageOperation; status: UsageStatus; unitsConsumed: number; durationSeconds: number;
  resolution?: string; inputTokens?: number; outputTokens?: number; videoOutputTokens?: number;
  thoughtTokens?: number; cachedTokens?: number; errorMessage?: string; metadata?: Record<string, unknown>;
}

@Injectable()
export class UsageService {
  constructor(
    private readonly usageRepo: UsageRepository,
    @Optional() private readonly providersRepo?: ProvidersRepository,
  ) {}

  public estimateCost(providerId: string, durationSeconds: number = 5, modelId?: string): { costUsd: number; isPaid: boolean } {
    if (!providerId || providerId === 'mock') return { costUsd: 0.0, isPaid: false };
    const seed = SEED_PROVIDERS.find((p) => p.provider.providerId === providerId);
    if (!seed) return { costUsd: Number((durationSeconds * 0.05).toFixed(3)), isPaid: true };
    const isPaid = isPaidClassification(seed.provider.billingClassification);
    const model = modelId ? seed.models.find((m) => m.modelId === modelId) : seed.models[0];
    const ratePerSec = model?.estimatedCostPerSecond ?? (isPaid ? 0.05 : 0);
    return { costUsd: Number((durationSeconds * ratePerSec).toFixed(3)), isPaid };
  }

  private async resolveProviderPricing(
    providerId: string,
    modelId: string | undefined,
    durationSeconds: number,
  ): Promise<{ costUsd: number; isPaid: boolean; isEnabled: boolean; isMaintenance: boolean }> {
    if (!providerId || providerId === 'mock') return { costUsd: 0, isPaid: false, isEnabled: true, isMaintenance: false };
    const fallback = this.estimateCost(providerId, durationSeconds, modelId);
    if (!this.providersRepo) return { ...fallback, isEnabled: true, isMaintenance: false };
    const provider = await this.providersRepo.findProviderById(providerId);
    if (!provider) return { ...fallback, isEnabled: true, isMaintenance: false };
    const dbModel = modelId ? await this.providersRepo.findModel(providerId, modelId) : null;
    const costUsd = dbModel ? Number((durationSeconds * dbModel.estimatedCostPerSecond).toFixed(3)) : fallback.costUsd;
    return {
      costUsd,
      isPaid: isPaidClassification(provider.billingClassification),
      isEnabled: provider.isEnabled !== false,
      isMaintenance: provider.isMaintenance === true,
    };
  }

  public async recordProviderCall(params: RecordProviderCallParams): Promise<ProviderUsageDocument> {
    const { costUsd: fallbackUsd, isPaid } = await this.resolveProviderPricing(params.providerId, params.modelId, params.durationSeconds);
    const fxRate = Number(process.env['USD_INR_RATE']) || DEFAULT_USD_TO_INR;
    const isFailed = params.status === UsageStatus.FAILED;
    const geminiCalc = params.providerId === 'google-ai' && !isFailed
      ? calculateGeminiVideoCost({
          modelId: params.modelId, durationSeconds: params.durationSeconds, resolution: params.resolution,
          inputTokens: params.inputTokens, videoOutputTokens: params.videoOutputTokens,
          thoughtTokens: params.thoughtTokens, cachedTokens: params.cachedTokens, usdToInrRate: fxRate, includeGst: true,
        })
      : null;

    const finalCostUsd = isFailed ? 0 : (geminiCalc ? geminiCalc.totalUsd : fallbackUsd);
    const finalCostInr = isFailed ? 0 : (geminiCalc ? geminiCalc.totalInr : Number((fallbackUsd * fxRate).toFixed(2)));
    return this.usageRepo.createUsage({
      userId: new Types.ObjectId(params.userId),
      projectId: params.projectId ? new Types.ObjectId(params.projectId) : null,
      sceneId: params.sceneId ? new Types.ObjectId(params.sceneId) : null,
      providerId: params.providerId, modelId: params.modelId, operation: params.operation, status: params.status,
      unitsConsumed: params.unitsConsumed, durationSeconds: params.durationSeconds,
      costEstimatedUsd: finalCostUsd, costInr: finalCostInr,
      inputTokens: params.inputTokens ?? 0, outputTokens: params.outputTokens ?? 0,
      videoOutputTokens: params.videoOutputTokens ?? 0, thoughtTokens: params.thoughtTokens ?? 0, cachedTokens: params.cachedTokens ?? 0,
      resolution: params.resolution ?? null, isEstimated: geminiCalc ? geminiCalc.isEstimated : true,
      gstIncluded: geminiCalc ? geminiCalc.gstIncluded : false, isPaid, errorMessage: params.errorMessage || null,
      metadata: {
        ...(params.metadata || {}),
        ...(isFailed ? { attemptedEstimateUsd: fallbackUsd } : {}),
        ...(geminiCalc ? { subtotalUsd: geminiCalc.subtotalUsd, gstUsd: geminiCalc.gstUsd, usdToInrRate: geminiCalc.usdToInrRate } : {}),
      },
    });
  }

  public async getEffectiveLimits(userId: string): Promise<UserLimitsDocument> {
    let limits = await this.usageRepo.getLimits(userId);
    if (!limits) {
      limits = await this.usageRepo.upsertLimits(userId, {
        dailyJobCap: 25,
        monthlyJobCap: 250,
        maxCostPerProjectUsd: 10.0,
        blockPaidProviders: true,
        allowedProviders: [],
      });
    }
    return limits;
  }

  public async updateLimits(userId: string, dto: UpdateLimitsDto): Promise<UserLimitsDocument> {
    return this.usageRepo.upsertLimits(userId, dto);
  }

  public async getUsageSummary(userId: string): Promise<{
    jobsToday: number;
    jobsThisMonth: number;
    dailyLimit: number;
    monthlyLimit: number;
    totalCostUsd: number;
    blockPaidProviders: boolean;
    providerBreakdown: Array<{ providerId: string; totalUnits: number; totalCost: number; callCount: number }>;
  }> {
    const limits = await this.getEffectiveLimits(userId);
    const now = new Date();
    const startOfDay = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const startOfMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const [jobsToday, jobsThisMonth, totalCostUsd, providerBreakdown] = await Promise.all([
      this.usageRepo.countByUserAndPeriod(userId, startOfDay),
      this.usageRepo.countByUserAndPeriod(userId, startOfMonth),
      this.usageRepo.sumCostByUserAndPeriod(userId, startOfMonth),
      this.usageRepo.aggregateByUserAndProvider(userId),
    ]);
    return {
      jobsToday,
      jobsThisMonth,
      dailyLimit: limits.dailyJobCap,
      monthlyLimit: limits.monthlyJobCap,
      totalCostUsd: Number(totalCostUsd.toFixed(2)),
      blockPaidProviders: limits.blockPaidProviders,
      providerBreakdown,
    };
  }

  public async validateGenerationEligibility(
    userId: string,
    project: VideoProjectDocument,
  ): Promise<void> {
    const limits = await this.getEffectiveLimits(userId);
    const providerId = project.providerId || 'mock';
    const { costUsd, isPaid, isEnabled, isMaintenance } = await this.resolveProviderPricing(
      providerId,
      project.modelId,
      project.targetDurationSeconds || 10,
    );

    if (!isEnabled || isMaintenance) {
      throw new ForbiddenException(
        `Provider "${providerId}" is currently disabled or under maintenance by the platform administrator.`,
      );
    }
    if (isPaid && limits.blockPaidProviders) {
      throw new ForbiddenException(
        `Provider "${providerId}" requires paid credits. Generation is blocked by strict free-only setting.`,
      );
    }
    if (limits.allowedProviders?.length && !limits.allowedProviders.includes(providerId)) {
      throw new ForbiddenException(`Provider "${providerId}" is not in your allowed providers list.`);
    }
    if (costUsd > limits.maxCostPerProjectUsd) {
      throw new BadRequestException(
        `Estimated project cost ($${costUsd.toFixed(2)}) exceeds maximum allowed project limit ($${limits.maxCostPerProjectUsd.toFixed(2)}).`,
      );
    }

    const now = new Date();
    const startOfDay = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    if ((await this.usageRepo.countByUserAndPeriod(userId, startOfDay)) >= limits.dailyJobCap) {
      throw new ForbiddenException(`Daily generation limit reached (${limits.dailyJobCap} jobs). Resets at midnight UTC.`);
    }
    const startOfMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    if ((await this.usageRepo.countByUserAndPeriod(userId, startOfMonth)) >= limits.monthlyJobCap) {
      throw new ForbiddenException(`Monthly generation limit reached (${limits.monthlyJobCap} jobs).`);
    }
  }

  public async getUserLogs(userId: string, limit: number = 50, skip: number = 0): Promise<ProviderUsageDocument[]> {
    return this.usageRepo.findByUser(userId, limit, skip);
  }
}
