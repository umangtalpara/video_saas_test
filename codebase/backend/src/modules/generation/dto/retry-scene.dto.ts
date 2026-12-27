import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class RetrySceneDto {
  @ApiPropertyOptional({
    description: 'Updated visual prompt to use when regenerating the scene',
    example: 'Slow tracking drone shot over misty redwood trees at sunrise',
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(4000)
  visualPrompt?: string;

  @ApiPropertyOptional({
    description: 'Updated negative prompt to exclude unwanted artifacts',
    example: 'blurry, low quality, distorted, watermark',
  })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  negativePrompt?: string;

  @ApiPropertyOptional({
    description: 'Optional provider ID override for regenerating this scene',
    example: 'runway',
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  providerId?: string;

  @ApiPropertyOptional({
    description: 'Optional model ID override for regenerating this scene',
    example: 'gen4_turbo',
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(150)
  modelId?: string;
}
