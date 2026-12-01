import {
  IsBoolean,
  IsDateString,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  ValidateIf,
} from 'class-validator';
import type { BudgetCadence } from '../generated/prisma/enums.js';
import { BUDGET_CADENCES } from './budget-periods.js';

const CALENDAR_MONTH = /^(?!0000)\d{4}-(?:0[1-9]|1[0-2])$/;

export const BUDGET_UPDATE_SCOPES = ['IN_PLACE', 'FORWARD', 'THIS_PERIOD'] as const;
export type BudgetUpdateScope = (typeof BUDGET_UPDATE_SCOPES)[number];

export const BUDGET_DELETE_SCOPES = ['ALL', 'FORWARD'] as const;
export type BudgetDeleteScope = (typeof BUDGET_DELETE_SCOPES)[number];

export class BudgetQueryDto {
  @IsOptional()
  @IsIn(BUDGET_CADENCES)
  cadence?: BudgetCadence;

  @IsOptional()
  @IsString()
  period?: string;

  @IsOptional()
  @Matches(CALENDAR_MONTH)
  month?: string;
}

export class CreateBudgetDto {
  @IsOptional()
  @IsIn(BUDGET_CADENCES)
  cadence?: BudgetCadence;

  @IsOptional()
  @IsString()
  period?: string;

  @IsOptional()
  @Matches(CALENDAR_MONTH)
  month?: string;

  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsUUID()
  categoryId?: string | null;

  @IsString()
  limitEur!: string;

  @IsOptional()
  @IsBoolean()
  isRecurring?: boolean;

  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  endsPeriod?: string | null;
}

export class BudgetVersionDto {
  @IsDateString({ strict: true })
  updatedAt!: string;
}

export class UpdateBudgetDto extends BudgetVersionDto {
  @IsString()
  limitEur!: string;

  @IsOptional()
  @IsIn(BUDGET_UPDATE_SCOPES)
  scope?: BudgetUpdateScope;

  @IsOptional()
  @IsString()
  period?: string;

  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  endsPeriod?: string | null;
}

export class DeleteBudgetQueryDto extends BudgetVersionDto {
  @IsOptional()
  @IsIn(BUDGET_DELETE_SCOPES)
  scope?: BudgetDeleteScope;

  @IsOptional()
  @IsString()
  period?: string;
}
