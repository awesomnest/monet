import { Controller, Get, Query } from '@nestjs/common';
import { CurrentUser, type AuthUser } from '../auth/current-user.js';
import { Roles } from '../auth/auth.guard.js';
import { ExchangeRateQueryDto } from './transactions.dto.js';
import { TransactionsService } from './transactions.service.js';

@Controller('exchange-rates')
@Roles('ADMIN', 'ADULT')
export class ExchangeRateQuotesController {
  constructor(private readonly transactions: TransactionsService) {}

  @Get()
  quote(@Query() query: ExchangeRateQueryDto, @CurrentUser() actor: AuthUser) {
    return this.transactions.quoteEcbRate(query, actor.id);
  }
}
