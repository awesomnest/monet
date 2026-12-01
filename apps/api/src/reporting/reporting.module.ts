import { Module } from '@nestjs/common';
import { AccountsModule } from '../accounts/accounts.module.js';
import { BudgetsModule } from '../budgets/budgets.module.js';
import { CategoriesModule } from '../categories/categories.module.js';
import { ExchangeRatesModule } from '../exchange-rates/exchange-rates.module.js';
import { ReportingController } from './reporting.controller.js';
import { ReportingService } from './reporting.service.js';

@Module({
  imports: [AccountsModule, BudgetsModule, CategoriesModule, ExchangeRatesModule],
  controllers: [ReportingController],
  providers: [ReportingService],
})
export class ReportingModule {}
