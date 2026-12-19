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

const DEFAULT_HOST = 'hunyuan.tencentcloudapi.com';
const SERVICE = 'hunyuan';
const DEFAULT_REGION = 'ap-guangzhou';

@Injectable()
export class TencentHunyuanVideoProviderAdapter implements VideoProviderAdapter {
  public readonly providerId = 'tencent-hunyuan';

  private parseKeys(apiKey: string): { secretId: string; secretKey: string } {
    if (apiKey.includes(':')) {
      const [id, key] = apiKey.split(':');
      if (id?.trim() && key?.trim()) {
        return { secretId: id.trim(), secretKey: key.trim() };
      }
    }
    throw new ProviderAuthError(
      this.providerId,
      'Tencent Hunyuan credentials must use the format "SecretId:SecretKey"',
    );
  }

  private resolveHostAndRegion(credentials: DecryptedCredentials): { host: string; region: string } {
    let host = DEFAULT_HOST;
    if (credentials.baseUrl) {
      try {
        host = new URL(credentials.baseUrl).host;
      } catch {
        host = DEFAULT_HOST;
      }
    }
    const region =
      credentials.region && credentials.region !== 'global' ? credentials.region : DEFAULT_REGION;
    return { host, region };
  }

  private buildSignedHeaders(
    secretId: string,
    secretKey: string,
    host: string,
    region: string,
    action: string,
    payload: string,
  ): Record<string, string> {
    const timestamp = Math.floor(Date.now() / 1000);
    const date = new Date(timestamp * 1000).toISOString().substring(0, 10);
    const canonicalRequest = `POST\n/\n\ncontent-type:application/json; charset=utf-8\nhost:${host}\nx-tc-action:${action.toLowerCase()}\n\ncontent-type;host;x-tc-action\n${crypto.createHash('sha256').update(payload).digest('hex')}`;
    const stringToSign = `TC3-HMAC-SHA256\n${timestamp}\n${date}/${SERVICE}/tc3_request\n${crypto.createHash('sha256').update(canonicalRequest).digest('hex')}`;

    const kDate = crypto.createHmac('sha256', `TC3${secretKey}`).update(date).digest();
    const kService = crypto.createHmac('sha256', kDate).update(SERVICE).digest();
    const kSigning = crypto.createHmac('sha256', kService).update('tc3_request').digest();
    const signature = crypto.createHmac('sha256', kSigning).update(stringToSign).digest('hex');

    const auth = `TC3-HMAC-SHA256 Credential=${secretId}/${date}/${SERVICE}/tc3_request, SignedHeaders=content-type;host;x-tc-action, Signature=${signature}`;

    return {
      'Content-Type': 'application/json; charset=utf-8',
      Host: host,
      'X-TC-Action': action,
      'X-TC-Timestamp': String(timestamp),
      'X-TC-Version': '2023-09-01',
      'X-TC-Region': region,
      Authorization: auth,
    };
  }

  public async validateCredentials(
    credentials: DecryptedCredentials,
  ): Promise<CredentialTestResult> {
    const start = Date.now();
    try {
      const { secretId, secretKey } = this.parseKeys(credentials.apiKey);
      const { host, region } = this.resolveHostAndRegion(credentials);
      const payload = JSON.stringify({ JobId: 'probe_invalid_job_id' });
      const headers = this.buildSignedHeaders(
        secretId,
        secretKey,
        host,
        region,
        'DescribeHunyuanVideoJob',
        payload,
      );

      const response = await axios.post<{
        Response?: { Error?: { Code?: string; Message?: string } };
      }>(`https://${host}`, payload, { headers, timeout: 15000 });

      const err = response.data?.Response?.Error;
      if (err?.Code && /AuthFailure|UnauthorizedOperation|InvalidCredential/i.test(err.Code)) {
        return {
          isValid: false,
          message: err.Message || `Tencent auth failed (${err.Code})`,
          latencyMs: Date.now() - start,
        };
      }

      return {
        isValid: true,
        message: 'Tencent Hunyuan TC3 signature credentials verified',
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
    const { secretId, secretKey } = this.parseKeys(credentials.apiKey);
    const { host, region } = this.resolveHostAndRegion(credentials);
    const payload = JSON.stringify({
      Prompt: request.prompt,
      Model: request.modelId || 'hunyuan-video-v1',
    });
    const headers = this.buildSignedHeaders(
      secretId,
      secretKey,
      host,
      region,
      'SubmitHunyuanVideoJob',
      payload,
    );

    try {
      const response = await axios.post<{
        Response?: { JobId?: string; Error?: { Code?: string; Message: string } };
      }>(`https://${host}`, payload, { headers, timeout: 30000 });

      const err = response.data?.Response?.Error;
      if (err) {
        if (err.Code && /AuthFailure|Unauthorized/i.test(err.Code)) {
          throw new ProviderAuthError(this.providerId, err.Message);
        }
        if (err.Code && /RequestLimitExceeded/i.test(err.Code)) {
          throw new ProviderRateLimitError(this.providerId, err.Message);
        }
        if (err.Code && /InsufficientBalance|ResourceInsufficient/i.test(err.Code)) {
          throw new ProviderQuotaExhaustedError(this.providerId, err.Message);
        }
        throw new ProviderServerError(this.providerId, err.Message);
      }

      const jobId = response.data?.Response?.JobId;
      if (!jobId) {
        throw new ProviderServerError(this.providerId, 'Missing JobId in Tencent Hunyuan response');
      }

      return {
        providerJobId: jobId,
        status: 'queued',
        estimatedDurationSeconds: 60,
      };
    } catch (error: unknown) {
      if (
        error instanceof ProviderAuthError ||
        error instanceof ProviderRateLimitError ||
        error instanceof ProviderQuotaExhaustedError ||
        error instanceof ProviderServerError
      ) {
        throw error;
      }
      if (axios.isAxiosError(error)) {
        const err = error as AxiosError<{ message?: string }>;
        if (err.response?.status === 401 || err.response?.status === 403) {
          throw new ProviderAuthError(this.providerId, 'Tencent auth rejected');
        }
        if (err.response?.status === 402) {
          throw new ProviderQuotaExhaustedError(this.providerId, 'Tencent credits exhausted');
        }
        throw new ProviderServerError(this.providerId, err.message);
      }
      throw new ProviderServerError(this.providerId, 'Tencent video request failed');
    }
  }

  public async getGenerationStatus(
    credentials: DecryptedCredentials,
    providerJobId: string,
  ): Promise<ProviderGenerationStatus> {
    const { secretId, secretKey } = this.parseKeys(credentials.apiKey);
    const { host, region } = this.resolveHostAndRegion(credentials);
    const payload = JSON.stringify({ JobId: providerJobId });
    const headers = this.buildSignedHeaders(
      secretId,
      secretKey,
      host,
      region,
      'DescribeHunyuanVideoJob',
      payload,
    );

    try {
      const response = await axios.post<{
        Response?: {
          Status?: string;
          ResultVideoUrl?: string;
          Error?: { Message: string };
        };
      }>(`https://${host}`, payload, { headers, timeout: 30000 });

      const res = response.data?.Response;
      const status = (res?.Status || '').toLowerCase();

      if (status === 'success' || status === 'completed' || status === 'done') {
        return {
          providerJobId,
          status: 'succeeded',
          videoUrl: res?.ResultVideoUrl || null,
          completedAt: new Date(),
        };
      }
      if (status === 'failed') {
        return {
          providerJobId,
          status: 'failed',
          errorMessage: res?.Error?.Message || 'Tencent video job failed',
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
