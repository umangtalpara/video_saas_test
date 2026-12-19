import { AwsBedrockVideoProviderAdapter } from './aws-bedrock-video-provider.adapter';
import { S3StorageService } from '../../media/services/s3-storage.service';

const mockSend = jest.fn();
jest.mock('@aws-sdk/client-bedrock-runtime', () => ({
  BedrockRuntimeClient: jest.fn().mockImplementation(() => ({ send: mockSend })),
  StartAsyncInvokeCommand: jest.fn().mockImplementation((input) => ({ type: 'StartAsyncInvoke', input })),
  GetAsyncInvokeCommand: jest.fn().mockImplementation((input) => ({ type: 'GetAsyncInvoke', input })),
  ListAsyncInvokesCommand: jest.fn().mockImplementation((input) => ({ type: 'ListAsyncInvokes', input })),
}));

describe('AwsBedrockVideoProviderAdapter', () => {
  let adapter: AwsBedrockVideoProviderAdapter;
  const mockS3 = {
    getBucketName: jest.fn().mockReturnValue('jaguai'),
    getRegion: jest.fn().mockReturnValue('ap-south-1'),
  } as unknown as S3StorageService;

  beforeEach(() => {
    jest.clearAllMocks();
    adapter = new AwsBedrockVideoProviderAdapter(mockS3);
  });

  it('rejects credentials without accessKeyId:secretAccessKey format', async () => {
    const res = await adapter.validateCredentials({ apiKey: 'single-token-only' });
    expect(res.isValid).toBe(false);
    expect(res.message).toContain('accessKeyId:secretAccessKey');
  });

  it('validates credentials via ListAsyncInvokesCommand', async () => {
    mockSend.mockResolvedValueOnce({ asyncInvokeSummaries: [] });
    const res = await adapter.validateCredentials({ apiKey: 'AKIAIOSFODNN7EXAMPLE:secret123', region: 'us-east-1' });
    expect(res.isValid).toBe(true);
    expect(mockSend).toHaveBeenCalledTimes(1);
  });

  it('starts async Nova Reel job and returns invocationArn', async () => {
    mockSend.mockResolvedValueOnce({
      invocationArn: 'arn:aws:bedrock:us-east-1:123456789012:async-invoke/abc123',
    });
    const res = await adapter.generateVideo(
      { apiKey: 'AKIAIOSFODNN7EXAMPLE:secret123', region: 'us-east-1' },
      { modelId: 'amazon.nova-reel-v1:0', prompt: 'Sunrise', aspectRatio: '16:9', durationSeconds: 6 },
      'idem-1',
    );
    expect(res.providerJobId).toBe('arn:aws:bedrock:us-east-1:123456789012:async-invoke/abc123');
    expect(res.status).toBe('queued');
  });

  it('polls GetAsyncInvokeCommand and converts S3 URI to HTTPS URL on Completed', async () => {
    mockSend.mockResolvedValueOnce({
      status: 'Completed',
      outputDataConfig: {
        s3OutputDataConfig: { s3Uri: 's3://jaguai/bedrock-output/123/' },
      },
    });
    const status = await adapter.getGenerationStatus(
      { apiKey: 'AKIAIOSFODNN7EXAMPLE:secret123', region: 'us-east-1' },
      'arn:aws:bedrock:us-east-1:123456789012:async-invoke/abc123',
    );
    expect(status.status).toBe('succeeded');
    expect(status.videoUrl).toBe('https://jaguai.s3.us-east-1.amazonaws.com/bedrock-output/123/output.mp4');
  });
});
