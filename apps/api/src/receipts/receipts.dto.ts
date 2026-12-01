import { ArrayMaxSize, IsArray, IsBoolean, IsDateString, IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength, IsEnum, IsInt, Max, Min, ValidateIf, ValidateNested } from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { TagSelectionDto } from '../tags/tags.dto.js';

export const RECEIPT_STATUSES = ['NEW', 'PROCESSING', 'PROCESSED', 'NEEDS_REVIEW', 'FAILED', 'DUPLICATE'] as const;

export class ImportReceiptDto {
  @IsOptional() @IsBoolean() affectsBalance?: boolean;
  /** The text of the scanned QR code (or the identifier typed from the receipt). */
  @IsString() @MinLength(1) @MaxLength(200) qrPayload!: string;
  /**
   * The account the receipt was paid from. Must be an active EUR account.
   * Optional for adults. Children leave it unset for an adult to assign in Inbox.
   */
  @IsOptional() @IsUUID() accountId?: string;
  /** Optional active payment card linked to accountId. */
  @IsOptional() @IsUUID() paymentInstrumentId?: string;
  /** Optional household person who paid, when known. */
  @IsOptional() @IsUUID() payerPersonId?: string;
  /** The person the receipt was bought for. Empty means the whole household. */
  @IsOptional() @IsUUID() beneficiaryId?: string;
  /** Optional shopping list to reconcile purchased items and auto-assign linked event. */
  @IsOptional() @IsUUID() shoppingListId?: string;
}

/** The text fields that go with the photo in `POST /receipts/image` (the file itself is the `file` part). */
export class ImportReceiptImageDto {
  @IsOptional() @Transform(({ value }) => value === 'true' ? true : value === 'false' ? false : value)
  @IsBoolean() affectsBalance?: boolean;
  @IsOptional() @IsUUID() accountId?: string;
  @IsOptional() @IsUUID() paymentInstrumentId?: string;
  @IsOptional() @IsUUID() payerPersonId?: string;
  @IsOptional() @IsUUID() beneficiaryId?: string;
  @IsOptional() @IsUUID() shoppingListId?: string;
}

export class ImportReceiptBatchDto {
  @IsOptional() @IsBoolean() affectsBalance?: boolean;
  @IsUUID() accountId!: string;
  @IsOptional() @IsUUID() paymentInstrumentId?: string;
  @IsOptional() @IsUUID() payerPersonId?: string;
  @IsOptional() @IsUUID() beneficiaryId?: string;
}

export class ReceiptQueryDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page = 1;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) pageSize = 50;
  @IsOptional() @IsEnum(RECEIPT_STATUSES) status?: (typeof RECEIPT_STATUSES)[number];
  /** Part of the merchant name, any case. */
  @IsOptional() @IsString() @MaxLength(200) merchant?: string;
  /** Purchase date range, `YYYY-MM-DD`, both ends included. */
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) @IsDateString({ strict: true }) from?: string;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) @IsDateString({ strict: true }) to?: string;
  /** When true, return only receipts without a linked transaction. When false, only booked receipts. */
  @IsOptional() @Transform(({ value }) => value === 'true' ? true : value === 'false' ? false : value)
  @IsBoolean() unbooked?: boolean;
}

export class UpdateReceiptItemDto extends TagSelectionDto {
  @IsOptional() @IsUUID() productId?: string | null;
  @IsOptional() @IsUUID() productVariantId?: string | null;
  @IsOptional() @IsUUID() beneficiaryId?: string | null;
  @IsOptional() @IsUUID() eventId?: string | null;
  @IsOptional() @IsDateString() updatedAt?: string;
}

export class ReceiptPaymentDto {
  @IsOptional() @IsBoolean() affectsBalance?: boolean;
  @IsUUID() accountId!: string;
  @IsOptional() @ValidateIf((_object, value) => value !== null) @IsUUID() paymentInstrumentId?: string | null;
  @IsOptional() @ValidateIf((_object, value) => value !== null) @IsUUID() payerPersonId?: string | null;
  @ValidateIf((_object, value) => value !== null) @IsUUID() beneficiaryId!: string | null;
  @IsDateString() updatedAt!: string;
}

export class DiscountAllocationEntryDto {
  @IsUUID() targetItemId!: string;
  /** Positive EUR amount with up to 2 decimal places (e.g. "1.20"). */
  @IsString() @Matches(/^\d+(?:\.\d{1,2})?$/) amount!: string;
}

export class SetDiscountAllocationsDto {
  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => DiscountAllocationEntryDto)
  allocations!: DiscountAllocationEntryDto[];
}

export class AllocateProportionalDiscountDto {
  /** Optional subset of ITEM ids on this receipt. When omitted, splits proportionally across all positive ITEM lines. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @IsUUID(undefined, { each: true })
  targetItemIds?: string[];
}
