import { Body, Controller, Get, Header, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { Roles } from '../auth/auth.guard.js';
import { type AuthUser, CurrentUser } from '../auth/current-user.js';
import { AccountQueryDto, BalancePreviewDto, CreateAccountDto, ReconcileBalanceDto, RecoverAccountDto, UpdateAccountDto } from './accounts.dto.js';
import { AccountsService } from './accounts.service.js';
import { CreateIncomeSourceDto, UpdateIncomeSourceDto } from './income-sources.dto.js';
import { IncomeSourcesService } from './income-sources.service.js';
import {
  CreatePaymentInstrumentDto,
  PaymentInstrumentQueryDto,
  UpdatePaymentInstrumentDto,
} from './payment-instruments.dto.js';
import { PaymentInstrumentsService } from './payment-instruments.service.js';

@Controller('accounts')
@Roles('ADMIN', 'ADULT')
export class AccountsController {
  constructor(
    private readonly accounts: AccountsService,
    private readonly incomeSources: IncomeSourcesService,
    private readonly paymentInstruments: PaymentInstrumentsService,
  ) {}

  @Get('payment-instruments')
  @Header('Cache-Control', 'no-store')
  allPaymentInstruments(@Query() query: PaymentInstrumentQueryDto, @CurrentUser() actor: AuthUser) {
    return this.paymentInstruments.listAccessible(query, actor.id);
  }

  @Get(':id/payment-instruments')
  @Header('Cache-Control', 'no-store')
  paymentInstrumentList(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: AuthUser) {
    return this.paymentInstruments.list(id.toLowerCase(), actor.id);
  }

  @Post(':id/payment-instruments')
  createPaymentInstrument(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreatePaymentInstrumentDto,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.paymentInstruments.create(id.toLowerCase(), dto, actor.id);
  }

  @Put(':id/payment-instruments/:instrumentId')
  updatePaymentInstrument(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('instrumentId', ParseUUIDPipe) instrumentId: string,
    @Body() dto: UpdatePaymentInstrumentDto,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.paymentInstruments.update(id.toLowerCase(), instrumentId.toLowerCase(), dto, actor.id);
  }

  @Get(':id/income-sources')
  @Header('Cache-Control', 'no-store')
  incomeSourceList(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: AuthUser) {
    return this.incomeSources.list(id.toLowerCase(), actor.id);
  }

  @Post(':id/income-sources')
  createIncomeSource(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateIncomeSourceDto, @CurrentUser() actor: AuthUser) {
    return this.incomeSources.create(id.toLowerCase(), dto, actor.id);
  }

  @Put(':id/income-sources/:sourceId')
  updateIncomeSource(@Param('id', ParseUUIDPipe) id: string, @Param('sourceId', ParseUUIDPipe) sourceId: string,
    @Body() dto: UpdateIncomeSourceDto, @CurrentUser() actor: AuthUser) {
    return this.incomeSources.update(id.toLowerCase(), sourceId.toLowerCase(), dto, actor.id);
  }

  @Get()
  list(@Query() q: AccountQueryDto, @CurrentUser() actor: AuthUser) {
    return this.accounts.list(q, actor.id);
  }

  @Get('transfer-destinations')
  transferDestinations(@CurrentUser() actor: AuthUser) {
    return this.accounts.transferDestinations(actor.id);
  }

  @Get('owner-options')
  ownerOptions() {
    return this.accounts.ownerOptions();
  }

  @Get('recovery')
  @Roles('ADMIN')
  recoveryQueue(@CurrentUser() actor: AuthUser) {
    return this.accounts.recoveryQueue(actor.id);
  }

  @Post(':id/recover')
  @Roles('ADMIN')
  recover(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RecoverAccountDto, @CurrentUser() actor: AuthUser) {
    return this.accounts.recover(id, dto, actor.id);
  }

  @Get(':id/balance-preview')
  previewBalance(@Param('id', ParseUUIDPipe) id: string, @Query() dto: BalancePreviewDto, @CurrentUser() actor: AuthUser) {
    return this.accounts.previewBalance(id, dto, actor.id);
  }

  @Post(':id/reconcile')
  reconcile(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ReconcileBalanceDto, @CurrentUser() actor: AuthUser) {
    return this.accounts.reconcile(id, dto, actor.id);
  }

  @Get(':id/adjustments')
  adjustments(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: AuthUser) {
    return this.accounts.adjustments(id, actor.id);
  }

  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: AuthUser) {
    return this.accounts.get(id, actor.id);
  }

  @Post()
  create(@Body() dto: CreateAccountDto, @CurrentUser() actor: AuthUser) {
    return this.accounts.create(dto, actor.id);
  }

  @Put(':id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateAccountDto, @CurrentUser() actor: AuthUser) {
    return this.accounts.update(id, dto, actor.id);
  }
}
