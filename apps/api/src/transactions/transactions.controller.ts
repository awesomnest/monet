import { csvCell } from '../common/csv.js';
import { Body, Controller, Delete, Get, Header, Headers, HttpCode, Param, ParseUUIDPipe, Post, Put, Query, BadRequestException } from '@nestjs/common';
import { Roles } from '../auth/auth.guard.js';
import { type AuthUser, CurrentUser } from '../auth/current-user.js';
import { CreateTransactionTemplateDto, TransactionInputDto, TransactionQueryDto, UpdateTransactionDto } from './transactions.dto.js';
import { TransactionsService } from './transactions.service.js';

const KEY = /^[A-Za-z0-9_-]{8,100}$/;

@Controller('transactions')
@Roles('ADMIN', 'ADULT')
export class TransactionsController {
  constructor(private readonly transactions: TransactionsService) {}

  @Get()
  list(@Query() q: TransactionQueryDto, @CurrentUser() actor: AuthUser) {
    return this.transactions.list(q, actor.id);
  }

  @Get('templates')
  templates(@CurrentUser() actor: AuthUser) {
    return this.transactions.templates(actor.id);
  }

  @Post('templates')
  createTemplate(@Body() dto: CreateTransactionTemplateDto, @CurrentUser() actor: AuthUser) {
    return this.transactions.createTemplate(dto, actor.id);
  }

  @Delete('templates/:id')
  @HttpCode(204)
  deleteTemplate(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: AuthUser) {
    return this.transactions.deleteTemplate(id, actor.id);
  }

  @Get('export')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="monet-transactions.csv"')
  async export(@Query() query: TransactionQueryDto, @CurrentUser() actor: AuthUser) {
    return (await this.transactions.export(query, actor.id)).map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
  }

  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: AuthUser) {
    return this.transactions.get(id, actor.id);
  }

  @Post('income')
  income(@Body() dto: TransactionInputDto, @CurrentUser() u: AuthUser, @Headers('idempotency-key') key?: string) {
    return this.transactions.create('INCOME', dto, u.id, this.key(key));
  }

  @Post('expense')
  expense(@Body() dto: TransactionInputDto, @CurrentUser() u: AuthUser, @Headers('idempotency-key') key?: string) {
    return this.transactions.create('EXPENSE', dto, u.id, this.key(key));
  }

  @Post('transfer')
  transfer(@Body() dto: TransactionInputDto, @CurrentUser() u: AuthUser, @Headers('idempotency-key') key?: string) {
    return this.transactions.create('TRANSFER', dto, u.id, this.key(key));
  }

  @Put(':id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateTransactionDto, @CurrentUser() u: AuthUser) {
    return this.transactions.update(id, dto, u.id);
  }

  @Delete(':id')
  @HttpCode(204)
  remove(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) {
    return this.transactions.remove(id, u.id);
  }

  private key(raw?: string): string | undefined {
    if (raw === undefined) return undefined;
    if (!KEY.test(raw)) throw new BadRequestException();
    return raw;
  }
}
