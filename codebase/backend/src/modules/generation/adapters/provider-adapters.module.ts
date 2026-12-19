import { Module } from '@nestjs/common';
import { MediaModule } from '../../media/media.module';
import { WanVideoProviderAdapter } from './wan-video-provider.adapter';
import { RunwayVideoProviderAdapter } from './runway-video-provider.adapter';
import { MockVideoProviderAdapter } from './mock-video-provider.adapter';
import { NvidiaVideoProviderAdapter } from './nvidia-video-provider.adapter';
import { HuggingFaceVideoProviderAdapter } from './huggingface-video-provider.adapter';
import { LumaVideoProviderAdapter } from './luma-video-provider.adapter';
import { MiniMaxVideoProviderAdapter } from './minimax-video-provider.adapter';
import { KlingVideoProviderAdapter } from './kling-video-provider.adapter';
import { CloudflareVideoProviderAdapter } from './cloudflare-video-provider.adapter';
import { TencentHunyuanVideoProviderAdapter } from './tencent-hunyuan-video-provider.adapter';
import { GoogleVeoVideoProviderAdapter } from './google-veo-video-provider.adapter';
import { AwsBedrockVideoProviderAdapter } from './aws-bedrock-video-provider.adapter';
import { UniversalAggregatorVideoAdapter } from './universal-aggregator-video.adapter';
import { ProviderAdapterRegistry } from './provider-adapter.registry';

@Module({
  imports: [MediaModule],
  providers: [
    WanVideoProviderAdapter,
    RunwayVideoProviderAdapter,
    MockVideoProviderAdapter,
    NvidiaVideoProviderAdapter,
    HuggingFaceVideoProviderAdapter,
    LumaVideoProviderAdapter,
    MiniMaxVideoProviderAdapter,
    KlingVideoProviderAdapter,
    CloudflareVideoProviderAdapter,
    TencentHunyuanVideoProviderAdapter,
    GoogleVeoVideoProviderAdapter,
    AwsBedrockVideoProviderAdapter,
    UniversalAggregatorVideoAdapter,
    ProviderAdapterRegistry,
  ],
  exports: [ProviderAdapterRegistry],
})
export class ProviderAdaptersModule {}
