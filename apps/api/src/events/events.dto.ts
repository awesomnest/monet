import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsBooleanString,
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { CALENDAR_DATE } from '../common/calendar-date.js';
import { TagSelectionDto } from '../tags/tags.dto.js';

export const EVENT_RECURRENCES = ['NONE', 'MONTHLY', 'YEARLY'] as const;
export const EVENT_DATE_RULES = ['FIXED_DATE', 'EASTER'] as const;

export class CreateEventDto extends TagSelectionDto {
  @IsString() @Matches(/\S/) @MaxLength(100) name!: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string | null;
  @IsOptional() @IsString() @Matches(/^\d{1,12}([.,]\d{1,2})?$/) budget?:
    string | null;
  @IsOptional() @IsString() @Matches(CALENDAR_DATE) startDate?: string | null;
  @IsOptional() @IsString() @Matches(CALENDAR_DATE) endDate?: string | null;

  @IsOptional() @IsIn(EVENT_RECURRENCES) recurrence?: (typeof EVENT_RECURRENCES)[number];
  @IsOptional() @IsIn(EVENT_DATE_RULES) dateRule?: (typeof EVENT_DATE_RULES)[number];
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(12) recurrenceMonth?: number | null;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(31) recurrenceDay?: number | null;
  @IsOptional() @Type(() => Number) @IsInt() @Min(-60) @Max(60) easterOffsetDays?: number | null;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(180) leadDays?: number;
  @IsOptional() @IsUUID() seriesId?: string | null;
  @IsOptional() @Type(() => Number) @IsInt() @Min(2000) @Max(2100) occurrenceYear?: number | null;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(12) occurrenceMonth?: number | null;
}

export class UpdateEventDto extends CreateEventDto {
  @IsDateString() updatedAt!: string;
}

export class UpcomingEventsQueryDto {
  @IsOptional() @IsString() @Matches(CALENDAR_DATE) asOf?: string;
  @IsOptional() @IsBooleanString() includeAll?: string;
}

export class CreateNextOccurrenceDto {
  @IsOptional() @IsString() @Matches(/\S/) @MaxLength(100) name?: string;
  @IsOptional() @IsString() @Matches(/^\d{1,12}([.,]\d{1,2})?$/) budget?: string | null;
  @IsOptional() @IsString() @Matches(CALENDAR_DATE) startDate?: string | null;
  @IsOptional() @IsString() @Matches(CALENDAR_DATE) endDate?: string | null;
  @IsOptional() @IsString() @Matches(CALENDAR_DATE) asOf?: string;
  @IsOptional() @IsBoolean() cloneShoppingList?: boolean;
}
