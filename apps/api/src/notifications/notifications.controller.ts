import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser, type AuthUser } from '../auth/current-user.js';
import {
  NotificationListQueryDto,
  RegisterPushSubscriptionDto,
  UnsubscribePushEndpointDto,
  UpdateNotificationPreferencesDto,
} from './notifications.dto.js';
import { NotificationsService } from './notifications.service.js';

@ApiTags('notifications')
@ApiBearerAuth()
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get('vapid-public-key')
  vapidPublicKey() {
    return this.notifications.getVapidPublicKey();
  }

  @Get('preferences')
  getPreferences(@CurrentUser() actor: AuthUser) {
    return this.notifications.getPreferences(actor.id);
  }

  @Put('preferences')
  updatePreferences(
    @Body() dto: UpdateNotificationPreferencesDto,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.notifications.updatePreferences(actor.id, dto);
  }

  @Get('subscriptions')
  listSubscriptions(@CurrentUser() actor: AuthUser) {
    return this.notifications.listSubscriptions(actor.id);
  }

  @Post('subscriptions')
  registerSubscription(
    @Body() dto: RegisterPushSubscriptionDto,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.notifications.registerSubscription(actor.id, dto);
  }

  @Delete('subscriptions/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  removeSubscription(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.notifications.removeSubscription(actor.id, id);
  }

  @Post('subscriptions/unsubscribe')
  @HttpCode(HttpStatus.OK)
  unsubscribeByEndpoint(
    @Body() dto: UnsubscribePushEndpointDto,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.notifications.removeSubscriptionByEndpoint(actor.id, dto.endpoint);
  }

  @Post('test')
  @HttpCode(HttpStatus.OK)
  sendTest(@CurrentUser() actor: AuthUser) {
    return this.notifications.sendTest(actor.id);
  }

  @Get('unread-count')
  unreadCount(@CurrentUser() actor: AuthUser) {
    return this.notifications.unreadCount(actor.id);
  }

  @Get()
  list(@Query() query: NotificationListQueryDto, @CurrentUser() actor: AuthUser) {
    return this.notifications.list(actor.id, query);
  }

  @Post('read-all')
  @HttpCode(HttpStatus.OK)
  markAllRead(@CurrentUser() actor: AuthUser) {
    return this.notifications.markAllRead(actor.id);
  }

  @Post(':id/read')
  @HttpCode(HttpStatus.OK)
  markRead(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: AuthUser) {
    return this.notifications.markRead(actor.id, id);
  }
}
