import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { Roles } from '../auth/auth.guard.js';
import { type AuthUser, CurrentUser } from '../auth/current-user.js';
import {
  BudgetQueryDto,
  CreateBudgetDto,
  DeleteBudgetQueryDto,
  UpdateBudgetDto,
} from './budgets.dto.js';
import { BudgetsService } from './budgets.service.js';

@Controller('budgets')
@Roles('ADMIN', 'ADULT')
export class BudgetsController {
  constructor(private readonly budgets: BudgetsService) {}

  @Get()
  list(@Query() query: BudgetQueryDto, @CurrentUser() actor: AuthUser) {
    return this.budgets.list(actor.id, query);
  }

  @Get('overview')
  overview(@CurrentUser() actor: AuthUser) {
    return this.budgets.overview(actor.id);
  }

  @Get('averages')
  averages(@CurrentUser() actor: AuthUser) {
    return this.budgets.averages(actor.id);
  }

  @Post()
  create(@Body() dto: CreateBudgetDto, @CurrentUser() actor: AuthUser) {
    return this.budgets.create(dto, actor.id);
  }

  @Put(':id')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateBudgetDto,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.budgets.update(id, dto, actor.id);
  }

  @Delete(':id')
  @HttpCode(204)
  remove(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: DeleteBudgetQueryDto,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.budgets.remove(id, query, actor.id);
  }
}
