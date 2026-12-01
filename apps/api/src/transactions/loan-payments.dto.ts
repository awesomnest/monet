import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsDateString, IsOptional, IsString, IsUUID, Matches, MaxLength } from 'class-validator';

const NON_NEGATIVE_MONEY = /^\d{1,12}([.,]\d{1,2})?$/;

export class RecordLoanPaymentDto {
  @ApiProperty({ format: 'uuid', description: 'Source BANK, CASH, or SAVINGS account in the same currency' })
  @IsUUID()
  fromAccountId!: string;

  @ApiProperty({ example: '2026-04-15' })
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  occurredOn!: string;

  @ApiProperty({ example: '450.00', description: 'Principal portion transferred to reduce the loan balance' })
  @Matches(NON_NEGATIVE_MONEY)
  principalAmount!: string;

  @ApiPropertyOptional({ example: '200.00', description: 'Optional interest and fees portion booked as an expense on the source account' })
  @IsOptional()
  @Matches(NON_NEGATIVE_MONEY)
  interestAmount?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'Optional expense category for the interest/fees portion' })
  @IsOptional()
  @IsUUID()
  categoryId?: string | null;

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  affectsBalance?: boolean;
}
