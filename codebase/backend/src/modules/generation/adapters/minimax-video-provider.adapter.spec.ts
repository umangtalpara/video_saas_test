import { MiniMaxVideoProviderAdapter } from './minimax-video-provider.adapter';
import axios from 'axios';

jest.mock('axios');
const mockedAxios = axios as jest.Mocked<typeof axios>;

describe('MiniMaxVideoProviderAdapter', () => {
  let adapter: MiniMaxVideoProviderAdapter;

  beforeEach(() => {
    jest.clearAllMocks();
    mockedAxios.isAxiosError.mockImplementation((p: unknown) =>
      Boolean(p && typeof p === 'object' && 'isAxiosError' in p),
    );
    adapter = new MiniMaxVideoProviderAdapter();
  });

  it('should be defined with providerId minimax-hailuo', () => {
    expect(adapter).toBeDefined();
    expect(adapter.providerId).toBe('minimax-hailuo');
  });

  it('should reject invalid credentials when API returns status_code 1004', async () => {
    const mockGet = jest.fn().mockResolvedValue({
      status: 200,
      data: { base_resp: { status_code: 1004, status_msg: 'Invalid API key' } },
    });
    mockedAxios.create.mockReturnValue({ get: mockGet } as unknown as ReturnType<typeof axios.create>);
    const res = await adapter.validateCredentials({ apiKey: 'minimax-bad-key-123' });
    expect(res.isValid).toBe(false);
    expect(res.message).toContain('Invalid API key');
  });

  it('should generate video job', async () => {
    const mockPost = jest.fn().mockResolvedValue({
      data: { task_id: 'minimax-task-1', base_resp: { status_code: 0 } },
    });
    mockedAxios.create.mockReturnValue({ post: mockPost } as unknown as ReturnType<typeof axios.create>);

    const res = await adapter.generateVideo(
      { apiKey: 'minimax-valid-api-key' },
      {
        modelId: 'video-01',
        prompt: 'Cute puppy running in meadow',
        aspectRatio: '16:9',
        durationSeconds: 6,
      },
      'idemp-minimax',
    );

    expect(mockPost).toHaveBeenCalledWith(
      '/video_generation',
      expect.objectContaining({
        model: 'video-01',
        content: [{ type: 'text', text: 'Cute puppy running in meadow' }],
      }),
    );
    expect(res.providerJobId).toBe('minimax-task-1');
  });

  it('should poll v2 job status and return task.content.url', async () => {
    const mockGet = jest.fn().mockResolvedValue({
      data: {
        task: {
          status: 'succeeded',
          content: { url: 'https://cdn.hailuoai.com/video/task-1.mp4' },
        },
      },
    });
    mockedAxios.create.mockReturnValue({ get: mockGet } as unknown as ReturnType<typeof axios.create>);

    const status = await adapter.getGenerationStatus({ apiKey: 'minimax-valid-api-key' }, 'minimax-task-1');
    expect(mockGet).toHaveBeenCalledWith('/query/video_generation/minimax-task-1');
    expect(status.status).toBe('succeeded');
    expect(status.videoUrl).toBe('https://cdn.hailuoai.com/video/task-1.mp4');
  });
});
