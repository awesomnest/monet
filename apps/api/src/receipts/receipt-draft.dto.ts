import { Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsBoolean, IsInt, IsOptional,
  IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength, ValidateNested,
} from 'class-validator';

export const MAX_BATCH_POSITIONS = 2000;
export const BATCH_CHUNK_SIZE = 75;
const UID = /^O-[a-fA-F0-9]{32}$/i;

export class BatchInspectionDto {
  @IsArray() @ArrayMaxSize(MAX_BATCH_POSITIONS) @Matches(UID, { each: true })
  codes!: string[];
}

export class CreateReceiptDraftDto {
  @IsUUID() submissionKey!: string;
  @IsInt() @Min(1) @Max(MAX_BATCH_POSITIONS) expectedCount!: number;
  @IsOptional() @IsUUID() accountId?: string;
  @IsOptional() @IsUUID() beneficiaryId?: string;
  @IsBoolean() affectsBalance!: boolean;
}

class DraftPositionDto {
  @IsInt() @Min(1) @Max(MAX_BATCH_POSITIONS) position!: number;
  @IsString() @MinLength(1) @MaxLength(255) fileName!: string;
  @IsOptional() @Matches(UID) code?: string;
  @IsOptional() @IsInt() @Min(1) @Max(MAX_BATCH_POSITIONS) duplicateOfPosition?: number;
}

export class AppendReceiptDraftDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(BATCH_CHUNK_SIZE) @ArrayUnique((row: DraftPositionDto) => row.position)
  @ValidateNested({ each: true }) @Type(() => DraftPositionDto)
  positions!: DraftPositionDto[];
}

export class BatchBalanceImpactDto {
  @IsBoolean() affectsBalance!: boolean;
}
