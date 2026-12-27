import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';

export class GenerateTtsDto {
  @ApiProperty({ enum: ['openai', 'elevenlabs', 'google'] })
  @IsEnum(['openai', 'elevenlabs', 'google'])
  provider!: 'openai' | 'elevenlabs' | 'google';

  @ApiProperty({
    description: 'User-supplied BYOK API key for the selected TTS provider (never persisted)',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  apiKey!: string;

  @ApiPropertyOptional({
    description: 'Voice name or ID (defaults per provider: alloy / 21m00Tcm4TlvDq8ikWAM / en-US-Standard-C)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(150)
  voice?: string;

  @ApiPropertyOptional({
    description: 'Optional narration script override. Defaults to concatenated scene narration.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(10000)
  text?: string;
}
