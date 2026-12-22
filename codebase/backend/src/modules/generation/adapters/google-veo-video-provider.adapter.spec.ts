import axios from 'axios';
import { GoogleVeoVideoProviderAdapter } from './google-veo-video-provider.adapter';

jest.mock('axios');
const mockedAxios = axios as jest.Mocked<typeof axios>;

describe('GoogleVeoVideoProviderAdapter', () => {
  let adapter: GoogleVeoVideoProviderAdapter;

  beforeEach(() => {
    jest.clearAllMocks();
    mockedAxios.isAxiosError.mockImplementation((p: unknown) =>
      Boolean(p && typeof p === 'object' && 'isAxiosError' in p),
    );
    adapter = new GoogleVeoVideoProviderAdapter();
  });

  it('validates credentials via GET /models?pageSize=1', async () => {
    const mockGet = jest.fn().mockResolvedValue({ status: 200, data: { models: [] } });
    mockedAxios.create.mockReturnValue({ get: mockGet } as unknown as ReturnType<typeof axios.create>);
    const res = await adapter.validateCredentials({ apiKey: 'AIzaSyValidKey123456' });
    expect(res.isValid).toBe(true);
    expect(mockGet).toHaveBeenCalledWith('/models?pageSize=1');
  });

  it('submits predictLongRunning request with instances and parameters', async () => {
    const mockPost = jest.fn().mockResolvedValue({ data: { name: 'operations/veo-op-1' } });
    mockedAxios.create.mockReturnValue({ post: mockPost } as unknown as ReturnType<typeof axios.create>);
    const res = await adapter.generateVideo(
      { apiKey: 'AIzaSyValidKey123456' },
      { modelId: 'veo-2.0-generate-001', prompt: 'Butterfly in garden', aspectRatio: '16:9', durationSeconds: 5 },
      'idem-veo',
    );
    expect(mockPost).toHaveBeenCalledWith(
      '/models/veo-3.1-generate-preview:predictLongRunning',
      expect.objectContaining({
        instances: [{ prompt: 'Butterfly in garden' }],
        parameters: expect.objectContaining({ sampleCount: 1, aspectRatio: '16:9' }),
      }),
    );
    expect(res.providerJobId).toBe('operations/veo-op-1');
  });

  it('polls operation and extracts generatedSamples video uri', async () => {
    const mockGet = jest.fn().mockResolvedValue({
      data: {
        done: true,
        response: {
          generateVideoResponse: {
            generatedSamples: [{ video: { uri: 'https://storage.googleapis.com/veo.mp4' } }],
          },
        },
      },
    });
    mockedAxios.create.mockReturnValue({ get: mockGet } as unknown as ReturnType<typeof axios.create>);
    const status = await adapter.getGenerationStatus({ apiKey: 'AIzaSyValidKey123456' }, 'operations/veo-op-1');
    expect(status.status).toBe('succeeded');
    expect(status.videoUrl).toBe('https://storage.googleapis.com/veo.mp4');
  });
});
