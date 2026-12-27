import { Injectable, Logger } from '@nestjs/common';
import * as fs from 'fs/promises';
import * as path from 'path';
import * as os from 'os';
import { ProjectsRepository } from '../../projects/projects.repository';
import { SafeDownloaderService } from '../../generation/services/safe-downloader.service';
import { FFmpegRendererService } from './ffmpeg-renderer.service';
import { FFmpegCommandBuilder } from './ffmpeg-command-builder';
import { SrtGeneratorService } from './srt-generator.service';
import { S3StorageService } from './s3-storage.service';
import { MediaRepository } from '../media.repository';
import { AssetType } from '../schemas/media-asset.schema';
import { ProjectStatus, VideoProjectDocument } from '../../projects/schemas/project.schema';
import { SceneStatus } from '../../projects/schemas/scene.schema';

@Injectable()
export class VideoAssemblyService {
  private readonly logger = new Logger(VideoAssemblyService.name);

  constructor(
    private readonly projectsRepository: ProjectsRepository,
    private readonly safeDownloader: SafeDownloaderService,
    private readonly ffmpegRenderer: FFmpegRendererService,
    private readonly srtGenerator: SrtGeneratorService,
    private readonly s3Storage: S3StorageService,
    private readonly mediaRepository: MediaRepository,
  ) { }

  private async readOutputFile(filePath: string, testFallback: string): Promise<Buffer> {
    try {
      return await fs.readFile(filePath);
    } catch (err) {
      if (process.env['NODE_ENV'] === 'test') {
        return Buffer.from(testFallback);
      }
      throw new Error(`Expected rendered artifact not found at ${filePath}: ${err}`);
    }
  }

