import { Module } from '@nestjs/common';
import { ProjectsModule } from '../projects/projects.module';
import { ProviderConnectionsModule } from '../provider-connections/provider-connections.module';
import { MediaModule } from '../media/media.module';
import { UsageModule } from '../usage/usage.module';
import { ProvidersModule } from '../providers/providers.module';
import { ProviderAdaptersModule } from './adapters/provider-adapters.module';
import { GenerationController } from './generation.controller';
import { SceneProcessorService } from './services/scene-processor.service';
import { GenerationQueueService } from './services/generation-queue.service';

@Module({
  imports: [
    ProjectsModule,
    ProviderConnectionsModule,
    MediaModule,
    UsageModule,
    ProvidersModule,
    ProviderAdaptersModule,
  ],
  controllers: [GenerationController],
  providers: [
    SceneProcessorService,
    GenerationQueueService,
  ],
  exports: [
    GenerationQueueService,
    ProviderAdaptersModule,
  ],
})
export class GenerationModule {}
