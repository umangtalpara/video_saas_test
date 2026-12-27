import { calculateGeminiVideoCost, normalizeGeminiResolution } from './gemini-cost-calculator';

describe('calculateGeminiVideoCost', () => {
  it('normalizes resolution variants accurately', () => {
    expect(normalizeGeminiResolution('360p')).toBe('360p');
    expect(normalizeGeminiResolution('720x1280')).toBe('720p');
    expect(normalizeGeminiResolution('1080p')).toBe('1080p');
    expect(normalizeGeminiResolution('2160p')).toBe('4k');
    expect(normalizeGeminiResolution(undefined)).toBe('720p');
  });

  it('matches measured 8s 720p gemini-omni-1.2-flash tokens with 18% GST', () => {
    const result = calculateGeminiVideoCost({
      modelId: 'gemini-omni-1.2-flash',
      durationSeconds: 8,
      resolution: '720x1280',
      inputTokens: 303,
      videoOutputTokens: 46336,
      thoughtTokens: 1041,
      usdToInrRate: 92.45,
      includeGst: true,
    });

    expect(result.isEstimated).toBe(false);
    expect(result.resolution).toBe('720p');
    expect(result.subtotalUsd).toBeCloseTo(0.565856, 5);
    expect(result.totalInr).toBeCloseTo(61.73, 1);
    expect(result.gstIncluded).toBe(true);
  });

  it('estimates 8s 360p cost as ~66% cheaper than 720p', () => {
    const res720 = calculateGeminiVideoCost({
      modelId: 'gemini-omni-1.2-flash',
      durationSeconds: 8,
      resolution: '720p',
      inputTokens: 303,
      thoughtTokens: 1041,
      usdToInrRate: 92.85,
      includeGst: true,
    });
    const res360 = calculateGeminiVideoCost({
      modelId: 'gemini-omni-1.2-flash',
      durationSeconds: 8,
      resolution: '360p',
      inputTokens: 303,
      thoughtTokens: 1041,
      usdToInrRate: 92.85,
      includeGst: true,
    });

    expect(res360.isEstimated).toBe(true);
    expect(res360.videoOutputTokens).toBe(8 * 1931);
    expect(res360.totalInr).toBeLessThan(res720.totalInr * 0.36);
  });
});
