import { Body, Controller, Get, Header, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { Roles } from '../auth/auth.guard.js';
import { CurrentUser, type AuthUser } from '../auth/current-user.js';
import { CreateChildGoalDto, TogglePocketMoneyAccountDto } from './pocket-money.dto.js';
import { PocketMoneyService } from './pocket-money.service.js';

@Controller('pocket-money')
export class PocketMoneyController {
  constructor(private readonly pocketMoney: PocketMoneyService) {}

  @Get('summary')
  @Roles('CHILD')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Read-only pocket-money summary, upcoming allowances, and personal goals for a CHILD user' })
  summary(@CurrentUser() actor: AuthUser) {
    return this.pocketMoney.summaryForChild(actor.id);
  }

  @Post('goals')
  @Roles('CHILD')
  @ApiOperation({ summary: 'Create a personal savings goal on the child user’s own pocket-money account' })
  createGoal(@Body() dto: CreateChildGoalDto, @CurrentUser() actor: AuthUser) {
    return this.pocketMoney.createChildGoal(dto, actor.id);
  }

  @Put('accounts/:id')
  @Roles('ADMIN', 'ADULT')
  @ApiOperation({ summary: 'Enable or disable pocket-money mode on a CASH or SAVINGS account' })
  toggleAccount(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: TogglePocketMoneyAccountDto,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.pocketMoney.setPocketMoneyFlag(id, dto, actor.id);
  }
}
