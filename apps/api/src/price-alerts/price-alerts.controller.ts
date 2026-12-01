import { Body, Controller, Delete, Get, Header, HttpCode, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { Roles } from '../auth/auth.guard.js';
import { CurrentUser, type AuthUser } from '../auth/current-user.js';
import {
  CreatePriceAlertRuleDto,
  PriceAlertRulesQueryDto,
  PriceAlertRuleVersionDto,
  PriceAlertTriggersQueryDto,
  UpdatePriceAlertRuleDto,
} from './price-alerts.dto.js';
import { PriceAlertsService } from './price-alerts.service.js';

@Controller('price-alerts')
@Roles('ADMIN', 'ADULT')
export class PriceAlertsController {
  constructor(private readonly alerts: PriceAlertsService) {}

  @Get('rules')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'List per-product and per-category price alert rules' })
  listRules(@Query() query: PriceAlertRulesQueryDto) {
    return this.alerts.listRules(query);
  }

  @Post('rules')
  @ApiOperation({ summary: 'Create a per-product or per-category price alert rule' })
  createRule(@Body() dto: CreatePriceAlertRuleDto, @CurrentUser() actor: AuthUser) {
    return this.alerts.createRule(dto, actor.id);
  }

  @Put('rules/:id')
  @ApiOperation({ summary: 'Update or pause/resume a price alert rule' })
  updateRule(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdatePriceAlertRuleDto,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.alerts.updateRule(id, dto, actor.id);
  }

  @Delete('rules/:id')
  @HttpCode(204)
  @ApiOperation({ summary: 'Soft-delete a price alert rule' })
  deleteRule(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() version: PriceAlertRuleVersionDto,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.alerts.deleteRule(id, version.updatedAt, actor.id);
  }

  @Get('triggers')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'List triggered price alerts scoped to readable receipts' })
  listTriggers(@Query() query: PriceAlertTriggersQueryDto, @CurrentUser() actor: AuthUser) {
    return this.alerts.listTriggers(query, actor.id);
  }
}
