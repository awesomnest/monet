import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayUnique, IsArray, IsBoolean, IsIn, IsDateString, IsEnum, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';

/** All six account types are now enabled across MVP1–MVP3. */
export const CREATABLE_TYPES = ['BANK', 'CASH', 'SAVINGS', 'CREDIT_CARD', 'INVESTMENT', 'LOAN'] as const;
export const CURRENCY_VALUES = ['EUR', 'USD', 'CZK', 'PLN', 'HUF'] as const;

/** Money as a decimal string, never a JSON number (plan section 26). A leading minus is allowed for overdrafts. */
export const BALANCE_IMPACT = ['CHANGED', 'RECORD_ONLY'] as const;
export type BalanceImpact = (typeof BALANCE_IMPACT)[number];
export const BALANCE_ADJUSTMENT_KINDS = ['RECONCILIATION', 'VALUATION'] as const;
export type BalanceAdjustmentKindValue = (typeof BALANCE_ADJUSTMENT_KINDS)[number];

const SIGNED_MONEY = /^-?\d{1,12}([.,]\d{1,2})?$/;
const POSITIVE_MONEY = /^\d{1,12}([.,]\d{1,2})?$/;
const RATE_PERCENT = /^\d{1,3}([.,]\d{1,4})?$/;

export const ACCOUNT_ACCESS = ['NONE', 'SEE', 'READ', 'WRITE'] as const;

export class LoanTermsDto {
  @IsOptional() @IsString() @MaxLength(100) lenderName?: string | null;
  @IsOptional() @Matches(POSITIVE_MONEY) originalPrincipal?: string | null;
  @IsOptional() @Matches(RATE_PERCENT) interestRatePct?: string | null;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) @IsDateString({ strict: true }) maturityDate?: string | null;
  @IsOptional() @Matches(POSITIVE_MONEY) monthlyPayment?: string | null;
}

class AccountSettingsDto {
  @IsOptional() @IsBoolean() defaultAffectsBalance?: boolean;
  @IsOptional() @IsUUID() ownerPersonId?: string | null;
  @IsOptional() @IsArray() @ArrayUnique() @ArrayMaxSize(50) @IsUUID(undefined, { each: true })
  ownerPersonIds?: string[];
  @IsOptional() @IsIn(ACCOUNT_ACCESS) othersAccess?: (typeof ACCOUNT_ACCESS)[number];
  @IsOptional() @IsString() @MaxLength(100) transferLabel?: string | null;
  @IsOptional() @ValidateNested() @Type(() => LoanTermsDto) loan?: LoanTermsDto | null;
}

export class CreateAccountDto extends AccountSettingsDto {
  @IsString() @MinLength(1) @MaxLength(100) name!: string;
  @IsEnum(CREATABLE_TYPES) type!: (typeof CREATABLE_TYPES)[number];
  @IsEnum(CURRENCY_VALUES) currency!: (typeof CURRENCY_VALUES)[number];
  @IsOptional() @Matches(SIGNED_MONEY) openingBalance?: string;
  @IsDateString({ strict: true }) @Matches(/^\d{4}-\d{2}-\d{2}$/) openingDate!: string;
}

/** Currency and opening values are not editable once transactions exist. A correction is an adjustment transaction. */
export class UpdateAccountDto extends AccountSettingsDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(100) name?: string;
  @IsOptional() @IsBoolean() archived?: boolean;
  @IsOptional() @Matches(SIGNED_MONEY) openingBalance?: string;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) @IsDateString({ strict: true }) openingDate?: string;
  /** The updatedAt value from the last read. A mismatch returns CONFLICT (plan section 26). */
  @IsDateString() updatedAt!: string;
}

export class RecoverAccountDto {
  @IsIn(['SHARE', 'ARCHIVE', 'ASSIGN_OWNER']) action!: 'SHARE' | 'ARCHIVE' | 'ASSIGN_OWNER';
  @IsOptional() @IsUUID() ownerPersonId?: string;
  @IsDateString() updatedAt!: string;
}

export class AccountQueryDto {
  @IsOptional() @IsIn(['SEE', 'READ', 'WRITE']) minimumAccess?: 'SEE' | 'READ' | 'WRITE';
  @IsOptional() @Type(() => Boolean) @IsBoolean() includeArchived?: boolean;
}

export class PageDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page = 1;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) pageSize = 50;
}

export class BalancePreviewDto {
  @Matches(/^\d{4}-\d{2}-\d{2}$/) @IsDateString({ strict: true }) date!: string;
  @Matches(SIGNED_MONEY) bankBalance!: string;
}

export class ReconcileBalanceDto extends BalancePreviewDto {
  @Matches(/^-?\d{1,38}(?:\.\d{1,2})?$/) expectedBalance!: string;
  @IsOptional() @IsIn(BALANCE_ADJUSTMENT_KINDS) kind?: BalanceAdjustmentKindValue;
}
