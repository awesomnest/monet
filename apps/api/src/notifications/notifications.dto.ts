import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUrl,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

const HHMM_REGEX = /^([01]\d|2[0-3]):[0-5]\d$/;

export class UpdateNotificationPreferencesDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  privacyMode?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  budgetWarning?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  budgetExceeded?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  priceAlerts?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  leafletDeals?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  backupFailures?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  receiptInbox?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  shoppingAtShop?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  billReminders?: boolean;

  @ApiPropertyOptional({ nullable: true, example: '22:00' })
  @IsOptional()
  @IsString()
  @Matches(HHMM_REGEX)
  quietHoursStart?: string | null;

  @ApiPropertyOptional({ nullable: true, example: '07:00' })
  @IsOptional()
  @IsString()
  @Matches(HHMM_REGEX)
  quietHoursEnd?: string | null;
}

export class PushSubscriptionKeysDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  p256dh!: string;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  auth!: string;
}

export class RegisterPushSubscriptionDto {
  @ApiProperty({ example: 'https://fcm.googleapis.com/fcm/send/example' })
  @IsString()
  @IsUrl({ protocols: ['https'], require_protocol: true, require_tld: false })
  @MaxLength(1000)
  endpoint!: string;

  @ApiProperty({ type: PushSubscriptionKeysDto })
  @ValidateNested()
  @Type(() => PushSubscriptionKeysDto)
  keys!: PushSubscriptionKeysDto;

  @ApiPropertyOptional({ maxLength: 120 })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  deviceLabel?: string;
}

export class UnsubscribePushEndpointDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  endpoint!: string;
}

export class NotificationListQueryDto {
  @ApiPropertyOptional({ default: 30, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional({ enum: ['true', 'false'] })
  @IsOptional()
  @IsIn(['true', 'false'])
  unreadOnly?: 'true' | 'false';
}
