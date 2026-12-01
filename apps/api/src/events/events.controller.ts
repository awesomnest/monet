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
  CreateEventDto,
  CreateNextOccurrenceDto,
  UpcomingEventsQueryDto,
  UpdateEventDto,
} from './events.dto.js';
import { EventsService } from './events.service.js';

@Controller('events')
@Roles('ADMIN', 'ADULT')
export class EventsController {
  constructor(private readonly events: EventsService) {}

  @Get()
  list(@CurrentUser() actor: AuthUser) {
    return this.events.list(actor.id);
  }

  @Get('options')
  options() {
    return this.events.options();
  }

  @Get('upcoming')
  upcoming(@Query() query: UpcomingEventsQueryDto, @CurrentUser() actor: AuthUser) {
    return this.events.upcoming(actor.id, query);
  }

  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: AuthUser) {
    return this.events.get(id, actor.id);
  }

  @Get(':id/historical-items')
  historicalItems(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: AuthUser) {
    return this.events.historicalItems(id, actor.id);
  }

  @Post()
  create(@Body() dto: CreateEventDto, @CurrentUser() actor: AuthUser) {
    return this.events.create(dto, actor.id);
  }

  @Post(':id/next-occurrence')
  createNextOccurrence(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateNextOccurrenceDto,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.events.createNextOccurrence(id, dto, actor.id);
  }

  @Put(':id')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateEventDto,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.events.update(id, dto, actor.id);
  }

  @Delete(':id')
  @HttpCode(204)
  remove(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.events.remove(id, actor.id);
  }
}
