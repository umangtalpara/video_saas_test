import { HuggingFaceVideoProviderAdapter } from './huggingface-video-provider.adapter';
import { S3StorageService } from '../../media/services/s3-storage.service';
import axios from 'axios';

jest.mock('axios');
const mockedAxios = axios as jest.Mocked<typeof axios>;

describe('HuggingFaceVideoProviderAdapter', () => {
  let adapter: HuggingFaceVideoProviderAdapter;
  const mockS3Service = {
    uploadBuffer: jest.fn().mockResolvedValue({
      publicUrl: 'https://jaguai.s3.ap-south-1.amazonaws.com/hf-video.mp4',
    }),
  } as unknown as S3StorageService;

  beforeEach(() => {
    jest.clearAllMocks();
    mockedAxios.isAxiosError.mockImplementation((p: unknown) =>
      Boolean(p && typeof p === 'object' && 'isAxiosError' in p),
    );
    adapter = new HuggingFaceVideoProviderAdapter(mockS3Service);
  });

  it('should be defined with providerId huggingface', () => {
    expect(adapter).toBeDefined();
    expect(adapter.providerId).toBe('huggingface');
  });

  it('should validate token via huggingface.co/api/whoami-v2', async () => {
    mockedAxios.get.mockResolvedValueOnce({ status: 200, data: { name: 'test-user' } });
    const res = await adapter.validateCredentials({ apiKey: 'hf_validtoken12345678' });
    expect(res.isValid).toBe(true);
    expect(res.message).toContain('test-user');
    expect(mockedAxios.get).toHaveBeenCalledWith(
      'https://huggingface.co/api/whoami-v2',
      expect.objectContaining({ headers: { Authorization: 'Bearer hf_validtoken12345678' } }),
    );
  });

  it('should reject invalid prefix without network call', async () => {
    const res = await adapter.validateCredentials({ apiKey: 'invalid-token' });
    expect(res.isValid).toBe(false);
    expect(mockedAxios.get).not.toHaveBeenCalled();
  });

  it('should retry on 503 model loading and return succeeded with S3 videoUrl', async () => {
    const fakeBuffer = Buffer.from('fake mp4 video bytes');
    const mockPost = jest
      .fn()
      .mockRejectedValueOnce({
        isAxiosError: true,
        response: { status: 503, data: { error: 'Model loading', estimated_time: 1 } },
        message: 'Service Unavailable',
      })
      .mockResolvedValueOnce({ data: fakeBuffer });
    mockedAxios.create.mockReturnValue({ post: mockPost } as unknown as ReturnType<typeof axios.create>);

    const res = await adapter.generateVideo(
      { apiKey: 'hf_token123' },
      {
        modelId: 'damo-vilab/text-to-video-ms-1.7b',
        prompt: 'A red sports car racing down highway',
        aspectRatio: '16:9',
        durationSeconds: 4,
      },
      'idemp-hf-1',
    );

    expect(mockPost).toHaveBeenCalledTimes(2);
    expect(mockS3Service.uploadBuffer).toHaveBeenCalled();
    expect(res.status).toBe('succeeded');
    expect(res.videoUrl).toBe('https://jaguai.s3.ap-south-1.amazonaws.com/hf-video.mp4');
  });

  it('should return failed status if getGenerationStatus is called on sync adapter', async () => {
    const status = await adapter.getGenerationStatus({ apiKey: 'hf_token123' }, 'hf-123');
    expect(status.status).toBe('failed');
    expect(status.errorCode).toBe('ASYNC_POLL_UNSUPPORTED');
  });
});
