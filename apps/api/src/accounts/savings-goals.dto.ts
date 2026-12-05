import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsDateString, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';

const POSITIVE_MONEY = /^\d{1,12}([.,]\d{1,2})?$/;
const SIGNED_MONEY = /^-?\d{1,12}([.,]\d{1,2})?$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export class CreateSavingsGoalDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  accountId!: string;

  @ApiProperty({ example: 'Emergency Fund' })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name!: string;

  @ApiProperty({ example: '10000.00' })
  @Matches(POSITIVE_MONEY)
  targetAmount!: string;

  @ApiPropertyOptional({ example: '2500.00' })
  @IsOptional()
  @Matches(POSITIVE_MONEY)
  allocatedAmount?: string;

  @ApiPropertyOptional({ example: '2027-06-01', nullable: true })
  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(ISO_DATE)
  targetDate?: string | null;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  isEmergencyFund?: boolean;

  @ApiPropertyOptional({ default: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10000)
  sortOrder?: number;
}

export class UpdateSavingsGoalDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Matches(POSITIVE_MONEY)
  targetAmount?: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(ISO_DATE)
  targetDate?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isEmergencyFund?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10000)
  sortOrder?: number;
}

export class AllocateSavingsGoalDto {
  @ApiPropertyOptional({ description: 'Signed delta to add/subtract from allocatedAmount', example: '200.00' })
  @IsOptional()
  @Matches(SIGNED_MONEY)
  delta?: string;

  @ApiPropertyOptional({ description: 'Explicit non-negative allocated amount', example: '2700.00' })
  @IsOptional()
  @Matches(POSITIVE_MONEY)
  allocatedAmount?: string;
}
