import { NvidiaVideoProviderAdapter } from './nvidia-video-provider.adapter';
import { S3StorageService } from '../../media/services/s3-storage.service';
import axios from 'axios';

jest.mock('axios');
const mockedAxios = axios as jest.Mocked<typeof axios>;

describe('NvidiaVideoProviderAdapter', () => {
  let adapter: NvidiaVideoProviderAdapter;
  const mockS3Service = {
    uploadBuffer: jest.fn().mockResolvedValue({
      publicUrl: 'https://jaguai.s3.ap-south-1.amazonaws.com/providers/nvidia/test.mp4',
    }),
  } as unknown as S3StorageService;

  beforeEach(() => {
    jest.clearAllMocks();
    mockedAxios.isAxiosError.mockImplementation((p: unknown) =>
      Boolean(p && typeof p === 'object' && 'isAxiosError' in p),
    );
    adapter = new NvidiaVideoProviderAdapter(mockS3Service);
  });

  it('should be defined with providerId nvidia-cosmos', () => {
    expect(adapter).toBeDefined();
    expect(adapter.providerId).toBe('nvidia-cosmos');
  });

  it('should validate valid credentials against integrate.api.nvidia.com/v1/models', async () => {
    mockedAxios.get.mockResolvedValueOnce({ status: 200, data: { data: [] } });
    const res = await adapter.validateCredentials({ apiKey: 'nvapi-valid-token-12345' });
    expect(res.isValid).toBe(true);
    expect(mockedAxios.get).toHaveBeenCalledWith(
      'https://integrate.api.nvidia.com/v1/models',
      expect.objectContaining({
        headers: { Authorization: 'Bearer nvapi-valid-token-12345' },
      }),
    );
  });

  it('should reject invalid credentials when API returns 401', async () => {
    mockedAxios.get.mockRejectedValueOnce({
      isAxiosError: true,
      response: { status: 401, data: { detail: 'Invalid API key' } },
      message: 'Unauthorized',
    });
    const res = await adapter.validateCredentials({ apiKey: 'nvapi-bad-key-12345' });
    expect(res.isValid).toBe(false);
    expect(res.message).toContain('Invalid API key');
  });

  it('should reject short credentials without calling network', async () => {
    const res = await adapter.validateCredentials({ apiKey: 'short' });
    expect(res.isValid).toBe(false);
    expect(mockedAxios.get).not.toHaveBeenCalled();
  });

  it('should upload b64_video response directly to S3 and return succeeded', async () => {
    const b64 = Buffer.from('fake-mp4-video-data').toString('base64');
    const mockPost = jest.fn().mockResolvedValue({ data: { b64_video: b64 } });
    mockedAxios.create.mockReturnValue({ post: mockPost } as unknown as ReturnType<typeof axios.create>);

    const res = await adapter.generateVideo(
      { apiKey: 'nvapi-valid-token' },
      {
        modelId: 'cosmos-3-nano',
        prompt: 'Futuristic city race',
        aspectRatio: '16:9',
        durationSeconds: 5,
      },
      'idemp-1',
    );

    expect(mockPost).toHaveBeenCalledWith(
      '/cosmos/nvidia/cosmos3-nano',
      expect.objectContaining({ model_mode: 'text2video', prompt: 'Futuristic city race' }),
    );
    expect(mockS3Service.uploadBuffer).toHaveBeenCalled();
    expect(res.status).toBe('succeeded');
    expect(res.videoUrl).toBe('https://jaguai.s3.ap-south-1.amazonaws.com/providers/nvidia/test.mp4');
  });

  it('should poll async job status until completed', async () => {
    const mockGet = jest.fn().mockResolvedValue({
      data: { status: 'completed', video_url: 'https://cdn.nvidia.com/video.mp4' },
    });
    mockedAxios.create.mockReturnValue({ get: mockGet } as unknown as ReturnType<typeof axios.create>);

    const status = await adapter.getGenerationStatus({ apiKey: 'nvapi-valid-token' }, 'nv-test-job-1');
    expect(status.status).toBe('succeeded');
    expect(status.videoUrl).toBe('https://cdn.nvidia.com/video.mp4');
  });
});
