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

const DEFAULT_BASE_URL = 'https://api-inference.huggingface.co/models';
const WHOAMI_URL = 'https://huggingface.co/api/whoami-v2';
const MAX_MODEL_LOAD_RETRIES = 3;

@Injectable()
export class HuggingFaceVideoProviderAdapter implements VideoProviderAdapter {
  public readonly providerId = 'huggingface';
  private readonly logger = new Logger(HuggingFaceVideoProviderAdapter.name);

  constructor(private readonly s3StorageService: S3StorageService) {}

  private createClient(credentials: DecryptedCredentials) {
    return axios.create({
      baseURL: credentials.baseUrl || DEFAULT_BASE_URL,
      headers: {
        Authorization: `Bearer ${credentials.apiKey}`,
      },
      timeout: 120000,
    });
  }

  public async validateCredentials(
    credentials: DecryptedCredentials,
  ): Promise<CredentialTestResult> {
    const start = Date.now();
    try {
      if (!credentials.apiKey || !credentials.apiKey.startsWith('hf_')) {
        throw new ProviderAuthError(this.providerId, 'Hugging Face API token must start with "hf_"');
      }

      const response = await axios.get<{ name?: string; type?: string }>(WHOAMI_URL, {
        headers: { Authorization: `Bearer ${credentials.apiKey}` },
        timeout: 15000,
      });

      return {
        isValid: true,
        message: `Hugging Face token verified${response.data?.name ? ` (${response.data.name})` : ''}`,
        latencyMs: Date.now() - start,
        providerInfo: response.data as Record<string, unknown>,
      };
    } catch (err: unknown) {
      const msg = axios.isAxiosError(err)
        ? (err.response?.data as { error?: string } | undefined)?.error || err.message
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
    const model = request.modelId || 'damo-vilab/text-to-video-ms-1.7b';
    const jobId = `hf-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`;

    for (let attempt = 0; attempt <= MAX_MODEL_LOAD_RETRIES; attempt++) {
      try {
        const response = await client.post(
          `/${model}`,
          {
            inputs: request.prompt,
            ...(request.negativePrompt
              ? { parameters: { negative_prompt: request.negativePrompt } }
              : {}),
          },
          { responseType: 'arraybuffer' },
        );

        const buffer = Buffer.from(response.data as ArrayBuffer);
        if (buffer.length === 0) {
          throw new ProviderServerError(this.providerId, 'Empty video buffer returned by Hugging Face');
        }

        const s3Key = `providers/huggingface/${jobId}.mp4`;
        const uploaded = await this.s3StorageService.uploadBuffer(s3Key, buffer, 'video/mp4');

        return {
          providerJobId: jobId,
          status: 'succeeded',
          videoUrl: uploaded.publicUrl,
          estimatedDurationSeconds: 0,
        };
      } catch (error: unknown) {
        if (axios.isAxiosError(error)) {
          const err = error as AxiosError<ArrayBuffer | { error?: string; estimated_time?: number }>;
          const status = err.response?.status;
          const parsedBody = this.parseErrorBody(err.response?.data);
          const msg = parsedBody.error || err.message;

          if (status === 401 || status === 403) throw new ProviderAuthError(this.providerId, msg);
          if (status === 402) throw new ProviderQuotaExhaustedError(this.providerId, msg);
          if (status === 429) throw new ProviderRateLimitError(this.providerId, msg);

          if (status === 503 && attempt < MAX_MODEL_LOAD_RETRIES) {
            const estimatedSec = parsedBody.estimated_time ?? 10;
            const waitMs =
              process.env['NODE_ENV'] === 'test'
                ? 0
                : Math.min(Math.max(estimatedSec * 1000, 2000), 30000);
            this.logger.warn(
              `Hugging Face model "${model}" loading (attempt ${attempt + 1}/${MAX_MODEL_LOAD_RETRIES}); retrying in ${waitMs}ms`,
            );
            if (waitMs > 0) {
              await new Promise((resolve) => setTimeout(resolve, waitMs));
            }
            continue;
          }

          throw new ProviderServerError(this.providerId, msg);
        }

        if (error instanceof ProviderServerError) throw error;
        throw new ProviderServerError(
          this.providerId,
          error instanceof Error ? error.message : 'Generation failed',
        );
      }
    }

    throw new ProviderServerError(
      this.providerId,
      `Model "${model}" stayed unavailable after ${MAX_MODEL_LOAD_RETRIES} retries`,
    );
  }

  public async getGenerationStatus(
    _credentials: DecryptedCredentials,
    providerJobId: string,
  ): Promise<ProviderGenerationStatus> {
    return {
      providerJobId,
      status: 'failed',
      errorCode: 'ASYNC_POLL_UNSUPPORTED',
      errorMessage:
        'Hugging Face Inference API is synchronous and does not support asynchronous job polling',
    };
  }

  private parseErrorBody(
    data: ArrayBuffer | { error?: string; estimated_time?: number } | undefined,
  ): { error?: string; estimated_time?: number } {
    if (!data) return {};
    if (Buffer.isBuffer(data)) {
      try {
        return JSON.parse(data.toString('utf-8')) as {
          error?: string;
          estimated_time?: number;
        };
      } catch {
        return {};
      }
    }
    if (data instanceof ArrayBuffer) {
      try {
        return JSON.parse(Buffer.from(new Uint8Array(data)).toString('utf-8')) as {
          error?: string;
          estimated_time?: number;
        };
      } catch {
        return {};
      }
    }
    return data;
  }
}
