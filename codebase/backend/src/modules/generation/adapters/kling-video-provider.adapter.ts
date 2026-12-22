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

const DEFAULT_BASE_URL = 'https://api-singapore.klingai.com';

@Injectable()
export class KlingVideoProviderAdapter implements VideoProviderAdapter {
  public readonly providerId = 'kling-ai';

  private resolveAuthHeader(apiKey: string): string {
    if (apiKey.includes(':')) {
      const [ak, sk] = apiKey.split(':');
      if (ak && sk) {
        const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
        const now = Math.floor(Date.now() / 1000);
        const payload = Buffer.from(
          JSON.stringify({ iss: ak.trim(), exp: now + 1800, nbf: now - 5 }),
        ).toString('base64url');
        const signature = crypto
          .createHmac('sha256', sk.trim())
          .update(`${header}.${payload}`)
          .digest('base64url');
        return `Bearer ${header}.${payload}.${signature}`;
      }
    }
    return `Bearer ${apiKey}`;
  }

  private createClient(credentials: DecryptedCredentials) {
    return axios.create({
      baseURL: credentials.baseUrl || DEFAULT_BASE_URL,
      headers: {
        Authorization: this.resolveAuthHeader(credentials.apiKey),
        'Content-Type': 'application/json',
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
        throw new ProviderAuthError(this.providerId, 'Kling API credentials invalid or too short');
      }
      const client = this.createClient(credentials);
      const res = await client.get('/v1/videos/text2video/probe_invalid', {
        validateStatus: (s: number) => s < 500,
      });

      if (res.status === 401 || res.status === 403) {
        return {
          isValid: false,
          message: 'Kling AI credentials rejected (unauthorized)',
          latencyMs: Date.now() - start,
        };
      }

      return {
        isValid: true,
        message: 'Kling AI credentials verified',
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
    const client = this.createClient(credentials);
    const rawModel = request.modelId || 'kling-v2-6';
    const isLegacyV1Path =
      rawModel.startsWith('kling-v1') ||
      rawModel.startsWith('kling-v2') ||
      (credentials.baseUrl || '').includes('/v1');
    const legacyMode = rawModel.includes('pro') ? 'pro' : 'std';
    // kling-v1 / kling-v1.5 are discontinued on Kling API — migrate automatically to kling-v2-6
    const model =
      rawModel === 'kling-v1' ||
      rawModel === 'kling-v1-standard' ||
      rawModel === 'kling-v1-pro' ||
      rawModel === 'kling-v1.5'
        ? 'kling-v2-6'
        : rawModel;
    const endpoint = isLegacyV1Path ? '/v1/videos/text2video' : `/text-to-video/${model}`;
    const body = isLegacyV1Path
      ? {
          model_name: model,
          mode: legacyMode,
          prompt: request.prompt,
          ...(request.negativePrompt ? { negative_prompt: request.negativePrompt } : {}),
          aspect_ratio: request.aspectRatio === '9:16' ? '9:16' : '16:9',
          duration: String(request.durationSeconds || 5),
        }
      : {
          prompt: request.prompt,
          ...(request.negativePrompt ? { negative_prompt: request.negativePrompt } : {}),
          settings: {
            resolution: request.resolution || '1080p',
            aspect_ratio: request.aspectRatio === '9:16' ? '9:16' : '16:9',
            duration: request.durationSeconds || 5,
          },
        };

    try {
      const response = await client.post<{
        task_id?: string;
        id?: string;
        data?: { task_id?: string };
      }>(endpoint, body);

      const taskId = response.data?.data?.task_id || response.data?.task_id || response.data?.id;
      if (!taskId) {
        throw new ProviderServerError(this.providerId, 'Missing task_id in Kling AI response');
      }

      return {
        providerJobId: taskId,
        status: 'queued',
        estimatedDurationSeconds: 60,
      };
    } catch (error: unknown) {
      if (error instanceof ProviderServerError) throw error;
      if (axios.isAxiosError(error)) {
        const err = error as AxiosError<{ message?: string }>;
        const msg = err.response?.data?.message || err.message;
        const status = err.response?.status;
        if (status === 401 || status === 403) throw new ProviderAuthError(this.providerId, msg);
        if (status === 402) throw new ProviderQuotaExhaustedError(this.providerId, msg);
        if (status === 429) throw new ProviderRateLimitError(this.providerId, msg);
        throw new ProviderServerError(this.providerId, msg);
      }
      throw new ProviderServerError(this.providerId, 'Kling request failed');
    }
  }

  public async getGenerationStatus(
    credentials: DecryptedCredentials,
    providerJobId: string,
  ): Promise<ProviderGenerationStatus> {
    const client = this.createClient(credentials);
    try {
      const response = await client.get<{
        status?: string;
        video_url?: string;
        data?: {
          task_status?: string;
          task_status_msg?: string;
          task_result?: { videos?: Array<{ url: string }> };
        };
      }>(`/v1/videos/text2video/${providerJobId}`);

      const data = response.data?.data;
      const status = (data?.task_status || response.data?.status || '').toLowerCase();

      if (status === 'succeed' || status === 'success' || status === 'completed') {
        return {
          providerJobId,
          status: 'succeeded',
          videoUrl: data?.task_result?.videos?.[0]?.url || response.data?.video_url || null,
          completedAt: new Date(),
        };
      }
      if (status === 'failed') {
        return {
          providerJobId,
          status: 'failed',
          errorMessage: data?.task_status_msg || 'Kling video rendering failed',
        };
      }
      return {
        providerJobId,
        status: 'processing',
        progressPercent: 50,
      };
    } catch (error: unknown) {
      if (axios.isAxiosError(error)) {
        const err = error as AxiosError<{ message?: string }>;
        throw new ProviderServerError(this.providerId, err.message);
      }
      throw new ProviderServerError(this.providerId, 'Polling failed');
    }
  }
}
