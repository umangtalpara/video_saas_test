import { Injectable, Logger } from '@nestjs/common';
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
import { S3StorageService } from '../../media/services/s3-storage.service';

const DEFAULT_COSMOS_BASE_URL = 'https://ai.api.nvidia.com/v1';
const MODELS_PROBE_URL = 'https://integrate.api.nvidia.com/v1/models';

@Injectable()
export class NvidiaVideoProviderAdapter implements VideoProviderAdapter {
  public readonly providerId = 'nvidia-cosmos';
  private readonly logger = new Logger(NvidiaVideoProviderAdapter.name);

  constructor(private readonly s3StorageService: S3StorageService) {}

  private createClient(credentials: DecryptedCredentials) {
    return axios.create({
      baseURL: credentials.baseUrl || DEFAULT_COSMOS_BASE_URL,
      headers: {
        Authorization: `Bearer ${credentials.apiKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      timeout: 120000,
    });
  }

  public async validateCredentials(
    credentials: DecryptedCredentials,
  ): Promise<CredentialTestResult> {
    const start = Date.now();
    try {
      if (!credentials.apiKey || credentials.apiKey.length < 10) {
        throw new ProviderAuthError(this.providerId, 'NVIDIA API key invalid or too short');
      }

      await axios.get(MODELS_PROBE_URL, {
        headers: { Authorization: `Bearer ${credentials.apiKey}` },
        timeout: 15000,
      });

      return {
        isValid: true,
        message: 'NVIDIA API key verified successfully against integrate.api.nvidia.com',
        latencyMs: Date.now() - start,
      };
    } catch (err: unknown) {
      const msg = axios.isAxiosError(err)
        ? (err.response?.data as { detail?: string; message?: string } | undefined)?.detail ||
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
    const resolution = request.aspectRatio === '9:16' ? '480_9_16' : '480_16_9';
    const fps = 24;
    const duration = Math.min(Math.max(request.durationSeconds || 5, 1), 10);
    const numFrames = Math.min(Math.max(duration * fps, 25), 121);
    const modelSlug =
      !request.modelId ||
      request.modelId === 'cosmos-3-nano' ||
      request.modelId === 'cosmos3-nano' ||
      request.modelId === 'cosmos-1.0-generate-7b'
        ? 'cosmos3-nano'
        : request.modelId;

    try {
      const response = await client.post<{
        b64_video?: string;
        id?: string;
        request_id?: string;
      }>(`/cosmos/nvidia/${modelSlug}`, {
        model_mode: request.imageUrl ? 'image2video' : 'text2video',
        prompt: request.prompt,
        ...(request.negativePrompt ? { negative_prompt: request.negativePrompt } : {}),
        num_inference_steps: 35,
        guidance_scale: 6,
        flow_shift: 10,
        fps,
        resolution,
        num_frames: numFrames,
      });

      if (response.data?.b64_video) {
        const jobId = `nv-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
        const buffer = Buffer.from(response.data.b64_video, 'base64');
        const s3Key = `providers/nvidia/${jobId}.mp4`;
        const uploaded = await this.s3StorageService.uploadBuffer(s3Key, buffer, 'video/mp4');
        this.logger.log(`Uploaded NVIDIA Cosmos3 Nano video to S3: ${s3Key}`);
        return {
          providerJobId: jobId,
          status: 'succeeded',
          videoUrl: uploaded.publicUrl,
          estimatedDurationSeconds: 0,
        };
      }

      const providerJobId =
        response.data?.id || response.data?.request_id || `nv-job-${Date.now()}`;
      return {
        providerJobId,
        status: 'queued',
        estimatedDurationSeconds: 45,
        rawResponse: response.data as Record<string, unknown>,
      };
    } catch (error: unknown) {
      this.handleAxiosError(error);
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
        output_url?: string;
        error?: string;
      }>(`/tasks/${providerJobId}`);

      const data = response.data;
      const statusStr = (data?.status || 'processing').toLowerCase();

      if (statusStr === 'success' || statusStr === 'completed') {
        return {
          providerJobId,
          status: 'succeeded',
          videoUrl: data.video_url || data.output_url || null,
          completedAt: new Date(),
        };
      }
      if (statusStr === 'failed' || statusStr === 'error') {
        return {
          providerJobId,
          status: 'failed',
          errorMessage: data.error || 'NVIDIA generation failed',
        };
      }
      return {
        providerJobId,
        status: 'processing',
        progressPercent: 50,
      };
    } catch (error: unknown) {
      this.handleAxiosError(error);
    }
  }

  private handleAxiosError(error: unknown): never {
    if (axios.isAxiosError(error)) {
      const err = error as AxiosError<{ message?: string; detail?: string }>;
      const status = err.response?.status;
      const msg = err.response?.data?.message || err.response?.data?.detail || err.message;
      if (status === 401 || status === 403) throw new ProviderAuthError(this.providerId, msg);
      if (status === 402) throw new ProviderQuotaExhaustedError(this.providerId, msg);
      if (status === 429) throw new ProviderRateLimitError(this.providerId, msg);
      if (status === 404) {
        throw new ProviderServerError(
          this.providerId,
          'NVIDIA Cosmos3 Nano endpoint returned 404. Your API key may lack Public API Endpoints / Cosmos preview access in build.nvidia.com — enable access or use Switch Provider.',
        );
      }
      throw new ProviderServerError(this.providerId, msg);
    }
    throw new ProviderServerError(
      this.providerId,
      error instanceof Error ? error.message : 'Unknown error',
    );
  }
}
