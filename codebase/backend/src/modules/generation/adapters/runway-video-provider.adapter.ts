import { Injectable } from '@nestjs/common';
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

const DEFAULT_BASE_URL = 'https://api.dev.runwayml.com/v1';
const RUNWAY_API_VERSION = '2024-11-06';

@Injectable()
export class RunwayVideoProviderAdapter implements VideoProviderAdapter {
  public readonly providerId = 'runway';

  private createClient(credentials: DecryptedCredentials) {
    return axios.create({
      baseURL: credentials.baseUrl || DEFAULT_BASE_URL,
      headers: {
        Authorization: `Bearer ${credentials.apiKey}`,
        'X-Runway-Version': RUNWAY_API_VERSION,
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
        throw new ProviderAuthError(this.providerId, 'API key invalid or too short');
      }
      const client = this.createClient(credentials);
      const res = await client.get('/organization', {
        validateStatus: (s: number) => s < 500,
      });

      if (res.status === 401 || res.status === 403) {
        return {
          isValid: false,
          message: 'Runway API key rejected (unauthorized)',
          latencyMs: Date.now() - start,
        };
      }

      if (res.status >= 200 && res.status < 300) {
        return {
          isValid: true,
          message: 'Runway Developer API credentials verified',
          latencyMs: Date.now() - start,
          providerInfo: res.data as Record<string, unknown>,
        };
      }

      return {
        isValid: true,
        message: 'Runway Developer API key accepted',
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
    idempotencyKey: string,
  ): Promise<ProviderGenerationAccepted> {
    const client = this.createClient(credentials);
    const endpoint = request.imageUrl ? '/image_to_video' : '/text_to_video';
    const ratio = request.aspectRatio === '9:16' ? '720:1280' : '1280:720';
    const model = request.modelId || 'gen4_turbo';

    const payload: Record<string, unknown> = {
      model,
      promptText: request.prompt,
      ratio,
      duration: request.durationSeconds || 5,
      ...(request.imageUrl ? { promptImage: request.imageUrl } : {}),
    };

    try {
      const response = await client.post<{ id?: string }>(endpoint, payload, {
        headers: { 'Idempotency-Key': idempotencyKey },
      });

      if (!response.data?.id) {
        throw new ProviderServerError(this.providerId, 'Missing task id in Runway response');
      }

      return {
        providerJobId: response.data.id,
        status: 'queued',
        estimatedDurationSeconds: 60,
      };
    } catch (error: unknown) {
      if (error instanceof ProviderServerError) throw error;
      if (axios.isAxiosError(error)) {
        const err = error as AxiosError<{ error?: string; message?: string }>;
        const msg = err.response?.data?.error || err.response?.data?.message || err.message;
        if (err.response?.status === 401 || err.response?.status === 403) {
          throw new ProviderAuthError(this.providerId, msg);
        }
        if (err.response?.status === 402) {
          throw new ProviderQuotaExhaustedError(this.providerId, msg);
        }
        if (err.response?.status === 429) {
          throw new ProviderRateLimitError(this.providerId, msg);
        }
        throw new ProviderServerError(this.providerId, msg);
      }
      throw new ProviderServerError(this.providerId, 'Network error');
    }
  }

  public async getGenerationStatus(
    credentials: DecryptedCredentials,
    providerJobId: string,
  ): Promise<ProviderGenerationStatus> {
    const client = this.createClient(credentials);
    try {
      const response = await client.get<{
        status?: 'PENDING' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'CANCELLED' | 'THROTTLED';
        output?: string[];
        failure?: string;
        failureCode?: string;
      }>(`/tasks/${providerJobId}`);

      const status = response.data?.status;
      if (status === 'SUCCEEDED') {
        return {
          providerJobId,
          status: 'succeeded',
          progressPercent: 100,
          videoUrl: response.data?.output?.[0] || null,
          completedAt: new Date(),
        };
      }
      if (status === 'FAILED' || status === 'CANCELLED') {
        return {
          providerJobId,
          status: 'failed',
          errorCode: response.data?.failureCode,
          errorMessage: response.data?.failure || 'Runway generation failed',
        };
      }
      return {
        providerJobId,
        status: status === 'RUNNING' ? 'processing' : 'queued',
        progressPercent: status === 'RUNNING' ? 50 : 10,
      };
    } catch (error: unknown) {
      throw new ProviderServerError(
        this.providerId,
        error instanceof Error ? error.message : 'Status check failed',
      );
    }
  }
}
