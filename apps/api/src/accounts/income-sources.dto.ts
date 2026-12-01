import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { IsBoolean, IsDateString, IsEnum, IsString, MaxLength, MinLength, ValidateIf } from 'class-validator';
import { IncomeSourceKind } from '../generated/prisma/enums.js';

export class CreateIncomeSourceDto {
  @ApiProperty({ maxLength: 100 })
  @IsString() @MinLength(1) @MaxLength(100) label!: string;

  @ApiProperty({ enum: IncomeSourceKind })
  @IsEnum(IncomeSourceKind) kind!: IncomeSourceKind;
}

export class UpdateIncomeSourceDto extends PartialType(CreateIncomeSourceDto, { skipNullProperties: false }) {
  @ApiPropertyOptional()
  @ValidateIf((_, value) => value !== undefined) @IsBoolean() archived?: boolean;

  @ApiProperty({ format: 'date-time' })
  @IsDateString() updatedAt!: string;
}
