import { Injectable, Logger } from '@nestjs/common';
import {
  BedrockRuntimeClient,
  GetAsyncInvokeCommand,
  ListAsyncInvokesCommand,
  StartAsyncInvokeCommand,
} from '@aws-sdk/client-bedrock-runtime';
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
export class AwsBedrockVideoProviderAdapter implements VideoProviderAdapter {
  public readonly providerId = 'aws-bedrock';
  private readonly logger = new Logger(AwsBedrockVideoProviderAdapter.name);

  constructor(private readonly s3StorageService: S3StorageService) {}

  private resolveRegion(credentials: DecryptedCredentials): string {
    if (credentials.region && credentials.region !== 'global') {
      return credentials.region;
    }
    return process.env['AWS_REGION'] || process.env['S3_REGION'] || 'us-east-1';
  }

  private createClient(credentials: DecryptedCredentials): BedrockRuntimeClient {
    const region = this.resolveRegion(credentials);
    const parts = (credentials.apiKey || '').split(':');
    const accessKeyId = parts[0]?.trim();
    const secretAccessKey = parts[1]?.trim();
    const sessionToken = parts[2]?.trim();

    if (!accessKeyId || !secretAccessKey) {
      throw new ProviderAuthError(
        this.providerId,
        'AWS Bedrock credentials must use the format "accessKeyId:secretAccessKey" (optional ":sessionToken")',
      );
    }

    return new BedrockRuntimeClient({
      region,
      credentials: {
        accessKeyId,
        secretAccessKey,
        ...(sessionToken ? { sessionToken } : {}),
      },
      ...(credentials.baseUrl ? { endpoint: credentials.baseUrl } : {}),
    });
  }

  private mapError(err: unknown): never {
    const name =
      typeof err === 'object' && err !== null && 'name' in err
        ? String((err as { name: unknown }).name)
        : '';
    const message = err instanceof Error ? err.message : 'AWS Bedrock request failed';

    if (
      name === 'UnrecognizedClientException' ||
      name === 'InvalidSignatureException' ||
      name === 'AccessDeniedException' ||
      name === 'ExpiredTokenException'
    ) {
      throw new ProviderAuthError(this.providerId, message);
    }
    if (name === 'ServiceQuotaExceededException') {
      throw new ProviderQuotaExhaustedError(this.providerId, message);
    }
    if (name === 'ThrottlingException') {
      throw new ProviderRateLimitError(this.providerId, message);
    }
    throw new ProviderServerError(this.providerId, message);
  }

  public async validateCredentials(
    credentials: DecryptedCredentials,
  ): Promise<CredentialTestResult> {
    const start = Date.now();
    try {
      const client = this.createClient(credentials);
      await client.send(new ListAsyncInvokesCommand({ maxResults: 1 }));
      return {
        isValid: true,
        message: `AWS Bedrock credentials verified in ${this.resolveRegion(credentials)}`,
        latencyMs: Date.now() - start,
      };
    } catch (err: unknown) {
      return {
        isValid: false,
        message: err instanceof Error ? err.message : 'AWS Bedrock credential check failed',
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
    const bucket = this.s3StorageService.getBucketName();
    const prefix = `bedrock-output/${Date.now()}`;
    const dimension = request.aspectRatio === '9:16' ? '720x1280' : '1280x720';
    const modelId = request.modelId || 'amazon.nova-reel-v1:0';

    const modelInput = request.imageUrl
      ? {
          taskType: 'TEXT_VIDEO',
          textToVideoParams: { text: request.prompt },
          videoGenerationConfig: {
            durationSeconds: 6,
            fps: 24,
            dimension,
            ...(request.seed !== undefined ? { seed: request.seed } : {}),
          },
        }
      : {
          taskType: 'TEXT_VIDEO',
          textToVideoParams: { text: request.prompt },
          videoGenerationConfig: {
            durationSeconds: 6,
            fps: 24,
            dimension,
            ...(request.seed !== undefined ? { seed: request.seed } : {}),
          },
        };

    try {
      const response = await client.send(
        new StartAsyncInvokeCommand({
          modelId,
          modelInput,
          outputDataConfig: {
            s3OutputDataConfig: {
              s3Uri: `s3://${bucket}/${prefix}/`,
            },
          },
        }),
      );

      if (!response.invocationArn) {
        throw new ProviderServerError(
          this.providerId,
          'Bedrock StartAsyncInvoke did not return an invocationArn',
        );
      }

      this.logger.log(`Started AWS Bedrock Nova Reel invocation: ${response.invocationArn}`);
      return {
        providerJobId: response.invocationArn,
        status: 'queued',
        estimatedDurationSeconds: 90,
        rawResponse: { invocationArn: response.invocationArn },
      };
    } catch (err: unknown) {
      if (err instanceof ProviderServerError) throw err;
      this.mapError(err);
    }
  }

  public async getGenerationStatus(
    credentials: DecryptedCredentials,
    providerJobId: string,
  ): Promise<ProviderGenerationStatus> {
    const client = this.createClient(credentials);
    try {
      const response = await client.send(
        new GetAsyncInvokeCommand({ invocationArn: providerJobId }),
      );

      if (response.status === 'Completed') {
        const s3Uri = response.outputDataConfig?.s3OutputDataConfig?.s3Uri || '';
        const region = this.resolveRegion(credentials);
        const videoUrl = s3Uri.startsWith('s3://')
          ? this.s3UriToHttpsUrl(s3Uri, region)
          : null;

        return {
          providerJobId,
          status: 'succeeded',
          progressPercent: 100,
          videoUrl,
          completedAt: response.endTime || new Date(),
        };
      }

      if (response.status === 'Failed') {
        return {
          providerJobId,
          status: 'failed',
          errorMessage: response.failureMessage || 'AWS Bedrock Nova Reel job failed',
        };
      }

      return {
        providerJobId,
        status: 'processing',
        progressPercent: 50,
      };
    } catch (err: unknown) {
      this.mapError(err);
    }
  }

  private s3UriToHttpsUrl(s3Uri: string, region: string): string {
    const withoutScheme = s3Uri.slice('s3://'.length);
    const slashIdx = withoutScheme.indexOf('/');
    const bucket = slashIdx >= 0 ? withoutScheme.slice(0, slashIdx) : withoutScheme;
    const keyPrefix = slashIdx >= 0 ? withoutScheme.slice(slashIdx + 1).replace(/\/$/, '') : '';
    const key = keyPrefix.endsWith('.mp4') ? keyPrefix : `${keyPrefix}/output.mp4`;
    return `https://${bucket}.s3.${region}.amazonaws.com/${key}`;
  }
}
