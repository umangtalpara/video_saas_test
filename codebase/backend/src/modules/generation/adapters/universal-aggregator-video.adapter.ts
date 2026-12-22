import { Injectable } from '@nestjs/common';
import * as crypto from 'crypto';
import axios, { AxiosError } from 'axios';
import {
  CredentialTestResult,
  DecryptedCredentials,
  ProviderGenerationAccepted,
  ProviderGenerationStatus,
  VideoGenerationRequest,
  VideoProviderAdapter,
} from './interfaces/video-provider-adapter.interface';
import {
  ProviderAuthError,
  ProviderQuotaExhaustedError,
  ProviderRateLimitError,
  ProviderServerError,
} from './errors/provider-error';

interface ProviderSpec {
  baseUrl: string;
  authHeader: (apiKey: string) => Record<string, string>;
  probePath: string;
  submitPath: (req: VideoGenerationRequest) => string;
  pollPath: (jobId: string) => string;
  buildPayload: (req: VideoGenerationRequest) => Record<string, unknown>;
  extractJobId: (data: Record<string, unknown>) => string | undefined;
  parseStatus: (jobId: string, data: Record<string, unknown>) => ProviderGenerationStatus;
}

function asObj(val: unknown): Record<string, unknown> {
  return typeof val === 'object' && val !== null ? (val as Record<string, unknown>) : {};
}

