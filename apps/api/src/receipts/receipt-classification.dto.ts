import { Type } from 'class-transformer';
import { IsBoolean, IsIn, IsObject, IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength, ValidateNested } from 'class-validator';
import { ProductVariantFields } from '../products/products.dto.js';

const scopes = ['SHOP', 'GLOBAL'] as const;
export type MappingScope = typeof scopes[number];

export class ClassificationPreviewDto {
  @IsIn(scopes) scope: MappingScope = 'SHOP';
  @IsOptional() @IsIn(['true', 'false']) history?: string;
}

export class ClassifyReceiptItemDto {
  @IsIn(scopes) scope!: MappingScope;
  @IsOptional() @IsBoolean() history?: boolean;
  @IsString() @Matches(/^[a-f0-9]{64}$/) revision!: string;
  @IsOptional() @IsUUID() productId?: string;
  @IsOptional() @IsUUID() variantId?: string;
  @IsOptional() @IsUUID() categoryId?: string;
  @IsOptional() @IsUUID() suggestionId?: string;
  @IsOptional() @IsString() @MinLength(1) @MaxLength(200) newProductName?: string;
  @IsOptional() @IsObject() @ValidateNested() @Type(() => ProductVariantFields) newVariant?: ProductVariantFields;
}
