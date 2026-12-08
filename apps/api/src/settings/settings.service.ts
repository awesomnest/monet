import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  GatewayTimeoutException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { testAiConnection } from '../ai/ai-provider.js';
import {
  aiBatchSize,
  aiConnection,
  aiCredential,
  aiEndpoint,
  aiRetryIntervalMinutes,
  AI_BATCH_SIZE_DEFAULT,
  AI_CATALOGUE_LANGUAGE_DEFAULT,
  AI_REASONING_MODE_DEFAULT,
  AI_RETRY_INTERVAL_DEFAULT_MINUTES,
  AI_SETTINGS_KEY,
  encryptAiApiKey,
  normalizeAiModels,
  readAiSettings,
} from '../ai/ai-settings.js';
import { AuditService } from '../audit/audit.service.js';
import { AppConfig } from '../config/app-config.js';
import { APP_VERSION } from '../config/app-version.js';
import { Prisma, type Setting } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.module.js';
import { PRICE_WARNING_SETTINGS_KEY, priceWarningSettingsView, type PriceWarningSettings } from './price-warning-settings.js';
import type { TestAiConnectionDto, UpdateSettingsDto } from './settings.dto.js';

const metadata = { baseCurrency: 'EUR', version: APP_VERSION };

@Injectable()
export class SettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly config: AppConfig,
  ) {}

  async get() {
    return this.publicAiSettings(readAiSettings(await this.prisma.setting.findUnique({ where: { key: AI_SETTINGS_KEY } })));
  }

  async getPriceWarnings() {
    return priceWarningSettingsView(await this.prisma.setting.findUnique({ where: { key: PRICE_WARNING_SETTINGS_KEY } }));
  }

  async updatePriceWarnings(value: PriceWarningSettings, revision: string | null, actorId: string) {
    return this.updateSetting(PRICE_WARNING_SETTINGS_KEY, value, revision, actorId, priceWarningSettingsView);
  }

  async update(
    {
      aiProvider,
      aiModel,
      aiEndpoint: endpoint,
      aiApiKey,
      aiBatchSize: batchSize,
      aiRetryIntervalMinutes: retryMinutes,
      aiReasoningMode: reasoningMode,
      aiCatalogueLanguage: catalogueLanguage,
      updatedAt,
    }: UpdateSettingsDto,
    actorId: string,
  ) {
    if (aiProvider === 'OFF' && aiApiKey != null) throw new BadRequestException();
    const updated = await this.updateSetting(AI_SETTINGS_KEY, (before) => {
      if (aiProvider === 'OFF') return { aiProvider };
      const previous = aiProvider === before.aiProvider ? before : undefined;
      let model: string | undefined;
      if (aiModel === undefined) {
        model = previous?.aiModel;
      } else if (aiModel !== null) {
        model = normalizeAiModels(aiModel);
        if (!model) {
          throw new BadRequestException({
            error: 'AI_MODEL_INVALID',
            message: 'Enter between 1 and 10 comma-separated model names',
          });
        }
      }
      const url = endpoint === undefined ? previous?.aiEndpoint : endpoint ? aiEndpoint(aiProvider, endpoint) : undefined;
      if (endpoint != null && !url) {
        throw new BadRequestException({ error: 'AI_ENDPOINT_INVALID', message: 'Choose a valid HTTPS endpoint for this provider' });
      }
      const resolvedBatchSize = batchSize === undefined
        ? previous?.aiBatchSize
        : batchSize === null || batchSize === AI_BATCH_SIZE_DEFAULT
          ? undefined
          : batchSize;
      const resolvedRetryMinutes = retryMinutes === undefined
        ? previous?.aiRetryIntervalMinutes
        : retryMinutes === null || retryMinutes === AI_RETRY_INTERVAL_DEFAULT_MINUTES
          ? undefined
          : retryMinutes;
      const resolvedReasoningMode = reasoningMode === undefined
        ? previous?.aiReasoningMode
        : reasoningMode === null || reasoningMode === AI_REASONING_MODE_DEFAULT
          ? undefined
          : reasoningMode;
      const resolvedCatalogueLanguage = catalogueLanguage === undefined
        ? previous?.aiCatalogueLanguage
        : catalogueLanguage === null || catalogueLanguage === AI_CATALOGUE_LANGUAGE_DEFAULT
          ? undefined
          : catalogueLanguage;
      const next = {
        aiProvider,
        ...(model ? { aiModel: model } : {}),
        ...(url ? { aiEndpoint: url } : {}),
        ...(resolvedBatchSize !== undefined ? { aiBatchSize: resolvedBatchSize } : {}),
        ...(resolvedRetryMinutes !== undefined ? { aiRetryIntervalMinutes: resolvedRetryMinutes } : {}),
        ...(resolvedReasoningMode !== undefined ? { aiReasoningMode: resolvedReasoningMode } : {}),
        ...(resolvedCatalogueLanguage !== undefined ? { aiCatalogueLanguage: resolvedCatalogueLanguage } : {}),
      };
      const sameScope = previous && url === previous.aiEndpoint ? previous : undefined;
      let encryptedAiApiKey = sameScope?.encryptedAiApiKey;
      if (aiApiKey === null) encryptedAiApiKey = undefined;
      else if (aiApiKey && (!sameScope?.encryptedAiApiKey || aiApiKey !== aiCredential(sameScope, this.config).key)) {
        encryptedAiApiKey = encryptAiApiKey(aiApiKey, next, this.config);
      }
      return { ...next, ...(encryptedAiApiKey ? { encryptedAiApiKey } : {}) };
    }, updatedAt, actorId, readAiSettings);
    return this.publicAiSettings(updated);
  }

  async testAiConnection({ aiProvider, aiModel, aiEndpoint: endpoint, aiApiKey }: TestAiConnectionDto) {
    const needsEndpoint = aiProvider === 'AZURE_OPENAI' || aiProvider === 'LOCAL';
    const url = needsEndpoint ? (endpoint ? aiEndpoint(aiProvider, endpoint) : undefined) : undefined;
    if (needsEndpoint && !url) {
      throw new BadRequestException({ error: 'AI_ENDPOINT_INVALID', message: 'Choose a valid HTTPS endpoint for this provider' });
    }
    const normalizedModel = normalizeAiModels(aiModel);
    if (!normalizedModel) {
      throw new BadRequestException({
        error: 'AI_MODEL_INVALID',
        message: 'Enter between 1 and 10 comma-separated model names',
      });
    }
    const target = { aiProvider, aiModel: normalizedModel, ...(url ? { aiEndpoint: url } : {}) };
    const stored = aiApiKey ? null : readAiSettings(await this.prisma.setting.findUnique({ where: { key: AI_SETTINGS_KEY } }));
    const sameScope = stored && stored.aiProvider === aiProvider && stored.aiEndpoint === url;
    const credential = aiApiKey
      ? { source: 'saved' as const, key: aiApiKey }
      : aiCredential(sameScope ? { ...target, encryptedAiApiKey: stored.encryptedAiApiKey } : target, this.config);
    const connection = aiConnection(target, credential);
    if (!connection) {
      throw new BadRequestException({ error: 'AI_KEY_MISSING', message: 'The required provider API key is not set' });
    }
    const timeoutMs = Math.min(60_000, connection.models.length * 12_000 + 5_000);
    const result = await testAiConnection(connection, AbortSignal.timeout(timeoutMs));
    if (result.ok) {
      return { ok: true as const, models: result.models };
    }
    const errors = result.models.map((entry) => entry.error).filter((code): code is NonNullable<typeof code> => Boolean(code));
    if (errors.length > 0 && errors.every((code) => code === 'AI_TIMEOUT')) {
      throw new GatewayTimeoutException({
        error: 'AI_TIMEOUT',
        message: 'The AI provider timed out',
        models: result.models,
      });
    }
    if (errors.length > 0 && errors.every((code) => code === 'AI_PROVIDER_REJECTED')) {
      throw new BadGatewayException({
        error: 'AI_PROVIDER_REJECTED',
        message: 'The AI provider rejected the request',
        models: result.models,
      });
    }
    throw new ServiceUnavailableException({
      error: 'AI_PROVIDER_UNAVAILABLE',
      message: 'The AI provider is unavailable or rate-limited',
      models: result.models,
    });
  }

  private publicAiSettings(settings: ReturnType<typeof readAiSettings>) {
    const { encryptedAiApiKey: _encrypted, ...publicSettings } = settings;
    const credential = aiCredential(settings, this.config);
    return {
      ...publicSettings,
      ...metadata,
      daliFoodServiceEnabled: this.config.get('DALI_FOOD_SERVICE_ENABLED'),
      ...(settings.aiProvider !== 'OFF'
        ? {
          aiBatchSize: aiBatchSize(settings),
          aiRetryIntervalMinutes: aiRetryIntervalMinutes(settings),
        }
        : {}),
      ...(credential.source ? { aiApiKeySource: credential.source } : {}),
      ...(settings.aiModel ? { aiReady: aiConnection(settings, credential) !== null } : {}),
    };
  }

  private async updateSetting<T extends { updatedAt: string | null }>(
    key: string,
    value: Prisma.InputJsonValue | ((before: T) => Prisma.InputJsonValue),
    revision: string | null,
    actorId: string,
    view: (row: Setting | null) => T,
  ) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const where = { key };
        const previous = await tx.setting.findUnique({ where });
        const before = view(previous);
        const { updatedAt: previousRevision, ...beforeValues } = before;
        if (revision !== previousRevision) throw new ConflictException();

        const updatedAt = new Date(Math.max(Date.now(), (previous?.updatedAt.getTime() ?? 0) + 1));
        const nextValue = typeof value === 'function' ? value(before) : value;
        const data = { value: nextValue, updatedAt };
        const updated = view({ key, value: nextValue as Prisma.JsonValue, updatedAt });
        const { updatedAt: _revision, ...afterValues } = updated;
        if (JSON.stringify(beforeValues) === JSON.stringify(afterValues)) return view(previous);

        const row = await tx.setting.upsert({ where, create: { ...where, ...data }, update: data });
        await this.audit.record({
          actorId,
          entityType: 'setting',
          entityId: key,
          action: 'setting.update',
          before: beforeValues,
          after: afterValues,
        }, tx);
        return view(row);
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && ['P2002', 'P2034'].includes(error.code)) {
        throw new ConflictException();
      }
      throw error;
    }
  }
}
