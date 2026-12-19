import axios from 'axios';
import { RunwayVideoProviderAdapter } from './runway-video-provider.adapter';

jest.mock('axios');
const mockedAxios = axios as jest.Mocked<typeof axios>;

describe('RunwayVideoProviderAdapter', () => {
  let adapter: RunwayVideoProviderAdapter;

  beforeEach(() => {
    jest.clearAllMocks();
    adapter = new RunwayVideoProviderAdapter();
  });

  it('validates credentials against GET /organization', async () => {
    const mockGet = jest.fn().mockResolvedValue({ status: 200, data: { creditBalance: 100 } });
    mockedAxios.create.mockReturnValue({ get: mockGet } as unknown as ReturnType<typeof axios.create>);
    const res = await adapter.validateCredentials({ apiKey: 'runway-secret-key' });
    expect(res.isValid).toBe(true);
    expect(mockGet).toHaveBeenCalledWith('/organization', expect.any(Object));
  });

  it('rejects credentials on 401', async () => {
    const mockGet = jest.fn().mockResolvedValue({ status: 401, data: {} });
    mockedAxios.create.mockReturnValue({ get: mockGet } as unknown as ReturnType<typeof axios.create>);
    const res = await adapter.validateCredentials({ apiKey: 'runway-bad-key' });
    expect(res.isValid).toBe(false);
  });

  it('submits text_to_video task on api.dev.runwayml.com/v1', async () => {
    const mockPost = jest.fn().mockResolvedValue({ data: { id: 'rw-task-1' } });
    mockedAxios.create.mockReturnValue({ post: mockPost } as unknown as ReturnType<typeof axios.create>);
    const res = await adapter.generateVideo(
      { apiKey: 'runway-secret-key' },
      { modelId: 'gen4_turbo', prompt: 'Desert storm', aspectRatio: '16:9', durationSeconds: 5 },
      'idem-rw-1',
    );
    expect(mockedAxios.create).toHaveBeenCalledWith(
      expect.objectContaining({ baseURL: 'https://api.dev.runwayml.com/v1' }),
    );
    expect(mockPost).toHaveBeenCalledWith(
      '/text_to_video',
      expect.objectContaining({ model: 'gen4_turbo', promptText: 'Desert storm' }),
      expect.any(Object),
    );
    expect(res.providerJobId).toBe('rw-task-1');
  });
});
