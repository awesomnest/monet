import { IsDateString, IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, ValidateIf } from 'class-validator';
import {
  AI_BATCH_SIZE_MAX,
  AI_BATCH_SIZE_MIN,
  AI_CATALOGUE_LANGUAGES,
  AI_MODEL_MAX_LENGTH,
  AI_PROVIDERS,
  AI_REASONING_MODES,
  AI_RETRY_INTERVAL_MAX_MINUTES,
  AI_RETRY_INTERVAL_MIN_MINUTES,
  type AiCatalogueLanguage,
  type AiProvider,
  type AiReasoningMode,
} from '../ai/ai-settings.js';
import { PRICE_WARNING_MAX_HISTORY, PRICE_WARNING_MAX_THRESHOLD, PRICE_WARNING_MIN_HISTORY } from './price-warning-settings.js';

export class UpdateSettingsDto {
  @IsIn(AI_PROVIDERS) aiProvider!: AiProvider;
  @IsOptional() @IsString() @Matches(/\S/) @MaxLength(AI_MODEL_MAX_LENGTH) aiModel?: string | null;
  @IsOptional() @IsString() @MaxLength(2048) aiEndpoint?: string | null;
  /** Omit to keep the saved key, or send null to remove it. */
  @IsOptional() @IsString() @MaxLength(2048) @Matches(/^[!-~]+$/) aiApiKey?: string | null;
  @IsOptional() @IsInt() @Min(AI_BATCH_SIZE_MIN) @Max(AI_BATCH_SIZE_MAX) aiBatchSize?: number | null;
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(AI_RETRY_INTERVAL_MAX_MINUTES)
  @ValidateIf((_dto, value) => value != null && value !== 0)
  @Min(AI_RETRY_INTERVAL_MIN_MINUTES)
  aiRetryIntervalMinutes?: number | null;
  @IsOptional() @IsIn(AI_REASONING_MODES) aiReasoningMode?: AiReasoningMode | null;
  @IsOptional() @IsIn(AI_CATALOGUE_LANGUAGES) aiCatalogueLanguage?: AiCatalogueLanguage | null;

  /** The revision returned by GET /settings, or null before the first change. */
  @ValidateIf((_dto, value) => value !== null)
  @IsDateString({ strict: true, strictSeparator: true })
  updatedAt!: string | null;
}

export class TestAiConnectionDto {
  @IsIn(AI_PROVIDERS.filter((provider) => provider !== 'OFF'))
  aiProvider!: Exclude<AiProvider, 'OFF'>;

  @IsString() @Matches(/\S/) @MaxLength(AI_MODEL_MAX_LENGTH) aiModel!: string;
  @IsOptional() @IsString() @MaxLength(2048) aiEndpoint?: string | null;
  @IsOptional() @IsString() @MaxLength(2048) @Matches(/^[!-~]+$/) aiApiKey?: string | null;
}

export class UpdatePriceWarningsDto {
  @IsInt() @Min(1) @Max(PRICE_WARNING_MAX_THRESHOLD) thresholdPercent!: number;
  @IsInt() @Min(PRICE_WARNING_MIN_HISTORY) @Max(PRICE_WARNING_MAX_HISTORY) historySize!: number;

  @ValidateIf((_dto, value) => value !== null)
  @IsDateString({ strict: true, strictSeparator: true })
  updatedAt!: string | null;
}
