import {
  IsDateString,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  ValidateIf,
} from 'class-validator';

export class CategoryQueryDto {
  @IsOptional() @IsIn(['true', 'false']) includeDeleted?: 'true' | 'false';
}

export class CreateCategoryDto {
  @IsString() @MaxLength(100) @Matches(/\S/) nameSk!: string;
  @IsString() @MaxLength(100) @Matches(/\S/) nameEn!: string;
  @IsOptional() @IsUUID() parentId?: string | null;
}

export class UpdateCategoryDto {
  @ValidateIf((_object, value) => value !== undefined)
  @IsString()
  @MaxLength(100)
  @Matches(/\S/)
  nameSk?: string;
  @ValidateIf((_object, value) => value !== undefined)
  @IsString()
  @MaxLength(100)
  @Matches(/\S/)
  nameEn?: string;
  @IsOptional() @IsUUID() parentId?: string | null;
  @IsDateString({ strict: true }) updatedAt!: string;
}

export class MergeCategoriesDto {
  @IsUUID() targetCategoryId!: string;
}
