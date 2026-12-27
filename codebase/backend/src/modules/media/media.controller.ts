import {
  BadRequestException,
  Body,
  Controller,
  Get,
  NotFoundException,
  Optional,
  Param,
  Post,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiConsumes,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { ProjectsRepository } from '../projects/projects.repository';
import { S3StorageService } from './services/s3-storage.service';
import { MediaRepository } from './media.repository';
import { AssetType, MediaAssetDocument } from './schemas/media-asset.schema';
import { TtsNarrationService, TtsGenerationResult } from './services/tts-narration.service';
import { GenerateTtsDto } from './dto/generate-tts.dto';

interface UploadedBinaryFile {
  buffer: Buffer;
  mimetype: string;
  originalname: string;
  size: number;
}

const MAX_REFERENCE_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB
const MAX_AUDIO_TRACK_BYTES = 25 * 1024 * 1024; // 25 MB
const ALLOWED_IMAGE_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const ALLOWED_AUDIO_MIME_TYPES = new Set([
  'audio/mpeg',
  'audio/mp3',
  'audio/wav',
  'audio/x-wav',
  'audio/mp4',
  'audio/m4a',
  'audio/ogg',
]);

@ApiTags('Media')
@Controller('projects')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth('JWT-auth')
export class MediaController {
  constructor(
    private readonly projectsRepository: ProjectsRepository,
    private readonly s3Storage: S3StorageService,
    private readonly mediaRepository: MediaRepository,
    @Optional() private readonly ttsNarrationService?: TtsNarrationService,
  ) {}

  @Get(':id/download-url')
  @ApiOperation({ summary: 'Generate presigned expiring download URL for rendered video' })
  @ApiResponse({ status: 200, description: 'Presigned download URL' })
  public async getDownloadUrl(
    @Param('id') projectId: string,
    @CurrentUser('sub') userId: string,
  ): Promise<{ downloadUrl: string; expiresInSeconds: number; fileName: string }> {
    const project = await this.projectsRepository.findByIdAndUser(projectId, userId);
    if (!project) throw new NotFoundException('Project not found');

    const s3Key = this.s3Storage.buildFinalVideoKey(userId, projectId);
    const sanitizedTitle = project.title
      .replace(/[^a-zA-Z0-9_-]/g, '_')
      .toLowerCase();
    const fileName = `${sanitizedTitle || 'videoforge_render'}.mp4`;

    const expiresInSeconds = 3600; // 1 hour
    const downloadUrl = await this.s3Storage.generatePresignedGetUrl(
      s3Key,
      expiresInSeconds,
      fileName,
    );

    return {
      downloadUrl,
      expiresInSeconds,
      fileName,
    };
  }

  @Get(':id/preview-url')
  @ApiOperation({ summary: 'Generate presigned expiring preview URL for project video and thumbnail' })
  @ApiResponse({ status: 200, description: 'Presigned preview URLs' })
  public async getPreviewUrl(
    @Param('id') projectId: string,
    @CurrentUser('sub') userId: string,
  ): Promise<{
    previewUrl: string | null;
    thumbnailUrl: string | null;
    expiresInSeconds: number;
  }> {
    const project = await this.projectsRepository.findByIdAndUser(projectId, userId);
    if (!project) throw new NotFoundException('Project not found');

    const expiresInSeconds = 7200; // 2 hours
    const videoKey = this.s3Storage.buildFinalVideoKey(userId, projectId);
    const thumbKey = `users/${userId}/projects/${projectId}/final/thumbnail.jpg`;

    const previewUrl = project.finalVideoUrl
      ? await this.s3Storage.generatePresignedGetUrl(videoKey, expiresInSeconds)
      : null;

    const thumbnailUrl = project.thumbnailUrl
      ? await this.s3Storage.generatePresignedGetUrl(thumbKey, expiresInSeconds)
      : null;

    return {
      previewUrl,
      thumbnailUrl,
      expiresInSeconds,
    };
  }

  @Get(':id/scenes/:sceneId/preview-url')
  @ApiOperation({ summary: 'Generate presigned expiring preview URL for a scene video clip' })
  @ApiResponse({ status: 200, description: 'Presigned scene clip preview URL' })
  public async getScenePreviewUrl(
    @Param('id') projectId: string,
    @Param('sceneId') sceneId: string,
    @CurrentUser('sub') userId: string,
  ): Promise<{ previewUrl: string; expiresInSeconds: number }> {
    const project = await this.projectsRepository.findByIdAndUser(projectId, userId);
    if (!project) throw new NotFoundException('Project not found');

    const expiresInSeconds = 7200;
    const sceneKey = this.s3Storage.buildSceneKey(userId, projectId, sceneId);
    const previewUrl = await this.s3Storage.generatePresignedGetUrl(
      sceneKey,
      expiresInSeconds,
    );

    return { previewUrl, expiresInSeconds };
  }

  @Get(':id/assets')
  @ApiOperation({ summary: 'List all stored media assets for project' })
  @ApiResponse({ status: 200, description: 'List of media assets' })
  public async getProjectAssets(
    @Param('id') projectId: string,
    @CurrentUser('sub') userId: string,
  ): Promise<MediaAssetDocument[]> {
    const project = await this.projectsRepository.findByIdAndUser(projectId, userId);
    if (!project) throw new NotFoundException('Project not found');

    return this.mediaRepository.findByProject(projectId, userId);
  }

  @Post(':id/reference-image')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_REFERENCE_IMAGE_BYTES } }))
  @ApiOperation({ summary: 'Upload a reference image for Image-to-Video (I2V) generation' })
  @ApiResponse({ status: 201, description: 'Reference image uploaded and attached to project' })
  public async uploadReferenceImage(
    @Param('id') projectId: string,
    @CurrentUser('sub') userId: string,
    @UploadedFile() file?: UploadedBinaryFile,
  ): Promise<{ referenceImageUrl: string; s3Key: string; fileSizeBytes: number; generationMode: string }> {
    const project = await this.projectsRepository.findByIdAndUser(projectId, userId);
    if (!project) throw new NotFoundException('Project not found');

    if (!file || !file.buffer || file.size === 0) {
      throw new BadRequestException('Please attach a valid image file under the "file" field');
    }
    if (!ALLOWED_IMAGE_MIME_TYPES.has(file.mimetype)) {
      throw new BadRequestException(
        `Unsupported image format "${file.mimetype}". Allowed: JPEG, PNG, WEBP`,
      );
    }

    const ext = file.mimetype === 'image/png' ? 'png' : file.mimetype === 'image/webp' ? 'webp' : 'jpg';
    const s3Key = `users/${userId}/projects/${projectId}/reference/image.${ext}`;
    const upload = await this.s3Storage.uploadBuffer(s3Key, file.buffer, file.mimetype);

    await this.mediaRepository.create({
      userId: project.userId,
      projectId: project._id,
      assetType: AssetType.THUMBNAIL,
      s3Bucket: upload.bucket,
      s3Key: upload.s3Key,
      publicUrl: upload.publicUrl,
      fileSizeBytes: upload.fileSizeBytes,
      mimeType: file.mimetype,
      metadata: { purpose: 'reference_image', originalName: file.originalname },
    });

    await this.projectsRepository.updateByIdAndUser(projectId, userId, {
      metadata: {
        ...(project.metadata || {}),
        referenceImageUrl: upload.publicUrl,
        generationMode: 'image_to_video',
      },
    });

    return {
      referenceImageUrl: upload.publicUrl,
      s3Key: upload.s3Key,
      fileSizeBytes: upload.fileSizeBytes,
      generationMode: 'image_to_video',
    };
  }

  @Post(':id/audio-track')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_AUDIO_TRACK_BYTES } }))
  @ApiOperation({ summary: 'Upload background music or narration audio track for final video render' })
  @ApiResponse({ status: 201, description: 'Audio track uploaded and attached to project' })
  public async uploadAudioTrack(
    @Param('id') projectId: string,
    @CurrentUser('sub') userId: string,
    @UploadedFile() file?: UploadedBinaryFile,
  ): Promise<{ audioTrackUrl: string; s3Key: string; fileSizeBytes: number }> {
    const project = await this.projectsRepository.findByIdAndUser(projectId, userId);
    if (!project) throw new NotFoundException('Project not found');

    if (!file || !file.buffer || file.size === 0) {
      throw new BadRequestException('Please attach a valid audio file under the "file" field');
    }
    if (!ALLOWED_AUDIO_MIME_TYPES.has(file.mimetype)) {
      throw new BadRequestException(
        `Unsupported audio format "${file.mimetype}". Allowed: MP3, WAV, M4A, OGG`,
      );
    }

    const ext = file.mimetype.includes('wav')
      ? 'wav'
      : file.mimetype.includes('mp4') || file.mimetype.includes('m4a')
        ? 'm4a'
        : file.mimetype.includes('ogg')
          ? 'ogg'
          : 'mp3';
    const s3Key = `users/${userId}/projects/${projectId}/audio/track.${ext}`;
    const upload = await this.s3Storage.uploadBuffer(s3Key, file.buffer, file.mimetype);

    await this.mediaRepository.create({
      userId: project.userId,
      projectId: project._id,
      assetType: AssetType.AUDIO_TRACK,
      s3Bucket: upload.bucket,
      s3Key: upload.s3Key,
      publicUrl: upload.publicUrl,
      fileSizeBytes: upload.fileSizeBytes,
      mimeType: file.mimetype,
      metadata: { purpose: 'background_or_narration_audio', originalName: file.originalname },
    });

    await this.projectsRepository.updateByIdAndUser(projectId, userId, {
      metadata: {
        ...(project.metadata || {}),
        audioTrackUrl: upload.publicUrl,
      },
    });

    return {
      audioTrackUrl: upload.publicUrl,
      s3Key: upload.s3Key,
      fileSizeBytes: upload.fileSizeBytes,
    };
  }

  @Post(':id/tts-narration')
  @ApiOperation({ summary: 'Generate narration audio using a user-supplied BYOK TTS API key' })
  @ApiResponse({ status: 201, description: 'Narration audio generated and attached to project' })
  public async generateTtsNarration(
    @Param('id') projectId: string,
    @CurrentUser('sub') userId: string,
    @Body() dto: GenerateTtsDto,
  ): Promise<TtsGenerationResult> {
    if (!this.ttsNarrationService) {
      throw new BadRequestException('TTS narration service is not configured');
    }
    const project = await this.projectsRepository.findByIdAndUser(projectId, userId);
    if (!project) throw new NotFoundException('Project not found');

    return this.ttsNarrationService.generateAndAttachNarration(
      project,
      userId,
      dto.provider,
      dto.apiKey,
      dto.voice,
      dto.text,
    );
  }
}

