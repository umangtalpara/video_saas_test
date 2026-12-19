import axios from 'axios';
import { CloudflareVideoProviderAdapter } from './cloudflare-video-provider.adapter';
import { S3StorageService } from '../../media/services/s3-storage.service';
import { ProviderAuthError } from './errors/provider-error';

jest.mock('axios');
const mockedAxios = axios as jest.Mocked<typeof axios>;

describe('CloudflareVideoProviderAdapter', () => {
  let adapter: CloudflareVideoProviderAdapter;
  const mockS3 = {
    uploadBuffer: jest.fn().mockResolvedValue({
      publicUrl: 'https://jaguai.s3.ap-south-1.amazonaws.com/providers/cloudflare/test.mp4',
    }),
  } as unknown as S3StorageService;

  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env['CLOUDFLARE_ACCOUNT_ID'];
    mockedAxios.isAxiosError.mockImplementation((p: unknown) =>
      Boolean(p && typeof p === 'object' && 'isAxiosError' in p),
    );
    adapter = new CloudflareVideoProviderAdapter(mockS3);
  });

  it('throws ProviderAuthError when Cloudflare Account ID is missing', async () => {
    await expect(
      adapter.generateVideo(
        { apiKey: 'cf-valid-token-12345', region: 'global' },
        { modelId: '@cf/bytedance/stable-video-diffusion', prompt: 'Ocean', aspectRatio: '16:9', durationSeconds: 5 },
        'idem-cf',
      ),
    ).rejects.toThrow(ProviderAuthError);
  });

  it('verifies token over Cloudflare API', async () => {
    mockedAxios.get.mockResolvedValueOnce({
      data: { success: true, result: { status: 'active' } },
    });
    const res = await adapter.validateCredentials({ apiKey: 'cf-valid-token-12345', region: 'acc-123' });
    expect(res.isValid).toBe(true);
    expect(mockedAxios.get).toHaveBeenCalledWith(
      'https://api.cloudflare.com/client/v4/accounts/acc-123/tokens/verify',
      expect.any(Object),
    );
  });

  it('uploads returned video buffer to S3 and returns succeeded without in-memory Map', async () => {
    mockedAxios.post.mockResolvedValueOnce({ data: Buffer.from('mp4-bytes') });
    const res = await adapter.generateVideo(
      { apiKey: 'cf-valid-token-12345', region: 'acc-123' },
      { modelId: '@cf/bytedance/stable-video-diffusion', prompt: 'Ocean', aspectRatio: '16:9', durationSeconds: 5 },
      'idem-cf',
    );
    expect(mockS3.uploadBuffer).toHaveBeenCalled();
    expect(res.status).toBe('succeeded');
    expect(res.videoUrl).toBe('https://jaguai.s3.ap-south-1.amazonaws.com/providers/cloudflare/test.mp4');
  });
});
