import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsDateString, IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export class GlobalSearchQueryDto {
  @ApiProperty({ example: 'lidl' })
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  q!: string;

  @ApiPropertyOptional({ default: 5, minimum: 1, maximum: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(20)
  limit?: number;
}

export class WarrantyListQueryDto {
  @ApiPropertyOptional({ enum: ['all', 'active', 'expiring', 'expired'], default: 'all' })
  @IsOptional()
  @IsIn(['all', 'active', 'expiring', 'expired'])
  status?: 'all' | 'active' | 'expiring' | 'expired';
}

export class UpdateReceiptItemWarrantyDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 240, nullable: true })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(240)
  warrantyMonths?: number | null;

  @ApiPropertyOptional({ example: '2028-04-15', nullable: true })
  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(ISO_DATE)
  warrantyUntil?: string | null;

  @ApiPropertyOptional({ maxLength: 200, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  warrantyNote?: string | null;
}
