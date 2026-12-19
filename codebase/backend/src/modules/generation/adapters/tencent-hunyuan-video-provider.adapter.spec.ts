import axios from 'axios';
import { TencentHunyuanVideoProviderAdapter } from './tencent-hunyuan-video-provider.adapter';

jest.mock('axios');
const mockedAxios = axios as jest.Mocked<typeof axios>;

describe('TencentHunyuanVideoProviderAdapter', () => {
  let adapter: TencentHunyuanVideoProviderAdapter;

  beforeEach(() => {
    jest.clearAllMocks();
    adapter = new TencentHunyuanVideoProviderAdapter();
  });

  it('rejects credentials without SecretId:SecretKey format', async () => {
    const res = await adapter.validateCredentials({ apiKey: 'plain-key-without-colon' });
    expect(res.isValid).toBe(false);
    expect(res.message).toContain('SecretId:SecretKey');
  });

  it('validates TC3-signed credentials over network', async () => {
    mockedAxios.post.mockResolvedValueOnce({
      data: { Response: { Error: { Code: 'ResourceNotFound', Message: 'Job not found' } } },
    });
    const res = await adapter.validateCredentials({ apiKey: 'AKIDtest123:SecretKey456' });
    expect(res.isValid).toBe(true);
  });

  it('rejects credentials on AuthFailure code', async () => {
    mockedAxios.post.mockResolvedValueOnce({
      data: { Response: { Error: { Code: 'AuthFailure.SignatureFailure', Message: 'Bad signature' } } },
    });
    const res = await adapter.validateCredentials({ apiKey: 'AKIDtest123:WrongSecret' });
    expect(res.isValid).toBe(false);
    expect(res.message).toContain('Bad signature');
  });

  it('submits SubmitHunyuanVideoJob and returns JobId', async () => {
    mockedAxios.post.mockResolvedValueOnce({
      data: { Response: { JobId: 'hy-job-42' } },
    });
    const res = await adapter.generateVideo(
      { apiKey: 'AKIDtest123:SecretKey456' },
      { modelId: 'hunyuan-video-v1', prompt: 'Mountain fog', aspectRatio: '16:9', durationSeconds: 5 },
      'idem-hy',
    );
    expect(res.providerJobId).toBe('hy-job-42');
  });
});
