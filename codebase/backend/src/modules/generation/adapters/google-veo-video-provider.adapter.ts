import { Injectable, Optional } from '@nestjs/common';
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

const DEFAULT_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';

interface MediaPart {
  type?: string;
  data?: string;
  uri?: string;
  mime_type?: string;
}

interface InteractionUsage {
  total_tokens?: number;
  total_input_tokens?: number;
  total_output_tokens?: number;
  total_thought_tokens?: number;
  total_cached_tokens?: number;
  output_tokens_by_modality?: Array<{ modality?: string; tokens?: number }>;
}

interface InteractionResponse {
  id?: string;
  model?: string;
  status?: string;
  usage?: InteractionUsage;
  output_video?: MediaPart;
  outputs?: MediaPart[];
  steps?: Array<{ type?: string; content?: MediaPart[] }>;
  error?: { message?: string };
}

function extractUsage(data?: InteractionResponse) {
  const u = data?.usage;
  if (!u && !data?.model) return undefined;
  const videoTokens = u?.output_tokens_by_modality?.find((m) => m.modality === 'video')?.tokens;
  const audioTokens = u?.output_tokens_by_modality?.find((m) => m.modality === 'audio')?.tokens;
  return {
    inputTokens: u?.total_input_tokens ?? 0,
    outputTokens: u?.total_output_tokens ?? 0,
    videoOutputTokens: videoTokens ?? u?.total_output_tokens ?? 0,
    audioOutputTokens: audioTokens ?? 0,
    thoughtTokens: u?.total_thought_tokens ?? 0,
    cachedTokens: u?.total_cached_tokens ?? 0,
    totalTokens: u?.total_tokens ?? 0,
    actualModel: data?.model,
  };
}

function extractInteractionVideo(data?: InteractionResponse): MediaPart | undefined {
  if (!data) return undefined;
  if (data.output_video?.data || data.output_video?.uri) return data.output_video;
  const fromOutputs = data.outputs?.find((o) => o.data || o.uri);
  if (fromOutputs) return fromOutputs;
  const stepParts = (data.steps || [])
    .filter((s) => s.type === 'model_output')
    .flatMap((s) => s.content || []);
  return stepParts.find((p) => (p.type === 'video' || p.mime_type?.startsWith('video/')) && (p.data || p.uri))
    || stepParts.find((p) => p.data || p.uri);
}

@Injectable()
export class GoogleVeoVideoProviderAdapter implements VideoProviderAdapter {
  public readonly providerId = 'google-ai';

  constructor(@Optional() private readonly s3StorageService?: S3StorageService) {}

  private createClient(credentials: DecryptedCredentials) {
    return axios.create({
      baseURL: credentials.baseUrl || DEFAULT_BASE_URL,
      headers: {
        'x-goog-api-key': credentials.apiKey,
        'Content-Type': 'application/json',
      },
      timeout: 120000,
    });
  }