const PROVIDER_SPECS: Record<string, ProviderSpec> = {
  piapi: {
    baseUrl: 'https://api.piapi.ai/api/v1',
    authHeader: (k) => ({ 'x-api-key': k }),
    probePath: '/task/probe_invalid',
    submitPath: () => '/task',
    pollPath: (id) => `/task/${id}`,
    buildPayload: (r) => ({
      model: r.modelId || 'kling',
      task_type: 'video_generation',
      input: {
        prompt: r.prompt,
        aspect_ratio: r.aspectRatio === '9:16' ? '9:16' : '16:9',
        duration: r.durationSeconds || 5,
      },
    }),
    extractJobId: (d) =>
      String(asObj(d['data'])['task_id'] || d['task_id'] || '') || undefined,
    parseStatus: (id, d) => {
      const data = asObj(d['data']);
      const st = String(data['status'] || d['status'] || '').toLowerCase();
      if (st === 'completed' || st === 'success' || st === 'succeeded') {
        const out = asObj(data['output']);
        const url = (out['video_url'] || out['video'] || data['video_url'] || null) as string | null;
        return { providerJobId: id, status: 'succeeded', videoUrl: url, completedAt: new Date() };
      }
      if (st === 'failed' || st === 'error') {
        return { providerJobId: id, status: 'failed', errorMessage: String(asObj(data['error'])['message'] || 'PiAPI task failed') };
      }
      return { providerJobId: id, status: 'processing', progressPercent: 50 };
    },
  },
  'wavespeed-ai': {
    baseUrl: 'https://api.wavespeed.ai/api/v3',
    authHeader: (k) => ({ Authorization: `Bearer ${k}` }),
    probePath: '/predictions/probe_invalid/result',
    submitPath: (r) => `/${(r.modelId || 'bytedance/seedance-2.5/text-to-video').replace(/^\//, '')}`,
    pollPath: (id) => `/predictions/${id}/result`,
    buildPayload: (r) => ({
      prompt: r.prompt,
      aspect_ratio: r.aspectRatio === '9:16' ? '9:16' : '16:9',
      duration: r.durationSeconds || 5,
    }),
    extractJobId: (d) =>
      String(asObj(d['data'])['id'] || asObj(d['data'])['task_id'] || d['id'] || '') || undefined,
    parseStatus: (id, d) => {
      const data = asObj(d['data']);
      const st = String(data['status'] || d['status'] || '').toLowerCase();
      if (st === 'completed' || st === 'succeeded') {
        const outputs = Array.isArray(data['outputs']) ? data['outputs'] : [];
        return {
          providerJobId: id,
          status: 'succeeded',
          videoUrl: (outputs[0] as string | undefined) || null,
          completedAt: new Date(),
        };
      }
      if (st === 'failed' || st === 'cancelled' || st === 'timeout') {
        return { providerJobId: id, status: 'failed', errorMessage: String(data['error'] || 'WaveSpeedAI task failed') };
      }
      return { providerJobId: id, status: 'processing', progressPercent: 50 };
    },
  },
  'magic-hour': {
    baseUrl: 'https://api.magichour.ai/v1',
    authHeader: (k) => ({ Authorization: `Bearer ${k}` }),
    probePath: '/video-projects/probe_invalid',
    submitPath: () => '/text-to-video',
    pollPath: (id) => `/video-projects/${id}`,
    buildPayload: (r) => ({
      end_seconds: r.durationSeconds || 5,
      aspect_ratio: r.aspectRatio || '16:9',
      model: r.modelId || 'ltx-2.5',
      resolution: r.resolution || '720p',
      style: { prompt: r.prompt },
    }),
    extractJobId: (d) => String(d['id'] || '') || undefined,
    parseStatus: (id, d) => {
      const st = String(d['status'] || '').toLowerCase();
      if (st === 'complete' || st === 'completed') {
        const downloads = Array.isArray(d['downloads']) ? d['downloads'] : [];
        const first = asObj(downloads[0]);
        return {
          providerJobId: id,
          status: 'succeeded',
          videoUrl: (first['url'] as string | undefined) || null,
          completedAt: new Date(),
        };
      }
      if (st === 'error' || st === 'failed' || st === 'canceled') {
        return { providerJobId: id, status: 'failed', errorMessage: String(asObj(d['error'])['message'] || 'Magic Hour task failed') };
      }
      return { providerJobId: id, status: 'processing', progressPercent: 50 };
    },
  },
  'xai-grok': {
    baseUrl: 'https://api.x.ai/v1',
    authHeader: (k) => ({ Authorization: `Bearer ${k}` }),
    probePath: '/models',
    submitPath: () => '/videos/generations',
    pollPath: (id) => `/videos/${id}`,
    buildPayload: (r) => ({
      model: r.modelId || 'grok-imagine-video-1.5',
      prompt: r.prompt,
      duration: r.durationSeconds || 5,
      aspect_ratio: r.aspectRatio || '16:9',
      resolution: r.resolution || '720p',
    }),
    extractJobId: (d) => String(d['request_id'] || d['id'] || '') || undefined,
    parseStatus: (id, d) => {
      const st = String(d['status'] || '').toLowerCase();
      if (st === 'done' || st === 'completed' || st === 'succeeded') {
        return {
          providerJobId: id,
          status: 'succeeded',
          videoUrl: (asObj(d['video'])['url'] as string | undefined) || null,
          completedAt: new Date(),
        };
      }
      if (st === 'failed' || st === 'expired') {
        return { providerJobId: id, status: 'failed', errorMessage: `xAI video job ${st}` };
      }
      return { providerJobId: id, status: 'processing', progressPercent: 50 };
    },
  },
  'bytedance-seedance': {
    baseUrl: 'https://ark.ap-southeast.bytepluses.com/api/v3',
    authHeader: (k) => ({ Authorization: `Bearer ${k}` }),
    probePath: '/contents/generations/tasks/probe_invalid',
    submitPath: () => '/contents/generations/tasks',
    pollPath: (id) => `/contents/generations/tasks/${id}`,
    buildPayload: (r) => ({
      model: r.modelId || 'dreamina-seedance-2-6-261215',
      content: [{ type: 'text', text: r.prompt }],
    }),
    extractJobId: (d) => String(d['id'] || '') || undefined,
    parseStatus: (id, d) => {
      const st = String(d['status'] || '').toLowerCase();
      if (st === 'succeeded' || st === 'completed') {
        return {
          providerJobId: id,
          status: 'succeeded',
          videoUrl: (asObj(d['content'])['video_url'] as string | undefined) || null,
          completedAt: new Date(),
        };
      }
      if (st === 'failed' || st === 'cancelled') {
        return { providerJobId: id, status: 'failed', errorMessage: String(asObj(d['error'])['message'] || 'Seedance task failed') };
      }
      return { providerJobId: id, status: 'processing', progressPercent: 50 };
    },
  },
  'vidu-ai': {
    baseUrl: 'https://api.vidu.com/ent/v2',
    authHeader: (k) => ({ Authorization: `Token ${k}` }),
    probePath: '/tasks/probe_invalid/creations',
    submitPath: () => '/text2video',
    pollPath: (id) => `/tasks/${id}/creations`,
    buildPayload: (r) => ({
      model: r.modelId || 'viduq3-pro',
      prompt: r.prompt,
      duration: r.durationSeconds || 5,
      aspect_ratio: r.aspectRatio || '16:9',
    }),
    extractJobId: (d) => String(d['task_id'] || d['id'] || '') || undefined,
    parseStatus: (id, d) => {
      const st = String(d['state'] || d['status'] || '').toLowerCase();
      if (st === 'success' || st === 'completed') {
        const creations = Array.isArray(d['creations']) ? d['creations'] : [];
        return {
          providerJobId: id,
          status: 'succeeded',
          videoUrl: (asObj(creations[0])['url'] as string | undefined) || null,
          completedAt: new Date(),
        };
      }
      if (st === 'failed') {
        return { providerJobId: id, status: 'failed', errorMessage: 'Vidu generation failed' };
      }
      return { providerJobId: id, status: 'processing', progressPercent: 50 };
    },
  },
  pixverse: {
    baseUrl: 'https://app-api.pixverse.ai/openapi/v2',
    authHeader: (k) => ({ 'API-KEY': k, 'Ai-trace-id': crypto.randomUUID() }),
    probePath: '/video/result/0',
    submitPath: () => '/video/text/generate',
    pollPath: (id) => `/video/result/${id}`,
    buildPayload: (r) => ({
      model: r.modelId || 'v5',
      prompt: r.prompt,
      aspect_ratio: r.aspectRatio || '16:9',
      duration: r.durationSeconds || 5,
      quality: r.resolution === '1080p' ? '1080p' : '720p',
    }),
    extractJobId: (d) => String(asObj(d['Resp'])['video_id'] || d['video_id'] || '') || undefined,
    parseStatus: (id, d) => {
      const resp = asObj(d['Resp']);
      const st = Number(resp['status'] ?? d['status']);
      if (st === 1) {
        return {
          providerJobId: id,
          status: 'succeeded',
          videoUrl: (resp['url'] as string | undefined) || null,
          completedAt: new Date(),
        };
      }
      if (st === 7 || st === 8) {
        return { providerJobId: id, status: 'failed', errorMessage: `PixVerse failed (status ${st})` };
      }
      return { providerJobId: id, status: 'processing', progressPercent: 50 };
    },
  },
  pika: {
    baseUrl: 'https://api.dev.pika.art/v1',
    authHeader: (k) => ({ 'X-API-Key': k }),
    probePath: '/media/jobs/probe_invalid',
    submitPath: (r) => `/media/pika/${r.modelId || 'bytedance/seedance-2.5/text-to-video'}/text-to-video`,
    pollPath: (id) => `/media/jobs/${id}`,
    buildPayload: (r) => ({
      prompt: r.prompt,
      aspect_ratio: r.aspectRatio || '16:9',
      duration: r.durationSeconds || 5,
    }),
    extractJobId: (d) => String(d['request_id'] || d['id'] || '') || undefined,
    parseStatus: (id, d) => {
      const st = String(d['status'] || '').toLowerCase();
      if (st === 'completed' || st === 'succeeded') {
        const videoUrl = (d['video_url'] || asObj(d['output'])['url'] || null) as string | null;
        return { providerJobId: id, status: 'succeeded', videoUrl, completedAt: new Date() };
      }
      if (st === 'failed') {
        return { providerJobId: id, status: 'failed', errorMessage: String(d['error'] || 'Pika job failed') };
      }
      return { providerJobId: id, status: 'processing', progressPercent: 50 };
    },
  },
  freeind: {
    baseUrl: 'https://api.freeind.org/v1',
    authHeader: (k) => ({ Authorization: `Bearer ${k}` }),
    probePath: '/tasks/probe_invalid',
    submitPath: () => '/tasks',
    pollPath: (id) => `/tasks/${id}`,
    buildPayload: (r) => ({
      model: r.modelId,
      prompt: r.prompt,
      aspect_ratio: r.aspectRatio || '16:9',
      duration: r.durationSeconds || 5,
    }),
    extractJobId: (d) => String(d['id'] || d['task_id'] || '') || undefined,
    parseStatus: (id, d) => {
      const st = String(d['status'] || '').toLowerCase();
      if (st === 'completed' || st === 'succeeded' || st === 'success') {
        return {
          providerJobId: id,
          status: 'succeeded',
          videoUrl: (d['video_url'] as string | undefined) || null,
          completedAt: new Date(),
        };
      }
      if (st === 'failed' || st === 'error') {
        return { providerJobId: id, status: 'failed', errorMessage: String(d['error'] || 'FreeInd task failed') };
      }
      return { providerJobId: id, status: 'processing', progressPercent: 50 };
    },
  },
};

