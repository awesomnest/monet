import { Global, Module } from '@nestjs/common';
import { AccountsController } from './accounts.controller.js';
import { AccountAccessService } from './account-access.service.js';
import { AccountsService } from './accounts.service.js';
import { IncomeSourcesService } from './income-sources.service.js';
import { PaymentInstrumentsService } from './payment-instruments.service.js';
import { SavingsGoalsController } from './savings-goals.controller.js';
import { SavingsGoalsService } from './savings-goals.service.js';

@Global()
@Module({
  controllers: [AccountsController, SavingsGoalsController],
  providers: [AccountsService, AccountAccessService, IncomeSourcesService, PaymentInstrumentsService, SavingsGoalsService],
  exports: [AccountsService, AccountAccessService, IncomeSourcesService, PaymentInstrumentsService, SavingsGoalsService],
})
export class AccountsModule {}
