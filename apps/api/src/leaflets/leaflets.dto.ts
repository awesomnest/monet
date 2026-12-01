import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBooleanString,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { CALENDAR_DATE } from '../common/calendar-date.js';

export const OFFER_SOURCES = ['MANUAL', 'AI_LEAFLET', 'FEED_SYNC'] as const;
export const OFFER_UNITS = ['KG', 'L', 'PIECE'] as const;

export class CreatePromotionalOfferDto {
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsUUID() merchantId?: string | null;
  @IsOptional() @IsString() @Matches(/\S/) @MaxLength(200) merchantName?: string;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsUUID() productId?: string | null;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsUUID() productVariantId?: string | null;
  @IsString() @Matches(/\S/) @MaxLength(200) rawTitle!: string;
  @IsString() @Matches(/^\d{1,12}([.,]\d{1,2})?$/) promoPrice!: string;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsString() @Matches(/^\d{1,12}([.,]\d{1,2})?$/) regularPrice?: string | null;
  @IsOptional() @IsString() @Matches(/^\d{1,9}([.,]\d{1,3})?$/) quantity?: string;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsIn(OFFER_UNITS) unit?: (typeof OFFER_UNITS)[number] | null;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsString() @Matches(/^\d{1,9}([.,]\d{1,3})?$/) sizeAmount?: string | null;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsIn(OFFER_UNITS) sizeUnit?: (typeof OFFER_UNITS)[number] | null;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsString() @MaxLength(60) loyaltyProgram?: string | null;
  @IsString() @Matches(CALENDAR_DATE) validFrom!: string;
  @IsString() @Matches(CALENDAR_DATE) validTo!: string;
  @IsOptional() @IsIn(OFFER_SOURCES) source?: (typeof OFFER_SOURCES)[number];
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsString() @MaxLength(200) externalKey?: string | null;
}

export class UpdatePromotionalOfferDto {
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsUUID() productId?: string | null;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsUUID() productVariantId?: string | null;
  @IsOptional() @IsString() @Matches(/\S/) @MaxLength(200) rawTitle?: string;
  @IsOptional() @IsString() @Matches(/^\d{1,12}([.,]\d{1,2})?$/) promoPrice?: string;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsString() @Matches(/^\d{1,12}([.,]\d{1,2})?$/) regularPrice?: string | null;
  @IsOptional() @IsString() @Matches(/^\d{1,9}([.,]\d{1,3})?$/) quantity?: string;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsIn(OFFER_UNITS) unit?: (typeof OFFER_UNITS)[number] | null;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsString() @Matches(/^\d{1,9}([.,]\d{1,3})?$/) sizeAmount?: string | null;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsIn(OFFER_UNITS) sizeUnit?: (typeof OFFER_UNITS)[number] | null;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsString() @MaxLength(60) loyaltyProgram?: string | null;
  @IsOptional() @IsString() @Matches(CALENDAR_DATE) validFrom?: string;
  @IsOptional() @IsString() @Matches(CALENDAR_DATE) validTo?: string;
}

export class BatchCreateOffersDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => CreatePromotionalOfferDto)
  offers!: CreatePromotionalOfferDto[];
}

export class ListOffersQueryDto {
  @IsOptional() @IsBooleanString() activeOnly?: string;
  @IsOptional() @IsBooleanString() matchingLists?: string;
  @IsOptional() @IsUUID() merchantId?: string;
  @IsOptional() @IsUUID() productId?: string;
  @IsOptional() @IsString() @Matches(CALENDAR_DATE) asOf?: string;
}

export class SyncLeafletFeedDto {
  @IsOptional() @IsString() @Matches(/^https?:\/\/\S+$/i) @MaxLength(500) feedUrl?: string;
}