@Injectable()
export class UniversalAggregatorVideoAdapter implements VideoProviderAdapter {
  public providerId = 'aggregator-universal';

  public forProvider(providerId: string): UniversalAggregatorVideoAdapter {
    const instance = new UniversalAggregatorVideoAdapter();
    instance.providerId = providerId.toLowerCase();
    return instance;
  }

  private getSpec(): ProviderSpec {
    const spec = PROVIDER_SPECS[this.providerId];
    if (!spec) {
      throw new ProviderServerError(this.providerId, `No API spec configured for '${this.providerId}'`);
    }
    return spec;
  }

  private createClient(credentials: DecryptedCredentials) {
    const spec = this.getSpec();
    return axios.create({
      baseURL: credentials.baseUrl || spec.baseUrl,
      headers: {
        'Content-Type': 'application/json',
        ...spec.authHeader(credentials.apiKey),
      },
      timeout: 30000,
    });
  }

  public async validateCredentials(
    credentials: DecryptedCredentials,
  ): Promise<CredentialTestResult> {
    const start = Date.now();
    try {
      if (!credentials.apiKey || credentials.apiKey.length < 8) {
        throw new ProviderAuthError(this.providerId, 'API credentials invalid or too short');
      }
      const spec = this.getSpec();
      const client = this.createClient(credentials);
      const res = await client.get(spec.probePath, {
        validateStatus: (s: number) => s < 500,
      });

      if (res.status === 401 || res.status === 403) {
        return {
          isValid: false,
          message: `${this.providerId} API key rejected (${res.status})`,
          latencyMs: Date.now() - start,
        };
      }
      return {
        isValid: true,
        message: `${this.providerId.toUpperCase()} API credentials verified`,
        latencyMs: Date.now() - start,
      };
    } catch (err: unknown) {
      return {
        isValid: false,
        message: err instanceof Error ? err.message : 'Validation failed',
        latencyMs: Date.now() - start,
      };
    }
  }

