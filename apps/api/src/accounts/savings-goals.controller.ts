import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { Roles } from '../auth/auth.guard.js';
import { CurrentUser, type AuthUser } from '../auth/current-user.js';
import { AllocateSavingsGoalDto, CreateSavingsGoalDto, UpdateSavingsGoalDto } from './savings-goals.dto.js';
import { SavingsGoalsService } from './savings-goals.service.js';

@Controller('savings-goals')
@Roles('ADMIN', 'ADULT')
export class SavingsGoalsController {
  constructor(private readonly goals: SavingsGoalsService) {}

  @Get()
  @ApiOperation({ summary: 'List active virtual savings goals and per-account allocation summaries' })
  list(@CurrentUser() actor: AuthUser) {
    return this.goals.list(actor.id);
  }

  @Post()
  @ApiOperation({ summary: 'Create a virtual savings goal / sinking fund envelope' })
  create(@Body() dto: CreateSavingsGoalDto, @CurrentUser() actor: AuthUser) {
    return this.goals.create(dto, actor.id);
  }

  @Put(':id')
  @ApiOperation({ summary: 'Update a savings goal' })
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateSavingsGoalDto,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.goals.update(id, dto, actor.id);
  }

  @Post(':id/allocate')
  @HttpCode(200)
  @ApiOperation({ summary: 'Adjust or set the virtual allocated amount for a savings goal' })
  allocate(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AllocateSavingsGoalDto,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.goals.allocate(id, dto, actor.id);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Archive a savings goal' })
  archive(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: AuthUser) {
    return this.goals.archive(id, actor.id);
  }
}