  private mapError(error: unknown, fallback: string): never {
    if (error instanceof ProviderServerError || error instanceof ProviderAuthError ||
        error instanceof ProviderQuotaExhaustedError || error instanceof ProviderRateLimitError) {
      throw error;
    }
    if (axios.isAxiosError(error)) {
      const err = error as AxiosError<{ error?: { message?: string }; message?: string }>;
      const status = err.response?.status;
      const msg = err.response?.data?.error?.message || err.response?.data?.message || err.message;
      if (status === 401 || status === 403) throw new ProviderAuthError(this.providerId, msg);
      if (status === 402) throw new ProviderQuotaExhaustedError(this.providerId, msg);
      if (status === 429) throw new ProviderRateLimitError(this.providerId, msg);
      throw new ProviderServerError(this.providerId, msg);
    }
    throw new ProviderServerError(this.providerId, fallback);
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
        message: 'Google AI API key verified against generativelanguage.googleapis.com',
        latencyMs: Date.now() - start,
      };
    } catch (err: unknown) {
      const msg = axios.isAxiosError(err)
        ? (err.response?.data as { error?: { message?: string } } | undefined)?.error?.message || err.message
        : err instanceof Error ? err.message : 'Validation failed';
      return { isValid: false, message: msg, latencyMs: Date.now() - start };
    }
  }

  public async generateVideo(
    credentials: DecryptedCredentials,
    request: VideoGenerationRequest,
    _idempotencyKey: string,
  ): Promise<ProviderGenerationAccepted> {
    const client = this.createClient(credentials);
    const model = request.modelId || 'gemini-omni-1.2-flash';

    try {
      if (model.startsWith('gemini-omni')) {
        const resFormat: Record<string, string> = {
          type: 'video',
          aspect_ratio: request.aspectRatio === '16:9' ? '16:9' : '9:16',
          duration: `${Math.min(Math.max(Math.round(request.durationSeconds || 5), 3), 15)}s`,
        };
        if (request.resolution) resFormat['resolution'] = request.resolution;
        const res = await client.post<InteractionResponse>('/interactions', {
          model,
          input: request.prompt,
          generation_config: { video_config: { task: 'text_to_video' } },
          response_format: resFormat,
        });
        const id = res.data?.id;
        if (id) {
          return { providerJobId: `interactions/${id}`, status: 'queued', estimatedDurationSeconds: 60 };
        }
        const video = extractInteractionVideo(res.data);
        if (!video?.data && !video?.uri) {
          throw new ProviderServerError(this.providerId, 'Missing interaction id or video in Gemini Omni response');
        }
        const jobId = `inline-${Date.now()}`;
        if (video.data && this.s3StorageService) {
          const key = `providers/google-ai/${jobId}.mp4`;
          await this.s3StorageService.uploadBuffer(key, Buffer.from(video.data, 'base64'), video.mime_type || 'video/mp4');
          return { providerJobId: `s3:${key}`, status: 'queued', estimatedDurationSeconds: 5 };
        }
        return { providerJobId: video.uri ? `uri:${video.uri}` : jobId, status: 'queued', estimatedDurationSeconds: 5 };
      }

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
      return { providerJobId: response.data.name, status: 'queued', estimatedDurationSeconds: 60 };
    } catch (error: unknown) {
      this.mapError(error, 'Google AI video request failed');
    }
  }

  public async getGenerationStatus(
    credentials: DecryptedCredentials,
    providerJobId: string,
  ): Promise<ProviderGenerationStatus> {
    if (providerJobId.startsWith('s3:') && this.s3StorageService) {
      const signed = await this.s3StorageService.generatePresignedGetUrl(providerJobId.slice(3), 3600);
      return { providerJobId, status: 'succeeded', videoUrl: signed, completedAt: new Date() };
    }
    if (providerJobId.startsWith('uri:')) {
      return { providerJobId, status: 'succeeded', videoUrl: providerJobId.slice(4), completedAt: new Date() };
    }

    const client = this.createClient(credentials);
    try {
      if (providerJobId.startsWith('interactions/')) {
        const res = await client.get<InteractionResponse>(`/${providerJobId}`);
        const st = String(res.data?.status || '').toLowerCase();
        if (st === 'failed' || res.data?.error) {
          return { providerJobId, status: 'failed', errorMessage: res.data?.error?.message || 'Gemini Omni generation failed' };
        }
        const video = extractInteractionVideo(res.data);
        const usage = extractUsage(res.data);
        if (video?.uri) {
          return { providerJobId, status: 'succeeded', videoUrl: video.uri, completedAt: new Date(), usage };
        }
        if (video?.data && this.s3StorageService) {
          const key = `providers/google-ai/${providerJobId.replace(/[^a-zA-Z0-9_-]/g, '-')}.mp4`;
          await this.s3StorageService.uploadBuffer(key, Buffer.from(video.data, 'base64'), video.mime_type || 'video/mp4');
          const signed = await this.s3StorageService.generatePresignedGetUrl(key, 3600);
          return { providerJobId, status: 'succeeded', videoUrl: signed, completedAt: new Date(), usage };
        }
        if (st === 'completed') {
          return { providerJobId, status: 'failed', errorMessage: 'Gemini Omni interaction completed without a video payload' };
        }
        return { providerJobId, status: 'processing', progressPercent: 60 };
      }

      const endpoint = providerJobId.startsWith('operations/') || providerJobId.includes('/operations/')
        ? `/${providerJobId.replace(/^\//, '')}`
        : `/operations/${providerJobId}`;
      const response = await client.get<{
        done?: boolean;
        error?: { message?: string };
        response?: { video?: { uri?: string }; generateVideoResponse?: { generatedSamples?: Array<{ video?: { uri?: string } }> } };
      }>(endpoint);
      const data = response.data;
      if (data?.done) {
        if (data.error) return { providerJobId, status: 'failed', errorMessage: data.error.message || 'Veo generation failed' };
        const videoUrl = data.response?.generateVideoResponse?.generatedSamples?.[0]?.video?.uri || data.response?.video?.uri || null;
        return { providerJobId, status: 'succeeded', videoUrl, completedAt: new Date() };
      }
      return { providerJobId, status: 'processing', progressPercent: 60 };
    } catch (error: unknown) {
      this.mapError(error, 'Polling failed');
    }
  }
}
