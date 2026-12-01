import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsUUID,
  Matches,
  Max,
  Min,
} from 'class-validator';
import { PRICE_WARNING_MAX_THRESHOLD } from '../settings/price-warning-settings.js';

export const PRICE_ALERT_RULE_KINDS = ['MAX_PRICE', 'MIN_PRICE', 'PERCENT_CHANGE', 'MUTE'] as const;
export type PriceAlertRuleKindValue = (typeof PRICE_ALERT_RULE_KINDS)[number];

export const PRICE_ALERT_DIRECTIONS = ['UP', 'DOWN', 'BOTH'] as const;
export type PriceAlertDirectionValue = (typeof PRICE_ALERT_DIRECTIONS)[number];

export const NORMALIZED_UNITS = ['KG', 'L', 'PIECE'] as const;
export type NormalizedUnitValue = (typeof NORMALIZED_UNITS)[number];

const POSITIVE_UNIT_PRICE = /^\d{1,10}([.,]\d{1,4})?$/;

export class CreatePriceAlertRuleDto {
  @ApiProperty({ enum: PRICE_ALERT_RULE_KINDS })
  @IsIn(PRICE_ALERT_RULE_KINDS)
  kind!: PriceAlertRuleKindValue;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  productId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  categoryId?: string;

  @ApiPropertyOptional({ enum: NORMALIZED_UNITS })
  @IsOptional()
  @IsIn(NORMALIZED_UNITS)
  unit?: NormalizedUnitValue;

  @ApiPropertyOptional({ example: '12.50' })
  @IsOptional()
  @Matches(POSITIVE_UNIT_PRICE)
  targetUnitPrice?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: PRICE_WARNING_MAX_THRESHOLD })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(PRICE_WARNING_MAX_THRESHOLD)
  thresholdPercent?: number;

  @ApiPropertyOptional({ enum: PRICE_ALERT_DIRECTIONS })
  @IsOptional()
  @IsIn(PRICE_ALERT_DIRECTIONS)
  direction?: PriceAlertDirectionValue;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class UpdatePriceAlertRuleDto {
  @ApiPropertyOptional({ enum: PRICE_ALERT_RULE_KINDS })
  @IsOptional()
  @IsIn(PRICE_ALERT_RULE_KINDS)
  kind?: PriceAlertRuleKindValue;

  @ApiPropertyOptional({ enum: NORMALIZED_UNITS, nullable: true })
  @IsOptional()
  @IsIn(NORMALIZED_UNITS)
  unit?: NormalizedUnitValue | null;

  @ApiPropertyOptional({ example: '12.50', nullable: true })
  @IsOptional()
  @Matches(POSITIVE_UNIT_PRICE)
  targetUnitPrice?: string | null;

  @ApiPropertyOptional({ minimum: 1, maximum: PRICE_WARNING_MAX_THRESHOLD, nullable: true })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(PRICE_WARNING_MAX_THRESHOLD)
  thresholdPercent?: number | null;

  @ApiPropertyOptional({ enum: PRICE_ALERT_DIRECTIONS, nullable: true })
  @IsOptional()
  @IsIn(PRICE_ALERT_DIRECTIONS)
  direction?: PriceAlertDirectionValue | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @ApiProperty({ format: 'date-time' })
  @IsDateString()
  updatedAt!: string;
}

export class PriceAlertRuleVersionDto {
  @ApiProperty({ format: 'date-time' })
  @IsDateString()
  updatedAt!: string;
}

export class PriceAlertRulesQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  productId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  categoryId?: string;
}

export class PriceAlertTriggersQueryDto {
  @ApiPropertyOptional({ enum: ['ALL', 'OPEN', 'RESOLVED', 'DISMISSED'], default: 'ALL' })
  @IsOptional()
  @IsIn(['ALL', 'OPEN', 'RESOLVED', 'DISMISSED'])
  status?: 'ALL' | 'OPEN' | 'RESOLVED' | 'DISMISSED';

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page = 1;

  @ApiPropertyOptional({ default: 25 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize = 25;
}
