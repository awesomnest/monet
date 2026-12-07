import { Module } from '@nestjs/common';
import { CategoriesModule } from '../categories/categories.module.js';
import { EventsModule } from '../events/events.module.js';
import { ExchangeRatesModule } from '../exchange-rates/exchange-rates.module.js';
import { TagsModule } from '../tags/tags.module.js';
import { ExchangeRateQuotesController } from './exchange-rate-quotes.controller.js';
import { LoanPaymentsController } from './loan-payments.controller.js';
import { LoanPaymentsService } from './loan-payments.service.js';
import { StatementImportController } from './statement-import.controller.js';
import { StatementImportService } from './statement-import.service.js';
import { TransactionRulesController } from './transaction-rules.controller.js';
import { TransactionRulesService } from './transaction-rules.service.js';
import { TransactionsController } from './transactions.controller.js';
import { TransactionsService } from './transactions.service.js';

@Module({
  imports: [CategoriesModule, EventsModule, ExchangeRatesModule, TagsModule],
  controllers: [
    TransactionsController,
    ExchangeRateQuotesController,
    StatementImportController,
    LoanPaymentsController,
    TransactionRulesController,
  ],
  providers: [TransactionsService, StatementImportService, LoanPaymentsService, TransactionRulesService],
  exports: [LoanPaymentsService],
})
export class TransactionsModule {}
