/**
 * Reusable Gemini Omni video-generation cost calculator.
 * Official Google AI API token pricing (Dec 2026):
 * - gemini-omni-1.2-flash: input $1.50/1M, text/thought output $9.00/1M, video output (audio bundled) $12.00/1M
 * - gemini-omni-1.1-flash / gemini-omni-flash-preview: input $1.50/1M, text/thought output $9.00/1M, video output $17.50/1M
 * Video output token rates (24 FPS, audio bundled):
 * - 360p: ~1,931 tokens/sec | 720p: ~5,792 tokens/sec | 1080p: ~8,688 tokens/sec | 4K: ~17,376 tokens/sec
 */

export type GeminiOmniResolution = '360p' | '720p' | '1080p' | '4k';

export interface GeminiModelPricing {
  inputPerMillionUsd: number;
  textOutputPerMillionUsd: number;
  videoOutputPerMillionUsd: number;
}

export const GEMINI_OMNI_PRICING: Record<string, GeminiModelPricing> = {
  'gemini-omni-1.2-flash': {
    inputPerMillionUsd: 1.5,
    textOutputPerMillionUsd: 9.0,
    videoOutputPerMillionUsd: 12.0,
  },
  'gemini-omni-1.1-flash': {
    inputPerMillionUsd: 1.5,
    textOutputPerMillionUsd: 9.0,
    videoOutputPerMillionUsd: 17.5,
  },
  'gemini-omni-flash-preview': {
    inputPerMillionUsd: 1.5,
    textOutputPerMillionUsd: 9.0,
    videoOutputPerMillionUsd: 17.5,
  },
};

export const GEMINI_VIDEO_TOKENS_PER_SECOND: Record<GeminiOmniResolution, number> = {
  '360p': 1931,
  '720p': 5792,
  '1080p': 8688,
  '4k': 17376,
};

export const DEFAULT_USD_TO_INR = 92.85;
export const DEFAULT_GST_RATE = 0.18;

export interface GeminiCostInput {
  modelId: string;
  durationSeconds: number;
  resolution?: string;
  inputTokens?: number;
  videoOutputTokens?: number;
  thoughtTokens?: number;
  textOutputTokens?: number;
  cachedTokens?: number;
  usdToInrRate?: number;
  includeGst?: boolean;
  gstRate?: number;
}

export interface GeminiCostBreakdown {
  modelId: string;
  resolution: GeminiOmniResolution;
  durationSeconds: number;
  inputTokens: number;
  videoOutputTokens: number;
  thoughtTokens: number;
  textOutputTokens: number;
  cachedTokens: number;
  inputCostUsd: number;
  videoOutputCostUsd: number;
  thoughtCostUsd: number;
  textOutputCostUsd: number;
  subtotalUsd: number;
  gstUsd: number;
  totalUsd: number;
  subtotalInr: number;
  gstInr: number;
  totalInr: number;
  usdToInrRate: number;
  gstIncluded: boolean;
  gstRate: number;
  isEstimated: boolean;
}

export function normalizeGeminiResolution(resolution?: string): GeminiOmniResolution {
  const val = (resolution || '720p').toLowerCase().trim();
  if (val === '360p' || val.startsWith('360')) return '360p';
  if (val === '1080p' || val.startsWith('1080')) return '1080p';
  if (val === '4k' || val === '2160p' || val.startsWith('2160')) return '4k';
  return '720p';
}

function round6(n: number): number {
  return Math.round(n * 1_000_000) / 1_000_000;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function calculateGeminiVideoCost(input: GeminiCostInput): GeminiCostBreakdown {
  const modelKey = input.modelId in GEMINI_OMNI_PRICING ? input.modelId : 'gemini-omni-1.2-flash';
  const pricing = GEMINI_OMNI_PRICING[modelKey]!;
  const resolution = normalizeGeminiResolution(input.resolution);
  const durationSeconds = Math.max(0, input.durationSeconds || 0);

  const hasMeasuredVideoTokens = typeof input.videoOutputTokens === 'number' && input.videoOutputTokens > 0;
  const inputTokens = Math.max(0, input.inputTokens ?? 300);
  const videoOutputTokens = hasMeasuredVideoTokens
    ? input.videoOutputTokens!
    : Math.round(durationSeconds * GEMINI_VIDEO_TOKENS_PER_SECOND[resolution]);
  const thoughtTokens = Math.max(0, input.thoughtTokens ?? 0);
  const textOutputTokens = Math.max(0, input.textOutputTokens ?? 0);
  const cachedTokens = Math.max(0, input.cachedTokens ?? 0);

  const inputCostUsd = (inputTokens / 1_000_000) * pricing.inputPerMillionUsd;
  const videoOutputCostUsd = (videoOutputTokens / 1_000_000) * pricing.videoOutputPerMillionUsd;
  const thoughtCostUsd = (thoughtTokens / 1_000_000) * pricing.textOutputPerMillionUsd;
  const textOutputCostUsd = (textOutputTokens / 1_000_000) * pricing.textOutputPerMillionUsd;

  const subtotalUsd = inputCostUsd + videoOutputCostUsd + thoughtCostUsd + textOutputCostUsd;
  const usdToInrRate = input.usdToInrRate ?? (Number(process.env['USD_INR_RATE']) || DEFAULT_USD_TO_INR);
  const gstRate = input.gstRate ?? DEFAULT_GST_RATE;
  const gstIncluded = input.includeGst ?? true;

  const gstUsd = gstIncluded ? subtotalUsd * gstRate : 0;
  const totalUsd = subtotalUsd + gstUsd;
  const subtotalInr = subtotalUsd * usdToInrRate;
  const gstInr = gstUsd * usdToInrRate;
  const totalInr = totalUsd * usdToInrRate;

  return {
    modelId: modelKey,
    resolution,
    durationSeconds,
    inputTokens,
    videoOutputTokens,
    thoughtTokens,
    textOutputTokens,
    cachedTokens,
    inputCostUsd: round6(inputCostUsd),
    videoOutputCostUsd: round6(videoOutputCostUsd),
    thoughtCostUsd: round6(thoughtCostUsd),
    textOutputCostUsd: round6(textOutputCostUsd),
    subtotalUsd: round6(subtotalUsd),
    gstUsd: round6(gstUsd),
    totalUsd: round6(totalUsd),
    subtotalInr: round2(subtotalInr),
    gstInr: round2(gstInr),
    totalInr: round2(totalInr),
    usdToInrRate,
    gstIncluded,
    gstRate,
    isEstimated: !hasMeasuredVideoTokens,
  };
}
