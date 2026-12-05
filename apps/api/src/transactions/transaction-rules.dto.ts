import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength } from 'class-validator';
import { MAX_RULE_PATTERN_LENGTH } from './transaction-rules.matcher.js';

export const RULE_FIELDS = ['COUNTERPARTY', 'DESCRIPTION', 'IBAN'] as const;
export const RULE_MATCH_MODES = ['CONTAINS', 'EXACT', 'REGEX'] as const;
export const RULE_TX_TYPES = ['EXPENSE', 'INCOME'] as const;

export class CreateTransactionRuleDto {
  @ApiProperty({ example: 'Lidl groceries' })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name!: string;

  @ApiPropertyOptional({ default: 100, minimum: 1, maximum: 10000 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(10000)
  priority?: number;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID()
  accountId?: string | null;

  @ApiPropertyOptional({ enum: RULE_TX_TYPES, nullable: true })
  @IsOptional()
  @IsIn(RULE_TX_TYPES)
  transactionType?: 'EXPENSE' | 'INCOME' | null;

  @ApiProperty({ enum: RULE_FIELDS })
  @IsIn(RULE_FIELDS)
  field!: (typeof RULE_FIELDS)[number];

  @ApiPropertyOptional({ enum: RULE_MATCH_MODES, default: 'CONTAINS' })
  @IsOptional()
  @IsIn(RULE_MATCH_MODES)
  matchMode?: (typeof RULE_MATCH_MODES)[number];

  @ApiProperty({ example: 'LIDL' })
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_RULE_PATTERN_LENGTH)
  pattern!: string;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID()
  categoryId?: string | null;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID()
  incomeSourceId?: string | null;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID()
  beneficiaryId?: string | null;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID()
  eventId?: string | null;

  @ApiPropertyOptional({ maxLength: 500, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  cleanDescription?: string | null;
}

export class UpdateTransactionRuleDto {
  @ApiPropertyOptional({ example: 'Lidl groceries' })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 10000 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(10000)
  priority?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID()
  accountId?: string | null;

  @ApiPropertyOptional({ enum: RULE_TX_TYPES, nullable: true })
  @IsOptional()
  @IsIn(RULE_TX_TYPES)
  transactionType?: 'EXPENSE' | 'INCOME' | null;

  @ApiPropertyOptional({ enum: RULE_FIELDS })
  @IsOptional()
  @IsIn(RULE_FIELDS)
  field?: (typeof RULE_FIELDS)[number];

  @ApiPropertyOptional({ enum: RULE_MATCH_MODES })
  @IsOptional()
  @IsIn(RULE_MATCH_MODES)
  matchMode?: (typeof RULE_MATCH_MODES)[number];

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_RULE_PATTERN_LENGTH)
  pattern?: string;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID()
  categoryId?: string | null;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID()
  incomeSourceId?: string | null;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID()
  beneficiaryId?: string | null;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID()
  eventId?: string | null;

  @ApiPropertyOptional({ maxLength: 500, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  cleanDescription?: string | null;
}

export class TestTransactionRulesDto {
  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID()
  accountId?: string | null;

  @ApiPropertyOptional({ enum: RULE_TX_TYPES, nullable: true })
  @IsOptional()
  @IsIn(RULE_TX_TYPES)
  type?: 'EXPENSE' | 'INCOME' | null;

  @ApiPropertyOptional({ maxLength: 300 })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  counterparty?: string | null;

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string | null;

  @ApiPropertyOptional({ maxLength: 60 })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  iban?: string | null;
}
