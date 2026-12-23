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

const DEFAULT_BASE_URL = 'https://api.minimax.io/v2';

@Injectable()
export class MiniMaxVideoProviderAdapter implements VideoProviderAdapter {
  public readonly providerId = 'minimax-hailuo';

  private createClient(credentials: DecryptedCredentials) {
    return axios.create({
      baseURL: credentials.baseUrl || DEFAULT_BASE_URL,
      headers: {
        Authorization: `Bearer ${credentials.apiKey}`,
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
        throw new ProviderAuthError(this.providerId, 'MiniMax API key invalid or too short');
      }
      const client = this.createClient(credentials);
      const isV1 = (credentials.baseUrl || DEFAULT_BASE_URL).includes('/v1');
      const probePath = isV1
        ? '/query/video_generation?task_id=probe_invalid'
        : '/query/video_generation/probe_invalid';
      const res = await client.get<{ base_resp?: { status_code?: number; status_msg?: string } }>(
        probePath,
        { validateStatus: (s: number) => s < 500 },
      );

      const code = res.data?.base_resp?.status_code;
      if (res.status === 401 || res.status === 403 || code === 1004 || code === 2049) {
        return {
          isValid: false,
          message: res.data?.base_resp?.status_msg || 'MiniMax API key rejected',
          latencyMs: Date.now() - start,
        };
      }

      return {
        isValid: true,
        message: 'MiniMax Hailuo API key verified',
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
    const model = request.modelId || 'MiniMax-H3';
    const isV2 = !(credentials.baseUrl || DEFAULT_BASE_URL).includes('/v1');
    const payload = isV2
      ? {
          model,
          content: [{ type: 'text', text: request.prompt }],
          ...(request.durationSeconds
            ? { duration: Math.min(Math.max(request.durationSeconds, 2), 15) }
            : {}),
          ...(request.aspectRatio ? { aspect_ratio: request.aspectRatio } : {}),
        }
      : { model, prompt: request.prompt };

    try {
      const response = await client.post<{
        task_id?: string;
        task?: { id?: string };
        base_resp?: { status_code?: number; status_msg?: string };
      }>('/video_generation', payload);

      const data = response.data;
      if (data?.base_resp?.status_code && data.base_resp.status_code !== 0) {
        throw new ProviderServerError(
          this.providerId,
          data.base_resp.status_msg || 'MiniMax generation rejected',
        );
      }

      const taskId = data?.task_id || data?.task?.id;
      if (!taskId) {
        throw new ProviderServerError(this.providerId, 'Missing task_id in MiniMax response');
      }

      return {
        providerJobId: taskId,
        status: 'queued',
        estimatedDurationSeconds: 60,
      };
    } catch (error: unknown) {
      if (error instanceof ProviderServerError) throw error;
      if (axios.isAxiosError(error)) {
        const err = error as AxiosError<{
          message?: string;
          error?: { message?: string };
          base_resp?: { status_msg?: string };
        }>;
        const msg =
          err.response?.data?.error?.message ||
          err.response?.data?.base_resp?.status_msg ||
          err.response?.data?.message ||
          err.message;
        const status = err.response?.status;
        if (status === 401 || status === 403) throw new ProviderAuthError(this.providerId, msg);
        if (status === 402) throw new ProviderQuotaExhaustedError(this.providerId, msg);
        if (status === 429) throw new ProviderRateLimitError(this.providerId, msg);
        throw new ProviderServerError(this.providerId, msg);
      }
      throw new ProviderServerError(this.providerId, 'MiniMax request failed');
    }
  }

  public async getGenerationStatus(
    credentials: DecryptedCredentials,
    providerJobId: string,
  ): Promise<ProviderGenerationStatus> {
    const client = this.createClient(credentials);
    const isV1 = (credentials.baseUrl || DEFAULT_BASE_URL).includes('/v1');
    const queryPath = isV1
      ? `/query/video_generation?task_id=${providerJobId}`
      : `/query/video_generation/${providerJobId}`;

    try {
      const response = await client.get<{
        status?: string;
        file_id?: string;
        download_url?: string;
        task?: { status?: string; content?: { url?: string } };
      }>(queryPath);

      const data = response.data;
      const status = (data?.task?.status || data?.status || '').toLowerCase();
      const videoUrl =
        data?.task?.content?.url ||
        data?.download_url ||
        (data?.file_id
          ? `https://api.minimax.io/v1/files/retrieve?file_id=${data.file_id}`
          : null);

      if (status === 'success' || status === 'succeeded' || status === 'completed' || (videoUrl && !status)) {
        return {
          providerJobId,
          status: 'succeeded',
          videoUrl,
          completedAt: new Date(),
        };
      }
      if (status === 'failed' || status === 'cancelled') {
        return {
          providerJobId,
          status: 'failed',
          errorMessage: 'MiniMax video rendering failed',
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
