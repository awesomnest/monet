import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayUnique, IsArray, IsBoolean, IsIn, IsOptional, IsString, IsUUID, Matches, ValidateNested } from 'class-validator';
import type { Choice } from './catalogue-merge.js';

export class CataloguePreviewDto {
  @IsUUID() previewId!: string;
}

class CatalogueChoiceDto implements Choice {
  @IsString() @Matches(/^[A-Za-z0-9][A-Za-z0-9:_-]{0,119}$/) key!: string;
  @IsIn(['KEEP_MINE', 'USE_THEIRS', 'SKIP', 'ADOPT']) action!: Choice['action'];
  @IsOptional() @IsUUID() entityId?: string;
}

export class ConfirmCatalogueDto extends CataloguePreviewDto {
  @IsOptional() @IsArray() @ArrayMaxSize(5000) @ArrayUnique((choice: CatalogueChoiceDto) => choice.key)
  @ValidateNested({ each: true }) @Type(() => CatalogueChoiceDto) choices?: CatalogueChoiceDto[];
  @IsOptional() @IsIn(['KEEP_MINE', 'USE_THEIRS', 'SKIP']) conflictDefault?: Exclude<Choice['action'], 'ADOPT'>;
}

export class ShareCatalogueDto {
  @IsOptional() @IsBoolean() fileOnly?: boolean;
}
