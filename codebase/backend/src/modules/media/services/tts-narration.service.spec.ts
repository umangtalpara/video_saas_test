import { BadRequestException } from '@nestjs/common';
import axios from 'axios';
import { Types } from 'mongoose';
import { TtsNarrationService } from './tts-narration.service';
import { S3StorageService } from './s3-storage.service';
import { MediaRepository } from '../media.repository';
import { ProjectsRepository } from '../../projects/projects.repository';
import { VideoProjectDocument } from '../../projects/schemas/project.schema';
import { VideoSceneDocument } from '../../projects/schemas/scene.schema';

jest.mock('axios');
const mockedAxios = axios as jest.Mocked<typeof axios>;

describe('TtsNarrationService', () => {
  let service: TtsNarrationService;
  let mockS3: Partial<S3StorageService>;
  let mockMediaRepo: Partial<MediaRepository>;
  let mockProjectsRepo: Partial<ProjectsRepository>;

  const userId = new Types.ObjectId().toString();
  const projectId = new Types.ObjectId().toString();
  const mockProject = {
    _id: new Types.ObjectId(projectId),
    userId: new Types.ObjectId(userId),
    metadata: { resolution: '720p' },
  } as unknown as VideoProjectDocument;

  const mockScenes = [
    { sceneNumber: 2, narration: 'Then dawn breaks over the peaks.' },
    { sceneNumber: 1, narration: 'Mist settles across the valley.' },
  ] as unknown as VideoSceneDocument[];

  beforeEach(() => {
    jest.clearAllMocks();
    mockS3 = {
      uploadBuffer: jest.fn().mockResolvedValue({
        bucket: 'videoforge-assets',
        s3Key: `users/${userId}/projects/${projectId}/audio/tts-narration.mp3`,
        publicUrl: 'https://cdn.videoforge.ai/tts.mp3',
        fileSizeBytes: 128,
      }),
    };
    mockMediaRepo = { create: jest.fn().mockResolvedValue({}) };
    mockProjectsRepo = {
      findScenesForProject: jest.fn().mockResolvedValue(mockScenes),
      updateByIdAndUser: jest.fn().mockResolvedValue(mockProject),
    };

    service = new TtsNarrationService(
      mockS3 as S3StorageService,
      mockMediaRepo as MediaRepository,
      mockProjectsRepo as ProjectsRepository,
    );
  });

  it('concatenates scene narration in sceneNumber order', () => {
    const text = service.buildNarrationText(mockScenes);
    expect(text).toBe('Mist settles across the valley. Then dawn breaks over the peaks.');
  });

  it('throws BadRequestException when no narration text exists', () => {
    expect(() =>
      service.buildNarrationText([{ sceneNumber: 1, narration: '   ' }] as VideoSceneDocument[]),
    ).toThrow(BadRequestException);
  });

  it('synthesizes with OpenAI TTS using user BYOK key and attaches audioTrackUrl', async () => {
    mockedAxios.post.mockResolvedValueOnce({ data: Buffer.from('MP3_AUDIO_BYTES') });

    const res = await service.generateAndAttachNarration(
      mockProject,
      userId,
      'openai',
      'sk-user-key',
      'nova',
    );

    expect(mockedAxios.post).toHaveBeenCalledWith(
      'https://api.openai.com/v1/audio/speech',
      expect.objectContaining({
        model: 'tts-1',
        voice: 'nova',
        input: 'Mist settles across the valley. Then dawn breaks over the peaks.',
      }),
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: 'Bearer sk-user-key' }),
      }),
    );
    expect(mockProjectsRepo.updateByIdAndUser).toHaveBeenCalledWith(
      projectId,
      userId,
      expect.objectContaining({
        metadata: expect.objectContaining({
          resolution: '720p',
          audioTrackUrl: 'https://cdn.videoforge.ai/tts.mp3',
          ttsEnabled: true,
          ttsProvider: 'openai',
          ttsVoice: 'nova',
        }),
      }),
    );
    expect(res.audioTrackUrl).toBe('https://cdn.videoforge.ai/tts.mp3');
  });

  it('synthesizes with ElevenLabs using xi-api-key header', async () => {
    mockedAxios.post.mockResolvedValueOnce({ data: Buffer.from('MP3_AUDIO_BYTES') });

    const res = await service.generateAndAttachNarration(
      mockProject,
      userId,
      'elevenlabs',
      'el-user-key',
      'custom-voice-id',
      'Hello world',
    );

    expect(mockedAxios.post).toHaveBeenCalledWith(
      'https://api.elevenlabs.io/v1/text-to-speech/custom-voice-id',
      expect.objectContaining({ text: 'Hello world' }),
      expect.objectContaining({
        headers: expect.objectContaining({ 'xi-api-key': 'el-user-key' }),
      }),
    );
    expect(res.provider).toBe('elevenlabs');
    expect(res.voice).toBe('custom-voice-id');
  });

  it('synthesizes with Google Cloud TTS and decodes base64 audio', async () => {
    const encoded = Buffer.from('GOOGLE_MP3_BYTES').toString('base64');
    mockedAxios.post.mockResolvedValueOnce({ data: { audioContent: encoded } });

    const res = await service.generateAndAttachNarration(
      mockProject,
      userId,
      'google',
      'g-key',
      'en-US-Wavenet-D',
      'Hi there',
    );

    expect(mockS3.uploadBuffer).toHaveBeenCalledWith(
      `users/${userId}/projects/${projectId}/audio/tts-narration.mp3`,
      Buffer.from('GOOGLE_MP3_BYTES'),
      'audio/mpeg',
    );
    expect(res.provider).toBe('google');
  });

  it('rejects empty BYOK apiKey without calling external API', async () => {
    await expect(
      service.generateAndAttachNarration(mockProject, userId, 'openai', '   '),
    ).rejects.toThrow(BadRequestException);
    expect(mockedAxios.post).not.toHaveBeenCalled();
  });
});
