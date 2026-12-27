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

  it('submits Gemini Omni request via Interactions API', async () => {
    const mockPost = jest.fn().mockResolvedValue({ data: { id: 'inter-123' } });
    mockedAxios.create.mockReturnValue({ post: mockPost } as unknown as ReturnType<typeof axios.create>);
    const res = await adapter.generateVideo(
      { apiKey: 'AIzaSyValidKey123456' },
      { modelId: 'gemini-omni-1.2-flash', prompt: 'Butterfly in garden', aspectRatio: '16:9', durationSeconds: 5 },
      'idem-omni',
    );
    expect(mockPost).toHaveBeenCalledWith('/interactions', {
      model: 'gemini-omni-1.2-flash',
      input: 'Butterfly in garden',
      generation_config: { video_config: { task: 'text_to_video' } },
      response_format: { type: 'video', aspect_ratio: '16:9', duration: '5s' },
    });
    expect(res.providerJobId).toBe('interactions/inter-123');
  });

  it('submits predictLongRunning request with instances and parameters for veo models', async () => {
    const mockPost = jest.fn().mockResolvedValue({ data: { name: 'operations/veo-op-1' } });
    mockedAxios.create.mockReturnValue({ post: mockPost } as unknown as ReturnType<typeof axios.create>);
    const res = await adapter.generateVideo(
      { apiKey: 'AIzaSyValidKey123456' },
      { modelId: 'veo-3.1-generate-preview', prompt: 'Butterfly in garden', aspectRatio: '16:9', durationSeconds: 5 },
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

  it('polls Gemini Omni interaction and uploads base64 video from steps[].content[]', async () => {
    const uploadBuffer = jest.fn().mockResolvedValue({ s3Key: 'k', publicUrl: 'u', fileSizeBytes: 4 });
    const generatePresignedGetUrl = jest.fn().mockResolvedValue('https://s3.example.com/signed.mp4');
    const omniAdapter = new GoogleVeoVideoProviderAdapter({
      uploadBuffer,
      generatePresignedGetUrl,
    } as never);
    const mockGet = jest.fn().mockResolvedValue({
      data: {
        status: 'completed',
        steps: [
          { type: 'user_input', content: [{ type: 'text', text: 'prompt' }] },
          { type: 'thought', signature: 'sig' },
          {
            type: 'model_output',
            content: [{ type: 'video', mime_type: 'video/mp4', data: Buffer.from('mp4!').toString('base64') }],
          },
        ],
      },
    });
    mockedAxios.create.mockReturnValue({ get: mockGet } as unknown as ReturnType<typeof axios.create>);
    const status = await omniAdapter.getGenerationStatus(
      { apiKey: 'AIzaSyValidKey123456' },
      'interactions/v1_abc',
    );
    expect(uploadBuffer).toHaveBeenCalledTimes(1);
    expect(status.status).toBe('succeeded');
    expect(status.videoUrl).toBe('https://s3.example.com/signed.mp4');
  });
});
