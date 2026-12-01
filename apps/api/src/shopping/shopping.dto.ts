import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { CALENDAR_DATE } from '../common/calendar-date.js';

export const SHOPPING_LIST_STATUSES = ['ACTIVE', 'COMPLETED', 'ARCHIVED'] as const;
export const SHOPPING_LIST_ITEM_STATUSES = ['PENDING', 'CHECKED', 'PURCHASED'] as const;
export const NORMALIZED_UNITS = ['KG', 'L', 'PIECE'] as const;

export class CreateShoppingListDto {
  @IsString() @Matches(/\S/) @MaxLength(120) name!: string;
  @IsOptional() @IsBoolean() isTemplate?: boolean;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsUUID() eventId?: string | null;
}

export class UpdateShoppingListDto {
  @IsOptional() @IsString() @Matches(/\S/) @MaxLength(120) name?: string;
  @IsOptional() @IsIn(SHOPPING_LIST_STATUSES) status?: (typeof SHOPPING_LIST_STATUSES)[number];
  @IsOptional() @IsBoolean() isTemplate?: boolean;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsUUID() eventId?: string | null;
}

export class CloneShoppingListDto {
  @IsOptional() @IsString() @Matches(/\S/) @MaxLength(120) name?: string;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsUUID() eventId?: string | null;
  @IsOptional() @IsBoolean() isTemplate?: boolean;
}

export class CreateShoppingListItemDto {
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsUUID() productId?: string | null;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsUUID() productVariantId?: string | null;
  @IsOptional() @IsString() @MaxLength(200) customName?: string | null;
  @IsOptional() @IsString() @Matches(/^\d{1,9}([.,]\d{1,3})?$/) quantity?: string;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsIn(NORMALIZED_UNITS) unit?: (typeof NORMALIZED_UNITS)[number] | null;
  @IsOptional() @IsString() @MaxLength(200) note?: string | null;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsUUID() preferredMerchantId?: string | null;
  @IsOptional() @IsIn(SHOPPING_LIST_ITEM_STATUSES) status?: (typeof SHOPPING_LIST_ITEM_STATUSES)[number];
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsUUID() purchasedReceiptItemId?: string | null;
}

export class UpdateShoppingListItemDto {
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsUUID() productId?: string | null;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsUUID() productVariantId?: string | null;
  @IsOptional() @IsString() @MaxLength(200) customName?: string | null;
  @IsOptional() @IsString() @Matches(/^\d{1,9}([.,]\d{1,3})?$/) quantity?: string;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsIn(NORMALIZED_UNITS) unit?: (typeof NORMALIZED_UNITS)[number] | null;
  @IsOptional() @IsString() @MaxLength(200) note?: string | null;
  @IsOptional() @IsIn(SHOPPING_LIST_ITEM_STATUSES) status?: (typeof SHOPPING_LIST_ITEM_STATUSES)[number];
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsUUID() preferredMerchantId?: string | null;
}

export class OptimizeShoppingListQueryDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(7) @Max(730) lookbackDays?: number;
  @IsOptional() @IsString() @Matches(CALENDAR_DATE) asOf?: string;
}

export class ShoppingListQueryDto {
  @IsOptional() @IsIn(SHOPPING_LIST_STATUSES) status?: (typeof SHOPPING_LIST_STATUSES)[number];
  @IsOptional() @IsUUID() eventId?: string;
}

export class StartShoppingSessionDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(15) @Max(240) durationMinutes?: number;
}
