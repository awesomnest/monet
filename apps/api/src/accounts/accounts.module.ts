import { Global, Module } from '@nestjs/common';
import { AccountsController } from './accounts.controller.js';
import { AccountAccessService } from './account-access.service.js';
import { AccountsService } from './accounts.service.js';
import { IncomeSourcesService } from './income-sources.service.js';
import { PaymentInstrumentsService } from './payment-instruments.service.js';

@Global()
@Module({
  controllers: [AccountsController],
  providers: [AccountsService, AccountAccessService, IncomeSourcesService, PaymentInstrumentsService],
  exports: [AccountsService, AccountAccessService, IncomeSourcesService, PaymentInstrumentsService],
})
export class AccountsModule {}
