import { Global, Module } from '@nestjs/common';
import { AccountsModule } from '../accounts/accounts.module.js';
import { NotificationsController } from './notifications.controller.js';
import { NotificationsService } from './notifications.service.js';
import { VapidKeysService } from './vapid-keys.service.js';
import { WebPushService } from './web-push.service.js';

@Global()
@Module({
  imports: [AccountsModule],
  controllers: [NotificationsController],
  providers: [VapidKeysService, WebPushService, NotificationsService],
  exports: [NotificationsService, VapidKeysService, WebPushService],
})
export class NotificationsModule {}
