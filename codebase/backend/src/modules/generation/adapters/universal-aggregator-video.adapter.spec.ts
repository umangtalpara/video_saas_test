import { UniversalAggregatorVideoAdapter } from './universal-aggregator-video.adapter';
import axios from 'axios';

jest.mock('axios');
const mockedAxios = axios as jest.Mocked<typeof axios>;

describe('UniversalAggregatorVideoAdapter', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockedAxios.isAxiosError.mockImplementation((p: unknown) =>
      Boolean(p && typeof p === 'object' && 'isAxiosError' in p),
    );
  });

  it('should validate PiAPI credentials over network', async () => {
    const adapter = new UniversalAggregatorVideoAdapter().forProvider('piapi');
    const mockGet = jest.fn().mockResolvedValue({ status: 404, data: {} });
    mockedAxios.create.mockReturnValue({ get: mockGet } as unknown as ReturnType<typeof axios.create>);

    const res = await adapter.validateCredentials({ apiKey: 'piapi-valid-token' });
    expect(res.isValid).toBe(true);
    expect(mockGet).toHaveBeenCalledWith('/task/probe_invalid', expect.any(Object));
  });

  it('should submit and poll PiAPI using tailored schema without blind fallback', async () => {
    const adapter = new UniversalAggregatorVideoAdapter().forProvider('piapi');
    const mockPost = jest.fn().mockResolvedValue({ data: { data: { task_id: 'piapi-123' } } });
    const mockGet = jest.fn().mockResolvedValue({
      data: { data: { status: 'completed', output: { video_url: 'https://cdn.piapi.ai/out.mp4' } } },
    });

    mockedAxios.create.mockReturnValue({
      post: mockPost,
      get: mockGet,
    } as unknown as ReturnType<typeof axios.create>);

    const res = await adapter.generateVideo(
      { apiKey: 'piapi-key' },
      { modelId: 'kling', prompt: 'Sunset', aspectRatio: '16:9', durationSeconds: 5 },
      'idemp-agg',
    );
    expect(res.providerJobId).toBe('piapi-123');
    expect(mockPost).toHaveBeenCalledWith(
      '/task',
      expect.objectContaining({ model: 'kling', task_type: 'video_generation' }),
    );

    const status = await adapter.getGenerationStatus({ apiKey: 'piapi-key' }, 'piapi-123');
    expect(status.status).toBe('succeeded');
    expect(status.videoUrl).toBe('https://cdn.piapi.ai/out.mp4');
  });

  it('should submit and poll WaveSpeedAI using v3 predictions schema', async () => {
    const adapter = new UniversalAggregatorVideoAdapter().forProvider('wavespeed-ai');
    const mockPost = jest.fn().mockResolvedValue({ data: { data: { task_id: 'ws-1' } } });
    const mockGet = jest.fn().mockResolvedValue({
      data: { data: { status: 'completed', outputs: ['https://cdn.wavespeed.ai/out.mp4'] } },
    });
    mockedAxios.create.mockReturnValue({
      post: mockPost,
      get: mockGet,
    } as unknown as ReturnType<typeof axios.create>);

    const res = await adapter.generateVideo(
      { apiKey: 'ws-key' },
      { modelId: 'wavespeed-ai/wan-2.1/t2v-720p', prompt: 'Wave', aspectRatio: '16:9', durationSeconds: 5 },
      'idemp-ws',
    );
    expect(res.providerJobId).toBe('ws-1');
    expect(mockPost).toHaveBeenCalledWith('/wavespeed-ai/wan-2.1/t2v-720p', expect.any(Object));

    const status = await adapter.getGenerationStatus({ apiKey: 'ws-key' }, 'ws-1');
    expect(status.status).toBe('succeeded');
    expect(status.videoUrl).toBe('https://cdn.wavespeed.ai/out.mp4');
  });

  it('should submit and poll xAI Grok video using /videos/generations schema', async () => {
    const adapter = new UniversalAggregatorVideoAdapter().forProvider('xai-grok');
    const mockPost = jest.fn().mockResolvedValue({ data: { request_id: 'xai-req-1' } });
    const mockGet = jest.fn().mockResolvedValue({
      data: { status: 'done', video: { url: 'https://cdn.x.ai/v.mp4' } },
    });
    mockedAxios.create.mockReturnValue({
      post: mockPost,
      get: mockGet,
    } as unknown as ReturnType<typeof axios.create>);

    const res = await adapter.generateVideo(
      { apiKey: 'xai-key' },
      { modelId: 'grok-imagine-video-1.5', prompt: 'Orbit', aspectRatio: '16:9', durationSeconds: 5 },
      'idemp-xai',
    );
    expect(res.providerJobId).toBe('xai-req-1');
    expect(mockPost).toHaveBeenCalledWith('/videos/generations', expect.any(Object));

    const status = await adapter.getGenerationStatus({ apiKey: 'xai-key' }, 'xai-req-1');
    expect(status.status).toBe('succeeded');
    expect(status.videoUrl).toBe('https://cdn.x.ai/v.mp4');
  });
});
