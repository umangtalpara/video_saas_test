import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUrl,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { AspectRatio } from '../schemas/project.schema';

export class CreateProjectDto {
  @ApiPropertyOptional({ example: 'Future Cyberpunk City' })
  @IsString()
  @IsOptional()
  @MaxLength(120)
  title?: string;

  @ApiProperty({
    example: 'A cinematic drone flight over a rainy neon-lit Tokyo in 2099',
    description: 'Initial idea, concept or script prompt',
  })
  @IsString()
  @IsNotEmpty()
  @MinLength(5)
  @MaxLength(3000)
  prompt!: string;

  @ApiPropertyOptional({ example: 15, minimum: 3, maximum: 300, default: 30 })
  @IsInt()
  @Min(3)
  @Max(300)
  @IsOptional()
  targetDurationSeconds?: number;

  @ApiPropertyOptional({ enum: AspectRatio, default: AspectRatio.PORTRAIT })
  @IsEnum(AspectRatio)
  @IsOptional()
  aspectRatio?: AspectRatio;

  @ApiPropertyOptional({ example: 'en', default: 'en' })
  @IsString()
  @IsOptional()
  language?: string;

  @ApiPropertyOptional({ example: 'cinematic', default: 'cinematic' })
  @IsString()
  @IsOptional()
  style?: string;

  @ApiPropertyOptional({ example: 'runway', default: 'runway' })
  @IsString()
  @IsOptional()
  providerId?: string;

  @ApiPropertyOptional({ example: '664f1c7d23a10c0012e8b41a' })
  @IsString()
  @IsOptional()
  providerConnectionId?: string;

  @ApiPropertyOptional({ example: 'gen-3-alpha-turbo', default: 'gen-3-alpha-turbo' })
  @IsString()
  @IsOptional()
  modelId?: string;

  @ApiPropertyOptional({ example: '720p', enum: ['360p', '720p', '1080p', '4k'], default: '720p' })
  @IsString()
  @IsOptional()
  resolution?: string;

  @ApiPropertyOptional({ enum: ['text_to_video', 'image_to_video'], default: 'text_to_video' })
  @IsEnum(['text_to_video', 'image_to_video'])
  @IsOptional()
  generationMode?: 'text_to_video' | 'image_to_video';

  @ApiPropertyOptional({ example: 'https://bucket.s3.amazonaws.com/ref.png' })
  @IsUrl()
  @IsOptional()
  referenceImageUrl?: string;

  @ApiPropertyOptional({ example: 'https://bucket.s3.amazonaws.com/bg.mp3' })
  @IsUrl()
  @IsOptional()
  audioTrackUrl?: string;

  @ApiPropertyOptional({ default: false })
  @IsBoolean()
  @IsOptional()
  burnSubtitles?: boolean;

  @ApiPropertyOptional({ default: false })
  @IsBoolean()
  @IsOptional()
  ttsEnabled?: boolean;

  @ApiPropertyOptional({ enum: ['openai', 'elevenlabs', 'google'] })
  @IsEnum(['openai', 'elevenlabs', 'google'])
  @IsOptional()
  ttsProvider?: 'openai' | 'elevenlabs' | 'google';

  @ApiPropertyOptional({ example: 'alloy' })
  @IsString()
  @IsOptional()
  @MaxLength(100)
  ttsVoice?: string;
}

