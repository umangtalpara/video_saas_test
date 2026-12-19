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
import { S3StorageService } from '../../media/services/s3-storage.service';

@Injectable()
export class CloudflareVideoProviderAdapter implements VideoProviderAdapter {
  public readonly providerId = 'cloudflare-workers-ai';

  constructor(private readonly s3StorageService: S3StorageService) {}

  private resolveAccountId(credentials: DecryptedCredentials): string | null {
    const headerId = credentials.customHeaders?.['x-account-id'];
    if (headerId?.trim()) return headerId.trim();
    if (credentials.region && credentials.region !== 'global') {
      return credentials.region.trim();
    }
    const envId = process.env['CLOUDFLARE_ACCOUNT_ID'];
    return envId?.trim() || null;
  }

  private requireAccountId(credentials: DecryptedCredentials): string {
    const accountId = this.resolveAccountId(credentials);
    if (!accountId) {
      throw new ProviderAuthError(
        this.providerId,
        'Cloudflare Account ID is required (set it in the connection region field or CLOUDFLARE_ACCOUNT_ID env var)',
      );
    }
    return accountId;
  }

  public async validateCredentials(
    credentials: DecryptedCredentials,
  ): Promise<CredentialTestResult> {
    const start = Date.now();
    try {
      if (!credentials.apiKey || credentials.apiKey.length < 10) {
        throw new ProviderAuthError(this.providerId, 'Cloudflare API token invalid or too short');
      }
      const accountId = this.resolveAccountId(credentials);
      const verifyUrl = accountId
        ? `https://api.cloudflare.com/client/v4/accounts/${accountId}/tokens/verify`
        : 'https://api.cloudflare.com/client/v4/user/tokens/verify';

      const response = await axios.get<{
        success?: boolean;
        result?: { status?: string };
        errors?: Array<{ message?: string }>;
      }>(verifyUrl, {
        headers: { Authorization: `Bearer ${credentials.apiKey}` },
        timeout: 15000,
      });

      const isActive =
        response.data?.success === true &&
        (!response.data.result?.status || response.data.result.status === 'active');

      if (!isActive) {
        const errMsg =
          response.data?.errors?.[0]?.message || 'Cloudflare API token is not active';
        return { isValid: false, message: errMsg, latencyMs: Date.now() - start };
      }

      const suffix = accountId
        ? ` for account ${accountId}`
        : ' (Note: set Cloudflare Account ID in region field before generating videos)';
      return {
        isValid: true,
        message: `Cloudflare Workers AI token verified${suffix}`,
        latencyMs: Date.now() - start,
      };
    } catch (err: unknown) {
      const msg = axios.isAxiosError(err)
        ? (err.response?.data as { errors?: Array<{ message?: string }> } | undefined)?.errors?.[0]
            ?.message || err.message
        : err instanceof Error
          ? err.message
          : 'Cloudflare token validation failed';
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
    const accountId = this.requireAccountId(credentials);
    const model = request.modelId || '@cf/bytedance/stable-video-diffusion';
    const baseUrl =
      credentials.baseUrl || `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run`;
    const url = `${baseUrl.replace(/\/$/, '')}/${model}`;
    const jobId = `cf-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;

    try {
      const response = await axios.post(
        url,
        {
          prompt: request.prompt,
          ...(request.negativePrompt ? { negative_prompt: request.negativePrompt } : {}),
        },
        {
          headers: {
            Authorization: `Bearer ${credentials.apiKey}`,
            'Content-Type': 'application/json',
          },
          responseType: 'arraybuffer',
          timeout: 60000,
        },
      );

      const buffer = Buffer.from(response.data as ArrayBuffer);
      if (buffer.length === 0) {
        throw new ProviderServerError(this.providerId, 'Empty buffer returned by Cloudflare Workers AI');
      }

      const s3Key = `providers/cloudflare/${jobId}.mp4`;
      const uploaded = await this.s3StorageService.uploadBuffer(s3Key, buffer, 'video/mp4');

      return {
        providerJobId: jobId,
        status: 'succeeded',
        videoUrl: uploaded.publicUrl,
        estimatedDurationSeconds: 0,
      };
    } catch (error: unknown) {
      if (axios.isAxiosError(error)) {
        const err = error as AxiosError<{ errors?: Array<{ message?: string }> }>;
        const status = err.response?.status;
        const msg = err.response?.data?.errors?.[0]?.message || err.message;
        if (status === 401 || status === 403) throw new ProviderAuthError(this.providerId, msg);
        if (status === 402) throw new ProviderQuotaExhaustedError(this.providerId, msg);
        if (status === 429) throw new ProviderRateLimitError(this.providerId, msg);
        throw new ProviderServerError(this.providerId, msg);
      }
      if (error instanceof ProviderServerError) throw error;
      throw new ProviderServerError(this.providerId, 'Cloudflare Workers AI request failed');
    }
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
        'Cloudflare Workers AI video endpoint is synchronous and does not support asynchronous job polling',
    };
  }
}
