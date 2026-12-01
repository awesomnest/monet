import {
  ArrayMaxSize,
  IsArray,
  IsDateString,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  ValidateIf,
} from 'class-validator';

export class CreateTagDto {
  @IsString() @Matches(/\S/) @MaxLength(100) name!: string;
}

export class UpdateTagDto extends CreateTagDto {
  @IsDateString() updatedAt!: string;
}

export class TagSelectionDto {
  @ValidateIf((_, value: unknown) => value !== undefined)
  @IsArray()
  @ArrayMaxSize(100)
  @IsUUID(undefined, { each: true })
  tagIds?: string[];
}

export class UpdateTagAssignmentsDto {
  @IsArray()
  @ArrayMaxSize(100)
  @IsUUID(undefined, { each: true })
  tagIds!: string[];
  @IsDateString() updatedAt!: string;
}
