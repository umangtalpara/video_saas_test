import { Injectable, Logger } from '@nestjs/common';
import { spawn } from 'child_process';
import * as fs from 'fs/promises';
import { FFmpegCommandBuilder } from './ffmpeg-command-builder';

@Injectable()
export class FFmpegRendererService {
  private readonly logger = new Logger(FFmpegRendererService.name);
  private ffmpegAvailable: boolean | null = null;
  private ffmpegPath: string = 'ffmpeg';

  private canRunBinary(binPath: string): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      const proc = spawn(binPath, ['-version']);
      proc.on('error', () => resolve(false));
      proc.on('close', (code) => resolve(code === 0));
    });
  }

  private getBundledFFmpegPath(): string | null {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const mod: unknown = require('ffmpeg-static');
      if (typeof mod === 'string' && mod.length > 0) return mod;
      if (typeof mod === 'object' && mod !== null && 'default' in mod) {
        const def = (mod as { default?: unknown }).default;
        if (typeof def === 'string' && def.length > 0) return def;
      }
      return null;
    } catch {
      return null;
    }
  }

  public async isFFmpegAvailable(): Promise<boolean> {
    if (this.ffmpegAvailable !== null) return this.ffmpegAvailable;

    if (await this.canRunBinary('ffmpeg')) {
      this.ffmpegPath = 'ffmpeg';
      this.ffmpegAvailable = true;
      return true;
    }

    const bundled = this.getBundledFFmpegPath();
    if (bundled && (await this.canRunBinary(bundled))) {
      this.ffmpegPath = bundled;
      this.ffmpegAvailable = true;
      this.logger.log(`Using bundled ffmpeg-static binary: ${bundled}`);
      return true;
    }

    this.ffmpegAvailable = false;
    return false;
  }

  private assertFFmpegOrTestMode(): void {
    if (process.env['NODE_ENV'] !== 'test') {
      throw new Error(
        'FFmpeg binary is not installed or unavailable on PATH. Install FFmpeg to render videos.',
      );
    }
  }

  public async runFFmpeg(args: string[]): Promise<boolean> {
    const available = await this.isFFmpegAvailable();
    if (!available) {
      this.assertFFmpegOrTestMode();
      this.logger.debug('FFmpeg not installed; simulated execution for test mode');
      return false;
    }

    return new Promise<boolean>((resolve, reject) => {
      const proc = spawn(this.ffmpegPath, args);
      let stderr = '';

      proc.stderr.on('data', (chunk) => {
        stderr += chunk.toString();
      });

      proc.on('error', (err) => {
        this.logger.error(`FFmpeg process failed: ${err.message}`);
        reject(err);
      });

      proc.on('close', (code) => {
        if (code === 0) {
          resolve(true);
        } else {
          this.logger.error(`FFmpeg exited with code ${code}: ${stderr.slice(-300)}`);
          reject(new Error(`FFmpeg exited with error code ${code}`));
        }
      });
    });
  }

  public async concatenateClips(
    clipPaths: string[],
    concatListPath: string,
    outputPath: string,
  ): Promise<string> {
    const isAvail = await this.isFFmpegAvailable();
    if (!isAvail) {
      this.assertFFmpegOrTestMode();
      const mockBuffer = Buffer.from(
        `MOCK_RENDERED_CONCATENATED_MP4_VIDEO_CONTAINER_${Date.now()}`,
      );
      await fs.writeFile(outputPath, mockBuffer);
      return outputPath;
    }

    const listContent = FFmpegCommandBuilder.buildConcatListFile(clipPaths);
    await fs.writeFile(concatListPath, listContent, 'utf-8');

    const args = FFmpegCommandBuilder.buildConcatArgs(concatListPath, outputPath);
    await this.runFFmpeg(args);
    return outputPath;
  }

  private getBundledFfprobePath(): string | null {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const mod: unknown = require('ffprobe-static');
      if (typeof mod === 'object' && mod !== null && 'path' in mod) {
        const p = (mod as { path?: unknown }).path;
        if (typeof p === 'string' && p.length > 0) return p;
      }
      return null;
    } catch {
      return null;
    }
  }

  public async hasAudioStream(filePath: string): Promise<boolean> {
    if (process.env['NODE_ENV'] === 'test') {
      return true;
    }
    const probeBin = (await this.canRunBinary('ffprobe'))
      ? 'ffprobe'
      : this.getBundledFfprobePath();
    if (!probeBin) {
      return true;
    }

    return new Promise<boolean>((resolve) => {
      const proc = spawn(probeBin, [
        '-v', 'error',
        '-select_streams', 'a',
        '-show_entries', 'stream=codec_type',
        '-of', 'csv=p=0',
        filePath,
      ]);
      let stdout = '';
      proc.stdout.on('data', (chunk) => {
        stdout += chunk.toString();
      });
      proc.on('error', () => resolve(true));
      proc.on('close', (code) => {
        if (code !== 0) {
          resolve(true);
          return;
        }
        resolve(stdout.trim().length > 0);
      });
    });
  }

  public async normalizeClip(
    inputPath: string,
    outputPath: string,
    aspectRatio: string = '16:9',
    resolution?: string,
  ): Promise<string> {
    const isAvail = await this.isFFmpegAvailable();
    if (!isAvail) {
      this.assertFFmpegOrTestMode();
      await fs.copyFile(inputPath, outputPath);
      return outputPath;
    }

    const hasAudio = await this.hasAudioStream(inputPath);
    const args = FFmpegCommandBuilder.buildNormalizeArgs(
      inputPath,
      outputPath,
      aspectRatio,
      hasAudio,
      resolution,
    );
    await this.runFFmpeg(args);
    return outputPath;
  }

  public async mixAudioTrack(
    videoPath: string,
    audioPath: string,
    outputPath: string,
    hasVideoAudio?: boolean,
  ): Promise<string> {
    const isAvail = await this.isFFmpegAvailable();
    if (!isAvail) {
      this.assertFFmpegOrTestMode();
      await fs.copyFile(videoPath, outputPath);
      return outputPath;
    }

    const resolvedHasAudio =
      hasVideoAudio !== undefined ? hasVideoAudio : await this.hasAudioStream(videoPath);
    const args = FFmpegCommandBuilder.buildAudioMixArgs(
      videoPath,
      audioPath,
      outputPath,
      resolvedHasAudio,
    );
    await this.runFFmpeg(args);
    return outputPath;
  }

  public async burnSubtitles(
    videoPath: string,
    srtPath: string,
    outputPath: string,
  ): Promise<string> {
    const isAvail = await this.isFFmpegAvailable();
    if (!isAvail) {
      this.assertFFmpegOrTestMode();
      try {
        await fs.copyFile(videoPath, outputPath);
      } catch {
        await fs.writeFile(outputPath, Buffer.from('MOCK_BURNED_SUBTITLES_MP4'));
      }
      return outputPath;
    }

    const args = FFmpegCommandBuilder.buildSubtitleBurnArgs(videoPath, srtPath, outputPath);
    await this.runFFmpeg(args);
    return outputPath;
  }

  public async extractThumbnail(
    videoPath: string,
    outputPath: string,
    seekSeconds: number = 1,
  ): Promise<string> {
    const isAvail = await this.isFFmpegAvailable();
    if (!isAvail) {
      this.assertFFmpegOrTestMode();
      const mockJpeg = Buffer.from(
        `\xFF\xD8\xFF\xE0\x00\x10JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00\xFF\xDB\x00C\x00MOCK_JPEG_POSTER_${Date.now()}\xFF\xD9`,
      );
      await fs.writeFile(outputPath, mockJpeg);
      return outputPath;
    }

    const args = FFmpegCommandBuilder.buildThumbnailArgs(videoPath, outputPath, seekSeconds);
    await this.runFFmpeg(args);
    return outputPath;
  }

  public async upscaleTo720p(
    inputPath: string,
    outputPath: string,
    aspectRatio: string = '9:16',
  ): Promise<string> {
    const isAvail = await this.isFFmpegAvailable();
    if (!isAvail) {
      this.assertFFmpegOrTestMode();
      await fs.copyFile(inputPath, outputPath);
      return outputPath;
    }

    const args = FFmpegCommandBuilder.buildUpscaleArgs(inputPath, outputPath, aspectRatio);
    await this.runFFmpeg(args);
    return outputPath;
  }
}