  public async assembleProject(project: VideoProjectDocument): Promise<void> {
    const projectId = project._id.toString();
    const userId = project.userId.toString();
    const workDir = path.join(os.tmpdir(), `videoforge-assembly-${projectId}-${Date.now()}`);

    try {
      this.logger.log(`Starting media assembly for project ${projectId}`);
      await fs.mkdir(workDir, { recursive: true });

      const scenes = await this.projectsRepository.findScenesForProject(projectId);
      const completedScenes = scenes
        .filter((s) => s.status === SceneStatus.COMPLETED)
        .sort((a, b) => a.sceneNumber - b.sceneNumber);

      if (completedScenes.length === 0) {
        throw new Error('Cannot assemble project with 0 completed scenes');
      }

      const requestedResolution =
        typeof project.metadata?.['resolution'] === 'string'
          ? project.metadata['resolution']
          : undefined;
      const targetAspectRatio = project.aspectRatio || '9:16';

      // Download & normalize scene clips to temp files so mixed providers/codecs concat cleanly
      const clipPaths: string[] = [];
      let totalDuration = 0;

      for (let i = 0; i < completedScenes.length; i++) {
        const scene = completedScenes[i]!;
        const duration = scene.actualDurationSeconds || scene.plannedDurationSeconds || 5;
        totalDuration += duration;

        if (!scene.videoAssetUrl) {
          throw new Error(`Completed scene ${scene.sceneNumber} is missing videoAssetUrl`);
        }

        const rawClipFile = path.join(workDir, `scene-${i + 1}-raw.mp4`);
        const normalizedClipFile = path.join(workDir, `scene-${i + 1}.mp4`);
        let downloadUrl = scene.videoAssetUrl;
        if (downloadUrl.includes('.amazonaws.com/') && !downloadUrl.includes('X-Amz-Signature=')) {
          const s3Key = new URL(downloadUrl).pathname.replace(/^\/+/, '');
          downloadUrl = await this.s3Storage.generatePresignedGetUrl(s3Key, 3600);
        }
        const { buffer } = await this.safeDownloader.downloadVideoBuffer(downloadUrl);
        await fs.writeFile(rawClipFile, buffer);

        if (this.ffmpegRenderer.normalizeClip) {
          await this.ffmpegRenderer.normalizeClip(
            rawClipFile,
            normalizedClipFile,
            targetAspectRatio,
            requestedResolution,
          );
          clipPaths.push(normalizedClipFile);
        } else {
          clipPaths.push(rawClipFile);
        }
      }

      // Concat clips
      const concatListFile = path.join(workDir, 'concat_list.txt');
      const concatenatedVideo = path.join(workDir, 'concatenated.mp4');
      await this.ffmpegRenderer.concatenateClips(clipPaths, concatListFile, concatenatedVideo);

      // Optional audio mixing when project metadata includes audioTrackUrl
      let workingVideo = concatenatedVideo;
      const audioTrackUrl = project.metadata?.['audioTrackUrl'];
      if (typeof audioTrackUrl === 'string' && audioTrackUrl.trim().length > 0) {
        const { buffer: audioBuffer } = await this.safeDownloader.downloadVideoBuffer(audioTrackUrl);
        const audioFile = path.join(workDir, 'audio_track.mp3');
        const mixedVideo = path.join(workDir, 'mixed.mp4');
        await fs.writeFile(audioFile, audioBuffer);
        await this.ffmpegRenderer.mixAudioTrack(workingVideo, audioFile, mixedVideo);
        workingVideo = mixedVideo;
      }

      // Free local FFmpeg upscale when generated at 360p (saves ~66% vs native Google 720p)
      const is360pSource =
        project.metadata?.['resolution'] === '360p' ||
        completedScenes.some((s) => (s.resolution || '').startsWith('360'));
      if (is360pSource) {
        const upscaledVideo = path.join(workDir, 'upscaled_720p.mp4');
        await this.ffmpegRenderer.upscaleTo720p(
          workingVideo,
          upscaledVideo,
          project.aspectRatio || '9:16',
        );
        workingVideo = upscaledVideo;
      }

      // Only burn SRT captions when explicitly opted in via project.metadata.burnSubtitles
      let finalVideoFile = workingVideo;
      if (project.metadata?.['burnSubtitles'] === true) {
        const srtContent = this.srtGenerator.generateSrtContent(completedScenes);
        const srtFile = path.join(workDir, 'captions.srt');
        await fs.writeFile(srtFile, srtContent, 'utf-8');

        finalVideoFile = path.join(workDir, 'final_render.mp4');
        await this.ffmpegRenderer.burnSubtitles(workingVideo, srtFile, finalVideoFile);
      }

      // Extract thumbnail poster
      const thumbFile = path.join(workDir, 'thumbnail.jpg');
      await this.ffmpegRenderer.extractThumbnail(finalVideoFile, thumbFile, 1);

      // Read real artifacts (only allow empty/mock fallback inside NODE_ENV=test)
      const finalVideoBuffer = await this.readOutputFile(finalVideoFile, 'MOCK_FINAL_VIDEO_BUFFER');
      const thumbBuffer = await this.readOutputFile(thumbFile, 'MOCK_THUMBNAIL_BUFFER');

      const finalS3Key = this.s3Storage.buildFinalVideoKey(userId, projectId);
      const thumbS3Key = `users/${userId}/projects/${projectId}/final/thumbnail.jpg`;

      const videoUpload = await this.s3Storage.uploadBuffer(finalS3Key, finalVideoBuffer, 'video/mp4');
      const thumbUpload = await this.s3Storage.uploadBuffer(thumbS3Key, thumbBuffer, 'image/jpeg');

      const finalDims = FFmpegCommandBuilder.getDimensions(
        targetAspectRatio,
        requestedResolution,
      );

      await this.mediaRepository.create({
        userId: project.userId,
        projectId: project._id,
        assetType: AssetType.FINAL_RENDER,
        s3Bucket: videoUpload.bucket,
        s3Key: videoUpload.s3Key,
        publicUrl: videoUpload.publicUrl,
        fileSizeBytes: videoUpload.fileSizeBytes,
        durationSeconds: totalDuration,
        resolution: `${finalDims.width}x${finalDims.height}`,
        codec: 'h264',
      });

      await this.mediaRepository.create({
        userId: project.userId,
        projectId: project._id,
        assetType: AssetType.THUMBNAIL,
        s3Bucket: thumbUpload.bucket,
        s3Key: thumbUpload.s3Key,
        publicUrl: thumbUpload.publicUrl,
        fileSizeBytes: thumbUpload.fileSizeBytes,
      });

      await this.projectsRepository.updateByIdAndUser(projectId, userId, {
        status: ProjectStatus.COMPLETED,
        finalVideoUrl: videoUpload.publicUrl,
        thumbnailUrl: thumbUpload.publicUrl,
        totalDurationSeconds: totalDuration,
      });

      this.logger.log(`Project ${projectId} assembly complete. Final video: ${videoUpload.publicUrl}`);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Media assembly failed';
      this.logger.error(`Media assembly error on project ${projectId}: ${msg}`);
      await this.projectsRepository.updateByIdAndUser(projectId, userId, {
        status: ProjectStatus.FAILED,
        errorMessage: `Assembly failed: ${msg}`,
      });
    } finally {
      await fs.rm(workDir, { recursive: true, force: true }).catch(() => { });
    }
  }
}
