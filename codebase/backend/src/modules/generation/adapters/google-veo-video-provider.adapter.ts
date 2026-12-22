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

const DEFAULT_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';

@Injectable()
export class GoogleVeoVideoProviderAdapter implements VideoProviderAdapter {
  public readonly providerId = 'google-ai';

  private createClient(credentials: DecryptedCredentials) {
    return axios.create({
      baseURL: credentials.baseUrl || DEFAULT_BASE_URL,
      headers: {
        'x-goog-api-key': credentials.apiKey,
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
      if (!credentials.apiKey || credentials.apiKey.length < 10) {
        throw new ProviderAuthError(this.providerId, 'Google AI API key invalid or too short');
      }
      const client = this.createClient(credentials);
      await client.get('/models?pageSize=1');
      return {
        isValid: true,
        message: 'Google AI / Veo API key verified against generativelanguage.googleapis.com',
        latencyMs: Date.now() - start,
      };
    } catch (err: unknown) {
      const msg = axios.isAxiosError(err)
        ? (err.response?.data as { error?: { message?: string } } | undefined)?.error?.message ||
          err.message
        : err instanceof Error
          ? err.message
          : 'Validation failed';
      return {
        isValid: false,
        message: msg,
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
    const rawModel = request.modelId || 'veo-3.1-generate-preview';
    const modelMap: Record<string, string> = {
      'veo-2': 'veo-3.1-generate-preview',
      'veo-2.0-generate-001': 'veo-3.1-generate-preview',
      'veo-3.0-generate-001': 'veo-3.1-generate-preview',
      'veo-3.1-generate-001': 'veo-3.1-generate-preview',
      'veo-3.1-fast-generate-001': 'veo-3.1-fast-generate-preview',
    };
    const model = modelMap[rawModel] || rawModel;

    try {
      const response = await client.post<{ name?: string }>(
        `/models/${model}:predictLongRunning`,
        {
          instances: [{ prompt: request.prompt }],
          parameters: {
            sampleCount: 1,
            aspectRatio: request.aspectRatio === '9:16' ? '9:16' : '16:9',
            durationSeconds: request.durationSeconds || 5,
            ...(request.resolution ? { resolution: request.resolution } : {}),
            ...(request.negativePrompt ? { negativePrompt: request.negativePrompt } : {}),
          },
        },
      );

      if (!response.data?.name) {
        throw new ProviderServerError(this.providerId, 'Missing operation name in Google Veo response');
      }

      return {
        providerJobId: response.data.name,
        status: 'queued',
        estimatedDurationSeconds: 60,
      };
    } catch (error: unknown) {
      if (error instanceof ProviderServerError) throw error;
      if (axios.isAxiosError(error)) {
        const err = error as AxiosError<{ error?: { message?: string } }>;
        const status = err.response?.status;
        const msg = err.response?.data?.error?.message || err.message;
        if (status === 401 || status === 403) throw new ProviderAuthError(this.providerId, msg);
        if (status === 402) throw new ProviderQuotaExhaustedError(this.providerId, msg);
        if (status === 429) throw new ProviderRateLimitError(this.providerId, msg);
        throw new ProviderServerError(this.providerId, msg);
      }
      throw new ProviderServerError(this.providerId, 'Google Veo request failed');
    }
  }

  public async getGenerationStatus(
    credentials: DecryptedCredentials,
    providerJobId: string,
  ): Promise<ProviderGenerationStatus> {
    const client = this.createClient(credentials);
    const endpoint = providerJobId.startsWith('operations/') || providerJobId.includes('/operations/')
      ? `/${providerJobId.replace(/^\//, '')}`
      : `/operations/${providerJobId}`;

    try {
      const response = await client.get<{
        done?: boolean;
        error?: { message?: string };
        response?: {
          video?: { uri?: string };
          generateVideoResponse?: {
            generatedSamples?: Array<{ video?: { uri?: string } }>;
          };
        };
      }>(endpoint);

      const data = response.data;
      if (data?.done) {
        if (data.error) {
          return {
            providerJobId,
            status: 'failed',
            errorMessage: data.error.message || 'Veo generation failed',
          };
        }
        const videoUrl =
          data.response?.generateVideoResponse?.generatedSamples?.[0]?.video?.uri ||
          data.response?.video?.uri ||
          null;
        return {
          providerJobId,
          status: 'succeeded',
          videoUrl,
          completedAt: new Date(),
        };
      }
      return {
        providerJobId,
        status: 'processing',
        progressPercent: 60,
      };
    } catch (error: unknown) {
      if (axios.isAxiosError(error)) {
        const err = error as AxiosError<{ error?: { message?: string }; message?: string }>;
        const msg = err.response?.data?.error?.message || err.response?.data?.message || err.message;
        throw new ProviderServerError(this.providerId, msg);
      }
      throw new ProviderServerError(this.providerId, 'Polling failed');
    }
  }
}
