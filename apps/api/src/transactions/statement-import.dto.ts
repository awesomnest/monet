import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { MAX_STATEMENT_ROWS, STATEMENT_PRESETS, type StatementPreset } from './statement-csv.js';
import { RULE_FIELDS, RULE_MATCH_MODES } from './transaction-rules.dto.js';
import { MAX_RULE_PATTERN_LENGTH } from './transaction-rules.matcher.js';

const POSITIVE_MONEY = /^\d{1,12}([.,]\d{1,2})?$/;
const SIGNED_MONEY = /^-?\d{1,12}([.,]\d{1,2})?$/;

export class RememberTransactionRuleDto {
  @ApiPropertyOptional({ maxLength: 120 })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  name?: string;

  @ApiProperty({ enum: RULE_FIELDS })
  @IsIn(RULE_FIELDS)
  field!: (typeof RULE_FIELDS)[number];

  @ApiPropertyOptional({ enum: RULE_MATCH_MODES, default: 'CONTAINS' })
  @IsOptional()
  @IsIn(RULE_MATCH_MODES)
  matchMode?: (typeof RULE_MATCH_MODES)[number];

  @ApiProperty({ maxLength: MAX_RULE_PATTERN_LENGTH })
  @IsString()
  @MaxLength(MAX_RULE_PATTERN_LENGTH)
  pattern!: string;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  accountScoped?: boolean;
}

export class PreviewStatementDto {
  @ApiPropertyOptional({ enum: STATEMENT_PRESETS })
  @IsOptional()
  @IsIn(STATEMENT_PRESETS)
  preset?: StatementPreset;

  @ApiPropertyOptional({ description: 'Optional JSON-encoded column mapping override' })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  mapping?: string;
}

export class CommitStatementRowDto {
  @ApiProperty({ example: '2026-04-05' })
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  occurredOn!: string;

  @ApiProperty({ enum: ['EXPENSE', 'INCOME'] })
  @IsIn(['EXPENSE', 'INCOME'])
  type!: 'EXPENSE' | 'INCOME';

  @ApiProperty({ example: '12.50' })
  @Matches(POSITIVE_MONEY)
  amount!: string;

  @ApiPropertyOptional({ example: '12.50' })
  @IsOptional()
  @Matches(POSITIVE_MONEY)
  amountEur?: string;

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string | null;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  categoryId?: string | null;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  paymentInstrumentId?: string | null;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  payerPersonId?: string | null;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  incomeSourceId?: string | null;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  beneficiaryId?: string | null;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  eventId?: string | null;

  @ApiPropertyOptional({ type: RememberTransactionRuleDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => RememberTransactionRuleDto)
  rememberRule?: RememberTransactionRuleDto | null;
}

export class StatementReconcileDto {
  @ApiProperty({ example: '2026-04-30' })
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  date!: string;

  @ApiProperty({ example: '1257.50' })
  @Matches(SIGNED_MONEY)
  bankBalance!: string;
}

export class CommitStatementDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  affectsBalance?: boolean;

  @ApiProperty({ type: [CommitStatementRowDto] })
  @IsArray()
  @ArrayMaxSize(MAX_STATEMENT_ROWS)
  @ValidateNested({ each: true })
  @Type(() => CommitStatementRowDto)
  rows!: CommitStatementRowDto[];

  @ApiPropertyOptional({ type: StatementReconcileDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => StatementReconcileDto)
  reconcileBalance?: StatementReconcileDto | null;
}
