import axios from 'axios';
import { KlingVideoProviderAdapter } from './kling-video-provider.adapter';

jest.mock('axios');
const mockedAxios = axios as jest.Mocked<typeof axios>;

describe('KlingVideoProviderAdapter', () => {
  let adapter: KlingVideoProviderAdapter;

  beforeEach(() => {
    jest.clearAllMocks();
    adapter = new KlingVideoProviderAdapter();
  });

  it('uses Singapore global endpoint and validates ak:sk JWT credentials', async () => {
    const mockGet = jest.fn().mockResolvedValue({ status: 404, data: {} });
    mockedAxios.create.mockReturnValue({ get: mockGet } as unknown as ReturnType<typeof axios.create>);

    const res = await adapter.validateCredentials({ apiKey: 'my-ak:my-secret-key' });
    expect(res.isValid).toBe(true);
    expect(mockedAxios.create).toHaveBeenCalledWith(
      expect.objectContaining({
        baseURL: 'https://api-singapore.klingai.com',
        headers: expect.objectContaining({
          Authorization: expect.stringMatching(/^Bearer eyJ/),
        }),
      }),
    );
  });

  it('submits Kling 3.0 task to /text-to-video/kling-3.0', async () => {
    const mockPost = jest.fn().mockResolvedValue({ data: { data: { task_id: 'kling-99' } } });
    mockedAxios.create.mockReturnValue({ post: mockPost } as unknown as ReturnType<typeof axios.create>);
    const res = await adapter.generateVideo(
      { apiKey: 'kling-bearer-key-123' },
      { modelId: 'kling-3.0', prompt: 'Train window', aspectRatio: '16:9', durationSeconds: 5 },
      'idem-kling',
    );
    expect(mockPost).toHaveBeenCalledWith(
      '/text-to-video/kling-3.0',
      expect.objectContaining({ prompt: 'Train window' }),
    );
    expect(res.providerJobId).toBe('kling-99');
  });
});
