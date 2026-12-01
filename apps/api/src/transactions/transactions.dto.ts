import { Type } from 'class-transformer';
import { IsBoolean, IsDateString, IsEnum, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { BALANCE_IMPACT, CURRENCY_VALUES, type BalanceImpact } from '../accounts/accounts.dto.js';
import { CALENDAR_DATE } from '../common/calendar-date.js';
import { ECB_CURRENCIES } from '../exchange-rates/ecb.client.js';
import { TagSelectionDto } from '../tags/tags.dto.js';

/** Money is a decimal string, never a JSON number (plan section 26). The service parses it exactly. */
const MONEY = /^\d{1,12}([.,]\d{1,2})?$/;
const RATE = /^\d{1,10}([.,]\d{1,8})?$/;

export const CONVERSION_MODES = ['BANK', 'MANUAL', 'ECB'] as const;
export const TX_TYPES = ['INCOME', 'EXPENSE', 'TRANSFER'] as const;
export const TX_SOURCES = ['RECEIPT', 'MANUAL'] as const;

export class TransactionInputDto extends TagSelectionDto {
  /** On income, identify an active source for this account. Null clears it. */
  @IsOptional() @IsUUID() incomeSourceId?: string | null;
  /** On expense, identify an active payment card linked to this account. Null clears it. */
  @IsOptional() @IsUUID() paymentInstrumentId?: string | null;
  /** On expense, identify the household person who paid, when known. Null clears it. */
  @IsOptional() @IsUUID() payerPersonId?: string | null;
  @IsOptional() @IsBoolean() affectsBalance?: boolean;
  /** Source account (EXPENSE, TRANSFER) or target account (INCOME). */
  @IsUUID() accountId!: string;
  /** TRANSFER only. */
  @IsOptional() @Matches(/^(?:[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}|destination_[A-Za-z0-9_-]{86})$/) toAccountId?: string;

  @IsString() @Matches(MONEY) amount!: string;
  @IsEnum(CURRENCY_VALUES) currency!: (typeof CURRENCY_VALUES)[number];
  @IsString() @Matches(CALENDAR_DATE) occurredOn!: string;

  /** What the bank charged, in the account's currency. Needed when `currency` differs from the account's. */
  @IsOptional() @IsString() @Matches(MONEY) accountAmount?: string;
  /** TRANSFER only: what arrived on the target account. Defaults to `amount` for same-currency transfers. */
  @IsOptional() @IsString() @Matches(MONEY) toAmount?: string;
  /** Units of `currency` per 1 EUR. */
  @IsOptional() @IsString() @Matches(RATE) exchangeRate?: string;
  /** MANUAL mode: the EUR value entered directly. */
  @IsOptional() @IsString() @Matches(MONEY) amountEur?: string;
  @IsOptional() @IsEnum(CONVERSION_MODES) conversionMode?: (typeof CONVERSION_MODES)[number];
  /** If set, save only if the same ECB publication is still selected. */
  @IsOptional() @IsString() @Matches(CALENDAR_DATE) expectedRateDate?: string;

  @IsOptional() @IsString() @MinLength(1) @MaxLength(500) description?: string;
  /** INCOME and EXPENSE only. */
  @IsOptional() @IsUUID() categoryId?: string;
  /** A manually booked transaction may belong to one event. Null clears the assignment. */
  @IsOptional() @IsUUID() eventId?: string | null;
  /** INCOME and EXPENSE only. Empty means the whole household (decision 14). */
  @IsOptional() @IsUUID() beneficiaryId?: string;
}

export class UpdateTransactionDto extends TransactionInputDto {
  /** The updatedAt value from the last read. A mismatch returns CONFLICT (plan section 26). */
  @IsDateString() updatedAt!: string;
}

export class TransactionQueryDto {
  @IsOptional() @IsIn(['asc', 'desc']) order?: 'asc' | 'desc';
  @IsOptional() @IsIn(BALANCE_IMPACT) balanceImpact?: BalanceImpact;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page = 1;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) pageSize = 50;
  @IsOptional() @IsUUID() accountId?: string;
  @IsOptional() @IsEnum(TX_TYPES) type?: (typeof TX_TYPES)[number];
  @IsOptional() @IsIn(TX_SOURCES) source?: (typeof TX_SOURCES)[number];
  @IsOptional() @IsUUID() categoryId?: string;
  @IsOptional() @IsString() @Matches(CALENDAR_DATE) from?: string;
  @IsOptional() @IsString() @Matches(CALENDAR_DATE) to?: string;
  @IsOptional() @Type(() => Boolean) @IsBoolean() includeDeleted?: boolean;
}

export class ExchangeRateQueryDto {
  @IsIn(ECB_CURRENCIES) currency!: (typeof ECB_CURRENCIES)[number];
  @IsString() @Matches(CALENDAR_DATE) date!: string;
  @IsOptional() @IsString() @Matches(MONEY) amount?: string;
  @IsOptional() @IsUUID() transactionId?: string;
}

export class CreateTransactionTemplateDto {
  @IsOptional() @IsUUID() incomeSourceId?: string | null;
  @IsOptional() @IsUUID() paymentInstrumentId?: string | null;
  @IsOptional() @IsUUID() payerPersonId?: string | null;
  @IsString() @MinLength(1) @MaxLength(100) name!: string;
  @IsIn(['EXPENSE', 'INCOME']) type!: 'EXPENSE' | 'INCOME';
  @IsUUID() accountId!: string;
  @IsOptional() @IsUUID() categoryId?: string | null;
  @IsOptional() @IsUUID() beneficiaryId?: string | null;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
}
