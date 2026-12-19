import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Types } from 'mongoose';
import { ProviderConnectionsRepository } from './provider-connections.repository';
import { ProvidersService } from '../providers/providers.service';
import { EncryptionService } from '../../common/services/encryption.service';
import { ProviderAdapterRegistry } from '../generation/adapters/provider-adapter.registry';
import {
  ConnectionStatus,
  ProviderConnection,
  ProviderConnectionDocument,
} from './schemas/provider-connection.schema';
import { CreateProviderConnectionDto } from './dto/create-provider-connection.dto';
import { UpdateProviderConnectionDto } from './dto/update-provider-connection.dto';
import { ProviderConnectionResponseDto } from './dto/provider-connection-response.dto';
import { TestConnectionResponseDto } from './dto/test-connection-response.dto';

@Injectable()
export class ProviderConnectionsService {
  constructor(
    private readonly repository: ProviderConnectionsRepository,
    private readonly providersService: ProvidersService,
    private readonly encryptionService: EncryptionService,
    private readonly adapterRegistry: ProviderAdapterRegistry,
  ) {}

  public async findAllForUser(
    userId: string,
    onlyEnabled: boolean = false,
  ): Promise<ProviderConnectionResponseDto[]> {
    const list = await this.repository.findAllByUser(userId, onlyEnabled);
    return list.map((c: ProviderConnectionDocument) =>
      ProviderConnectionResponseDto.fromEntity(c),
    );
  }

  public async findOneForUser(
    id: string,
    userId: string,
  ): Promise<ProviderConnectionResponseDto> {
    const connection = await this.repository.findByIdAndUser(id, userId);
    if (!connection) {
      throw new NotFoundException('Provider connection not found');
    }
    return ProviderConnectionResponseDto.fromEntity(connection);
  }

  public async create(
    userId: string,
    dto: CreateProviderConnectionDto,
  ): Promise<ProviderConnectionResponseDto> {
    await this.providersService.findProviderById(dto.providerId);

    const encrypted = this.encryptionService.encrypt(dto.apiKey);
    const maskedKey = this.encryptionService.maskKey(dto.apiKey);

    const data: Partial<ProviderConnection> = {
      userId: new Types.ObjectId(userId),
      providerId: dto.providerId,
      displayName: dto.displayName,
      encryptedCredentials: encrypted,
      maskedKey,
      region: dto.region ?? 'global',
      customBaseUrl: dto.customBaseUrl ?? '',
      status: ConnectionStatus.UNTESTED,
      dailyJobLimit: dto.dailyJobLimit ?? 50,
      monthlyJobLimit: dto.monthlyJobLimit ?? 500,
      maxCostPerProject: dto.maxCostPerProject ?? 0,
      blockPaidOrUnknownProviders: dto.blockPaidOrUnknownProviders ?? false,
      isEnabled: true,
    };

    const created = await this.repository.create(data);
    return ProviderConnectionResponseDto.fromEntity(created);
  }

  public async update(
    id: string,
    userId: string,
    dto: UpdateProviderConnectionDto,
  ): Promise<ProviderConnectionResponseDto> {
    const updateData: Partial<ProviderConnection> = {};

    if (dto.displayName !== undefined) updateData.displayName = dto.displayName;
    if (dto.region !== undefined) updateData.region = dto.region;
    if (dto.customBaseUrl !== undefined) updateData.customBaseUrl = dto.customBaseUrl;
    if (dto.dailyJobLimit !== undefined) updateData.dailyJobLimit = dto.dailyJobLimit;
    if (dto.monthlyJobLimit !== undefined) updateData.monthlyJobLimit = dto.monthlyJobLimit;
    if (dto.maxCostPerProject !== undefined) updateData.maxCostPerProject = dto.maxCostPerProject;
    if (dto.blockPaidOrUnknownProviders !== undefined)
      updateData.blockPaidOrUnknownProviders = dto.blockPaidOrUnknownProviders;
    if (dto.isEnabled !== undefined) updateData.isEnabled = dto.isEnabled;

    if (dto.apiKey) {
      updateData.encryptedCredentials = this.encryptionService.encrypt(dto.apiKey);
      updateData.maskedKey = this.encryptionService.maskKey(dto.apiKey);
      updateData.status = ConnectionStatus.UNTESTED;
    }

    const updated = await this.repository.updateByIdAndUser(id, userId, updateData);
    if (!updated) {
      throw new NotFoundException('Provider connection not found');
    }
    return ProviderConnectionResponseDto.fromEntity(updated);
  }

  public async delete(id: string, userId: string): Promise<{ message: string }> {
    const deleted = await this.repository.deleteByIdAndUser(id, userId);
    if (!deleted) {
      throw new NotFoundException('Provider connection not found');
    }
    return { message: 'Provider connection deleted successfully' };
  }

  public async testConnection(
    id: string,
    userId: string,
  ): Promise<TestConnectionResponseDto> {
    const connection = await this.repository.findByIdAndUser(id, userId);
    if (!connection) {
      throw new NotFoundException('Provider connection not found');
    }

    let decryptedKey: string;
    try {
      decryptedKey = this.encryptionService.decrypt(connection.encryptedCredentials);
    } catch {
      await this.repository.updateByIdAndUser(id, userId, {
        status: ConnectionStatus.ERROR,
        lastTestedAt: new Date(),
        lastErrorCode: 'DECRYPTION_FAILED',
        lastErrorMessage: 'Failed to decrypt credential auth tag',
      });
      throw new BadRequestException('Credential integrity check failed');
    }

    const adapter = this.adapterRegistry.getAdapter(connection.providerId);
    const result = await adapter.validateCredentials({
      apiKey: decryptedKey,
      baseUrl: connection.customBaseUrl || undefined,
      region: connection.region || undefined,
    });

    const now = new Date();
    const newStatus = result.isValid ? ConnectionStatus.VALID : ConnectionStatus.INVALID;

    await this.repository.updateByIdAndUser(id, userId, {
      status: newStatus,
      lastTestedAt: now,
      ...(result.isValid ? { lastSuccessAt: now } : {}),
      lastErrorCode: result.isValid ? '' : 'KEY_REJECTED',
      lastErrorMessage: result.isValid ? '' : result.message,
    });

    return {
      connectionId: id,
      providerId: connection.providerId,
      status: newStatus,
      isValid: result.isValid,
      message: result.message,
      latencyMs: result.latencyMs,
      testedAt: now,
    };
  }

  public async getDecryptedCredentials(
    id: string,
    userId: string,
  ): Promise<{ apiKey: string; baseUrl?: string; region?: string }> {
    const connection = await this.repository.findByIdAndUser(id, userId);
    if (!connection) {
      throw new NotFoundException('Provider connection not found');
    }
    const apiKey = this.encryptionService.decrypt(connection.encryptedCredentials);
    return {
      apiKey,
      baseUrl: connection.customBaseUrl || undefined,
      region: connection.region || undefined,
    };
  }
}