  public async generateVideo(
    credentials: DecryptedCredentials,
    request: VideoGenerationRequest,
    _idempotencyKey: string,
  ): Promise<ProviderGenerationAccepted> {
    const spec = this.getSpec();
    const client = this.createClient(credentials);
    try {
      const response = await client.post<Record<string, unknown>>(
        spec.submitPath(request),
        spec.buildPayload(request),
      );

      const jobId = spec.extractJobId(asObj(response.data));
      if (!jobId) {
        throw new ProviderServerError(
          this.providerId,
          `Missing task id in ${this.providerId} response`,
        );
      }

      return {
        providerJobId: jobId,
        status: 'queued',
        estimatedDurationSeconds: 45,
      };
    } catch (error: unknown) {
      if (error instanceof ProviderServerError) throw error;
      this.handleAxiosError(error);
    }
  }

  public async getGenerationStatus(
    credentials: DecryptedCredentials,
    providerJobId: string,
  ): Promise<ProviderGenerationStatus> {
    const spec = this.getSpec();
    const client = this.createClient(credentials);
    try {
      const response = await client.get<Record<string, unknown>>(spec.pollPath(providerJobId));
      return spec.parseStatus(providerJobId, asObj(response.data));
    } catch (error: unknown) {
      this.handleAxiosError(error);
    }
  }

  private handleAxiosError(error: unknown): never {
    if (axios.isAxiosError(error)) {
      const err = error as AxiosError<{ message?: string; detail?: string; error?: string }>;
      const status = err.response?.status;
      const msg =
        err.response?.data?.message ||
        err.response?.data?.detail ||
        err.response?.data?.error ||
        err.message;
      if (status === 401 || status === 403) throw new ProviderAuthError(this.providerId, msg);
      if (status === 402) throw new ProviderQuotaExhaustedError(this.providerId, msg);
      if (status === 429) throw new ProviderRateLimitError(this.providerId, msg);
      throw new ProviderServerError(this.providerId, msg);
    }
    throw new ProviderServerError(this.providerId, 'Provider request failed');
  }
}
