import { Module } from '@nestjs/common';
import { CategoriesModule } from '../categories/categories.module.js';
import { ExchangeRatesModule } from '../exchange-rates/exchange-rates.module.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { TransactionsModule } from '../transactions/transactions.module.js';
import { RecurringController } from './recurring.controller.js';
import { RecurringService } from './recurring.service.js';

@Module({
  imports: [CategoriesModule, ExchangeRatesModule, NotificationsModule, TransactionsModule],
  controllers: [RecurringController],
  providers: [RecurringService],
  exports: [RecurringService],
})
export class RecurringModule {}
