import { Type } from 'class-transformer';
import { IsBoolean, IsDateString, IsEnum, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';

export const NORMALIZED_UNITS = ['KG', 'L', 'PIECE'] as const;
export const MAPPING_SOURCES = ['MANUAL', 'AI', 'RULE'] as const;

const DECIMAL_12_3 = /^\d{1,9}([.,]\d{1,3})?$/;

export class CreateBrandDto {
  @IsString() @MinLength(1) @MaxLength(100) name!: string;
}

export class UpdateBrandDto {
  @IsString() @MinLength(1) @MaxLength(100) name!: string;
  @IsDateString() updatedAt!: string;
}

export class CreateProductDto {
  @IsString() @MinLength(1) @MaxLength(200) name!: string;
  @IsOptional() @IsUUID() brandId?: string;
  @IsOptional() @IsUUID() categoryId?: string;
  @IsOptional() @IsEnum(NORMALIZED_UNITS) defaultUnit?: (typeof NORMALIZED_UNITS)[number];
}

export class UpdateProductDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(200) name?: string;
  @IsOptional() @IsUUID() brandId?: string;
  @IsOptional() @IsUUID() categoryId?: string;
  @IsOptional() @IsEnum(NORMALIZED_UNITS) defaultUnit?: (typeof NORMALIZED_UNITS)[number];
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsDateString() updatedAt!: string;
}

export class ProductQueryDto {
  @IsOptional() @IsUUID() categoryId?: string;
  @IsOptional() @IsUUID() brandId?: string;
  @IsOptional() @IsString() search?: string;
  @IsOptional() @Type(() => Boolean) @IsBoolean() includeInactive?: boolean;

  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page = 1;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) pageSize = 50;
}

export class PriceHistoryQueryDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page = 1;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) pageSize = 25;
}

export class ProductVariantFields {
  @IsString() @MinLength(1) @MaxLength(100) name!: string;
  @Matches(DECIMAL_12_3) sizeAmount!: string;
  @IsEnum(NORMALIZED_UNITS) sizeUnit!: (typeof NORMALIZED_UNITS)[number];
  @IsOptional() @IsString() @MaxLength(100) barcode?: string;
}

export class CreateProductVariantDto extends ProductVariantFields {
  @IsUUID() productId!: string;
}

export class UpdateProductVariantDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(100) name?: string;
  @IsOptional() @Matches(DECIMAL_12_3) sizeAmount?: string;
  @IsOptional() @IsEnum(NORMALIZED_UNITS) sizeUnit?: (typeof NORMALIZED_UNITS)[number];
  @IsOptional() @IsString() @MaxLength(100) barcode?: string;
  @IsDateString() updatedAt!: string;
}

export class MergeProductsDto {
  @IsUUID() targetProductId!: string;
  @IsOptional() @IsInt() @Min(0) expectedReceiptItemCount?: number;
}

export class CreateItemMappingDto {
  @IsOptional() @IsUUID() merchantId?: string;
  @IsString() @MinLength(1) @MaxLength(200) normalizedName!: string;
  @IsUUID() productId!: string;
  @IsOptional() @IsUUID() productVariantId?: string;
  @IsEnum(MAPPING_SOURCES) source!: (typeof MAPPING_SOURCES)[number];
}

export class UpdateItemMappingDto {
  @IsOptional() @IsUUID() productId?: string;
  @IsOptional() @IsUUID() productVariantId?: string;
  @IsOptional() @IsEnum(MAPPING_SOURCES) source?: (typeof MAPPING_SOURCES)[number];
  @IsDateString() updatedAt!: string;
}
