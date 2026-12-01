import { Body, Controller, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { Roles } from '../auth/auth.guard.js';
import { type AuthUser, CurrentUser } from '../auth/current-user.js';
import { RecordLoanPaymentDto } from './loan-payments.dto.js';
import { LoanPaymentsService } from './loan-payments.service.js';

@Controller('accounts')
@Roles('ADMIN', 'ADULT')
export class LoanPaymentsController {
  constructor(private readonly loanPayments: LoanPaymentsService) {}

  @Post(':id/loan-payments')
  record(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RecordLoanPaymentDto,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.loanPayments.record(id.toLowerCase(), dto, actor.id);
  }
}
