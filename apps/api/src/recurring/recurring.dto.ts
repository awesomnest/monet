import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsDateString, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';

export const RECURRING_FREQUENCIES = ['WEEKLY', 'MONTHLY', 'QUARTERLY', 'YEARLY'] as const;
export const RECURRING_BOOKING_MODES = ['APPROVE_IN_INBOX', 'AUTO_BOOK'] as const;
export const RECURRING_TX_TYPES = ['INCOME', 'EXPENSE', 'TRANSFER'] as const;

const POSITIVE_MONEY = /^\d{1,12}([.,]\d{1,2})?$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export class CreateRecurringRuleDto {
  @ApiProperty({ example: 'Rent' })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name!: string;

  @ApiProperty({ enum: RECURRING_FREQUENCIES })
  @IsIn(RECURRING_FREQUENCIES)
  frequency!: (typeof RECURRING_FREQUENCIES)[number];

  @ApiPropertyOptional({ default: 1, minimum: 1, maximum: 52 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(52)
  interval?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: 31, nullable: true })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(31)
  dayOfMonth?: number | null;

  @ApiPropertyOptional({ minimum: 1, maximum: 7, nullable: true })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(7)
  dayOfWeek?: number | null;

  @ApiProperty({ example: '2026-05-01' })
  @IsDateString({ strict: true })
  @Matches(ISO_DATE)
  nextRunOn!: string;

  @ApiPropertyOptional({ example: '2027-05-01', nullable: true })
  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(ISO_DATE)
  endOn?: string | null;

  @ApiPropertyOptional({ default: 3, minimum: 0, maximum: 30 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(30)
  reminderDaysBefore?: number;

  @ApiPropertyOptional({ enum: RECURRING_BOOKING_MODES, default: 'APPROVE_IN_INBOX' })
  @IsOptional()
  @IsIn(RECURRING_BOOKING_MODES)
  bookingMode?: (typeof RECURRING_BOOKING_MODES)[number];

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @ApiProperty({ enum: RECURRING_TX_TYPES })
  @IsIn(RECURRING_TX_TYPES)
  type!: (typeof RECURRING_TX_TYPES)[number];

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  accountId!: string;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID()
  toAccountId?: string | null;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID()
  loanAccountId?: string | null;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID()
  templateId?: string | null;

  @ApiProperty({ example: '750.00' })
  @Matches(POSITIVE_MONEY)
  amount!: string;

  @ApiPropertyOptional({ example: '500.00', nullable: true })
  @IsOptional()
  @Matches(POSITIVE_MONEY)
  principalAmount?: string | null;

  @ApiPropertyOptional({ example: '250.00', nullable: true })
  @IsOptional()
  @Matches(POSITIVE_MONEY)
  interestAmount?: string | null;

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
  paymentInstrumentId?: string | null;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID()
  payerPersonId?: string | null;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID()
  beneficiaryId?: string | null;

  @ApiPropertyOptional({ maxLength: 500, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string | null;
}

export class UpdateRecurringRuleDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional({ enum: RECURRING_FREQUENCIES })
  @IsOptional()
  @IsIn(RECURRING_FREQUENCIES)
  frequency?: (typeof RECURRING_FREQUENCIES)[number];

  @ApiPropertyOptional({ minimum: 1, maximum: 52 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(52)
  interval?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: 31, nullable: true })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(31)
  dayOfMonth?: number | null;

  @ApiPropertyOptional({ minimum: 1, maximum: 7, nullable: true })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(7)
  dayOfWeek?: number | null;

  @ApiPropertyOptional({ example: '2026-05-01' })
  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(ISO_DATE)
  nextRunOn?: string;

  @ApiPropertyOptional({ example: '2027-05-01', nullable: true })
  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(ISO_DATE)
  endOn?: string | null;

  @ApiPropertyOptional({ minimum: 0, maximum: 30 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(30)
  reminderDaysBefore?: number;

  @ApiPropertyOptional({ enum: RECURRING_BOOKING_MODES })
  @IsOptional()
  @IsIn(RECURRING_BOOKING_MODES)
  bookingMode?: (typeof RECURRING_BOOKING_MODES)[number];

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional({ example: '750.00' })
  @IsOptional()
  @Matches(POSITIVE_MONEY)
  amount?: string;

  @ApiPropertyOptional({ example: '500.00', nullable: true })
  @IsOptional()
  @Matches(POSITIVE_MONEY)
  principalAmount?: string | null;

  @ApiPropertyOptional({ example: '250.00', nullable: true })
  @IsOptional()
  @Matches(POSITIVE_MONEY)
  interestAmount?: string | null;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID()
  categoryId?: string | null;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID()
  beneficiaryId?: string | null;

  @ApiPropertyOptional({ maxLength: 500, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string | null;
}

export class ApproveRecurringOccurrenceDto {
  @ApiPropertyOptional({ example: '760.00' })
  @IsOptional()
  @Matches(POSITIVE_MONEY)
  amount?: string;

  @ApiPropertyOptional({ example: '2026-05-02' })
  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(ISO_DATE)
  occurredOn?: string;
}
