import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsDateString, IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength } from 'class-validator';

const POSITIVE_MONEY = /^\d{1,12}([.,]\d{1,2})?$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export class TogglePocketMoneyAccountDto {
  @ApiProperty()
  @IsBoolean()
  isPocketMoney!: boolean;

  @ApiPropertyOptional({ format: 'uuid', nullable: true, description: 'Optional child person ID to assign as pocket-money owner' })
  @IsOptional()
  @IsUUID()
  ownerPersonId?: string | null;
}

export class CreateChildGoalDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  accountId!: string;

  @ApiProperty({ example: 'New LEGO set' })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name!: string;

  @ApiProperty({ example: '80.00' })
  @Matches(POSITIVE_MONEY)
  targetAmount!: string;

  @ApiPropertyOptional({ example: '2026-12-24', nullable: true })
  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(ISO_DATE)
  targetDate?: string | null;
}
