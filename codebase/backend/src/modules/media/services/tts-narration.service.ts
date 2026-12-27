import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import axios from 'axios';
import { VideoProjectDocument } from '../../projects/schemas/project.schema';
import { VideoSceneDocument } from '../../projects/schemas/scene.schema';
import { S3StorageService } from './s3-storage.service';
import { MediaRepository } from '../media.repository';
import { AssetType } from '../schemas/media-asset.schema';
import { ProjectsRepository } from '../../projects/projects.repository';

export type TtsProvider = 'openai' | 'elevenlabs' | 'google';

export interface TtsGenerationResult {
  audioTrackUrl: string;
  s3Key: string;
  fileSizeBytes: number;
  provider: TtsProvider;
  voice: string;
}

@Injectable()
export class TtsNarrationService {
  private readonly logger = new Logger(TtsNarrationService.name);

  constructor(
    private readonly s3Storage: S3StorageService,
    private readonly mediaRepository: MediaRepository,
    private readonly projectsRepository: ProjectsRepository,
  ) {}

  public buildNarrationText(scenes: VideoSceneDocument[], overrideText?: string): string {
    if (overrideText && overrideText.trim().length > 0) {
      return overrideText.trim();
    }
    const sorted = [...scenes].sort((a, b) => a.sceneNumber - b.sceneNumber);
    const combined = sorted
      .map((s) => (s.narration || '').trim())
      .filter(Boolean)
      .join(' ');
    if (!combined) {
      throw new BadRequestException(
        'Project has no narration text. Generate or edit the script first, or pass custom text.',
      );
    }
    return combined;
  }

  private async synthesizeAudioBuffer(
    provider: TtsProvider,
    apiKey: string,
    text: string,
    voice?: string,
  ): Promise<{ buffer: Buffer; resolvedVoice: string }> {
    if (!apiKey || !apiKey.trim()) {
      throw new BadRequestException('A valid BYOK TTS API key is required.');
    }

    if (provider === 'openai') {
      const resolvedVoice = voice?.trim() || 'alloy';
      const response = await axios.post<ArrayBuffer>(
        'https://api.openai.com/v1/audio/speech',
        { model: 'tts-1', input: text, voice: resolvedVoice, response_format: 'mp3' },
        {
          headers: { Authorization: `Bearer ${apiKey.trim()}`, 'Content-Type': 'application/json' },
          responseType: 'arraybuffer',
          timeout: 60000,
        },
      );
      return { buffer: Buffer.from(response.data), resolvedVoice };
    }

    if (provider === 'elevenlabs') {
      const resolvedVoice = voice?.trim() || '21m00Tcm4TlvDq8ikWAM';
      const response = await axios.post<ArrayBuffer>(
        `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(resolvedVoice)}`,
        { text, model_id: 'eleven_multilingual_v2' },
        {
          headers: {
            'xi-api-key': apiKey.trim(),
            'Content-Type': 'application/json',
            Accept: 'audio/mpeg',
          },
          responseType: 'arraybuffer',
          timeout: 60000,
        },
      );
      return { buffer: Buffer.from(response.data), resolvedVoice };
    }

    // Google Cloud Text-to-Speech REST API
    const resolvedVoice = voice?.trim() || 'en-US-Standard-C';
    const languageCode = resolvedVoice.split('-').slice(0, 2).join('-') || 'en-US';
    const response = await axios.post<{ audioContent?: string }>(
      `https://texttospeech.googleapis.com/v1/text:synthesize?key=${encodeURIComponent(apiKey.trim())}`,
      {
        input: { text },
        voice: { languageCode, name: resolvedVoice },
        audioConfig: { audioEncoding: 'MP3' },
      },
      { headers: { 'Content-Type': 'application/json' }, timeout: 60000 },
    );

    const base64Audio = response.data?.audioContent;
    if (!base64Audio) {
      throw new BadRequestException('Google TTS returned empty audio content.');
    }
    return { buffer: Buffer.from(base64Audio, 'base64'), resolvedVoice };
  }

  public async generateAndAttachNarration(
    project: VideoProjectDocument,
    userId: string,
    provider: TtsProvider,
    apiKey: string,
    voice?: string,
    overrideText?: string,
  ): Promise<TtsGenerationResult> {
    const projectId = project._id.toString();
    const scenes = await this.projectsRepository.findScenesForProject(projectId);
    const narrationText = this.buildNarrationText(scenes, overrideText);

    let buffer: Buffer;
    let resolvedVoice: string;
    try {
      const result = await this.synthesizeAudioBuffer(provider, apiKey, narrationText, voice);
      buffer = result.buffer;
      resolvedVoice = result.resolvedVoice;
    } catch (err: unknown) {
      if (err instanceof BadRequestException) throw err;
      const msg = err instanceof Error ? err.message : 'TTS synthesis failed';
      this.logger.error(`BYOK TTS (${provider}) failed for project ${projectId}: ${msg}`);
      throw new BadRequestException(`TTS synthesis failed with ${provider}: ${msg}`);
    }

    const s3Key = `users/${userId}/projects/${projectId}/audio/tts-narration.mp3`;
    const upload = await this.s3Storage.uploadBuffer(s3Key, buffer, 'audio/mpeg');

    await this.mediaRepository.create({
      userId: project.userId,
      projectId: project._id,
      assetType: AssetType.AUDIO_TRACK,
      s3Bucket: upload.bucket,
      s3Key: upload.s3Key,
      publicUrl: upload.publicUrl,
      fileSizeBytes: upload.fileSizeBytes,
      mimeType: 'audio/mpeg',
      metadata: { source: 'tts', provider, voice: resolvedVoice },
    });

    await this.projectsRepository.updateByIdAndUser(projectId, userId, {
      metadata: {
        ...(project.metadata || {}),
        audioTrackUrl: upload.publicUrl,
        ttsEnabled: true,
        ttsProvider: provider,
        ttsVoice: resolvedVoice,
      },
    });

    return {
      audioTrackUrl: upload.publicUrl,
      s3Key: upload.s3Key,
      fileSizeBytes: upload.fileSizeBytes,
      provider,
      voice: resolvedVoice,
    };
  }
}
