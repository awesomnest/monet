import { Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayNotEmpty, ArrayUnique, IsArray, IsBoolean, IsEnum, IsIn, IsInt, IsNumber,
  IsObject, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength, ValidateNested,
} from 'class-validator';
import { CreateProductDto, ProductVariantFields } from '../products/products.dto.js';

export const INBOX_STATUSES = ['OPEN', 'RESOLVED', 'DISMISSED'] as const;
export const INBOX_TYPES = [
  'UNKNOWN_PRODUCT',
  'UNKNOWN_CATEGORY',
  'FAILED_IMPORT',
  'AI_SUGGESTION',
  'POSSIBLE_DUPLICATE',
  'PRICE_WARNING',
  'RECEIPT_TOTAL_MISMATCH',
  'ACCOUNT_REQUIRED',
  'UNREADABLE_QR',
] as const;

export const INBOX_BUCKETS = ['ALERTS', 'PRODUCTS'] as const;

export class InboxQueryDto {
  @IsOptional() @IsEnum(INBOX_STATUSES) status?: (typeof INBOX_STATUSES)[number] = 'OPEN';
  @IsOptional() @IsEnum(INBOX_TYPES) type?: (typeof INBOX_TYPES)[number];
  @IsOptional() @IsEnum(INBOX_BUCKETS) bucket?: (typeof INBOX_BUCKETS)[number];
  @IsOptional() @IsUUID() receiptBatchId?: string;
  @IsOptional() @IsUUID() receiptId?: string;

  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page = 1;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) pageSize = 50;
}

export class ResolveInboxDto {
  @IsOptional() @IsUUID() accountId?: string;
  @IsOptional() @IsUUID() paymentInstrumentId?: string | null;
  @IsOptional() @IsUUID() payerPersonId?: string | null;
  @IsOptional() @IsUUID() productId?: string;
  @IsOptional() @IsUUID() productVariantId?: string | null;
  @IsOptional() @IsUUID() categoryId?: string;
  @IsOptional() @IsString() @MinLength(1) @MaxLength(200) qrPayload?: string;
  @IsOptional() @IsUUID() beneficiaryId?: string | null;
  @IsOptional() @IsObject() @ValidateNested() @Type(() => CreateProductDto) newProduct?: CreateProductDto;
  @IsOptional() @IsObject() @ValidateNested() @Type(() => ProductVariantFields) newVariant?: ProductVariantFields;
  @IsOptional() @IsIn(['CONFIRM', 'KEEP_BOTH']) duplicateDecision?: 'CONFIRM' | 'KEEP_BOTH';
  @IsOptional() @IsArray() @ArrayNotEmpty() @ArrayMaxSize(500)
  @ValidateNested({ each: true }) @Type(() => ReceiptLineCorrectionDto)
  corrections?: ReceiptLineCorrectionDto[];
}

export class ReceiptLineCorrectionDto {
  @IsUUID() itemId!: string;
  @Matches(/^-?\d{1,12}(?:[.,]\d{1,2})?$/) totalPrice!: string;
}

class InboxDecisionDto extends ResolveInboxDto {
  @IsUUID() id!: string;
}

export class BulkResolveInboxDto {
  @IsOptional() @IsArray() @ArrayNotEmpty() @ArrayMaxSize(100) @ArrayUnique()
  @IsUUID(undefined, { each: true }) ids?: string[];

  @IsOptional() @IsArray() @ArrayNotEmpty() @ArrayMaxSize(100)
  @ValidateNested({ each: true }) @Type(() => InboxDecisionDto) decisions?: InboxDecisionDto[];

  @IsOptional() @IsNumber() @Min(0) @Max(1) minimumConfidence?: number;
}

export class BulkDismissInboxDto {
  @IsArray() @ArrayNotEmpty() @ArrayMaxSize(100) @ArrayUnique()
  @IsUUID(undefined, { each: true }) ids!: string[];
}

export class TriggerAiInboxCheckDto {
  @IsOptional() @IsBoolean() includeOpenSuggestions?: boolean;
}
