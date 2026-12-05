import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { Roles } from '../auth/auth.guard.js';
import { CurrentUser, type AuthUser } from '../auth/current-user.js';
import { ApproveRecurringOccurrenceDto, CreateRecurringRuleDto, UpdateRecurringRuleDto } from './recurring.dto.js';
import { RecurringService } from './recurring.service.js';

@Controller('recurring-rules')
@Roles('ADMIN', 'ADULT')
export class RecurringController {
  constructor(private readonly recurring: RecurringService) {}

  @Get()
  @ApiOperation({ summary: 'List scheduled recurring rules and pending bill occurrences' })
  list(@CurrentUser() actor: AuthUser) {
    return this.recurring.list(actor.id);
  }

  @Post()
  @ApiOperation({ summary: 'Create a scheduled recurring transaction or loan-payment rule' })
  create(@Body() dto: CreateRecurringRuleDto, @CurrentUser() actor: AuthUser) {
    return this.recurring.create(dto, actor.id);
  }

  @Put(':id')
  @ApiOperation({ summary: 'Update a scheduled recurring rule' })
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateRecurringRuleDto,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.recurring.update(id, dto, actor.id);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Delete a scheduled recurring rule' })
  remove(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: AuthUser) {
    return this.recurring.remove(id, actor.id);
  }

  @Post(':id/run-now')
  @HttpCode(200)
  @ApiOperation({ summary: 'Book the next scheduled occurrence immediately' })
  runNow(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: AuthUser) {
    return this.recurring.runNow(id, actor.id);
  }

  @Post('occurrences/:id/approve')
  @HttpCode(200)
  @ApiOperation({ summary: 'Approve and book a pending recurring occurrence' })
  approve(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ApproveRecurringOccurrenceDto,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.recurring.approveOccurrence(id, dto, actor.id);
  }

  @Post('occurrences/:id/skip')
  @HttpCode(200)
  @ApiOperation({ summary: 'Skip a pending recurring occurrence' })
  skip(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: AuthUser) {
    return this.recurring.skipOccurrence(id, actor.id);
  }
}
