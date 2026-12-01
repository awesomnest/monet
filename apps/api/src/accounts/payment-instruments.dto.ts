import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEnum,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { PaymentInstrumentKind } from '../generated/prisma/enums.js';

export class CreatePaymentInstrumentDto {
  @ApiProperty({ maxLength: 100 })
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  label!: string;

  @ApiProperty({ enum: PaymentInstrumentKind })
  @IsEnum(PaymentInstrumentKind)
  kind!: PaymentInstrumentKind;

  @ApiPropertyOptional({ type: [String], format: 'uuid' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ArrayUnique()
  @IsUUID(undefined, { each: true })
  holderPersonIds?: string[];
}

export class UpdatePaymentInstrumentDto {
  @ApiPropertyOptional({ maxLength: 100 })
  @ValidateIf((_, value) => value !== undefined)
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  label?: string;

  @ApiPropertyOptional({ type: [String], format: 'uuid' })
  @ValidateIf((_, value) => value !== undefined)
  @IsArray()
  @ArrayMaxSize(20)
  @ArrayUnique()
  @IsUUID(undefined, { each: true })
  holderPersonIds?: string[];

  @ApiPropertyOptional()
  @ValidateIf((_, value) => value !== undefined)
  @IsBoolean()
  archived?: boolean;

  @ApiProperty({ format: 'date-time' })
  @IsDateString()
  updatedAt!: string;
}

export class PaymentInstrumentQueryDto {
  @ApiPropertyOptional({ enum: ['READ', 'WRITE'] })
  @IsOptional()
  @IsIn(['READ', 'WRITE'])
  minimumAccess?: 'READ' | 'WRITE';

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(({ value }) => (value === 'true' ? true : value === 'false' ? false : value))
  @IsBoolean()
  includeArchived?: boolean;
}
