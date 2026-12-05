import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { Roles } from '../auth/auth.guard.js';
import { CurrentUser, type AuthUser } from '../auth/current-user.js';
import { CreateTransactionRuleDto, TestTransactionRulesDto, UpdateTransactionRuleDto } from './transaction-rules.dto.js';
import { TransactionRulesService } from './transaction-rules.service.js';

@Controller('transaction-rules')
@Roles('ADMIN', 'ADULT')
export class TransactionRulesController {
  constructor(private readonly rules: TransactionRulesService) {}

  @Get()
  @ApiOperation({ summary: 'List active transaction auto-categorization rules' })
  list(@CurrentUser() actor: AuthUser) {
    return this.rules.list(actor.id);
  }

  @Post()
  @ApiOperation({ summary: 'Create a transaction auto-categorization rule' })
  create(@Body() dto: CreateTransactionRuleDto, @CurrentUser() actor: AuthUser) {
    return this.rules.create(dto, actor.id);
  }

  @Put(':id')
  @ApiOperation({ summary: 'Update a transaction auto-categorization rule' })
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateTransactionRuleDto,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.rules.update(id, dto, actor.id);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Delete a transaction auto-categorization rule' })
  remove(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: AuthUser) {
    return this.rules.remove(id, actor.id);
  }

  @Post('test')
  @HttpCode(200)
  @ApiOperation({ summary: 'Test active auto-categorization rules against sample counterparty/description/IBAN' })
  test(@Body() dto: TestTransactionRulesDto, @CurrentUser() actor: AuthUser) {
    return this.rules.test(dto, actor.id);
  }
}
