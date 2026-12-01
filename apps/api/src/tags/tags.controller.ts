import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseEnumPipe,
  ParseUUIDPipe,
  Post,
  Put,
} from '@nestjs/common';
import { Roles } from '../auth/auth.guard.js';
import { type AuthUser, CurrentUser } from '../auth/current-user.js';
import { TagEntityType } from '../generated/prisma/enums.js';
import {
  CreateTagDto,
  UpdateTagAssignmentsDto,
  UpdateTagDto,
} from './tags.dto.js';
import { TagsService } from './tags.service.js';

@Controller('tags')
@Roles('ADMIN', 'ADULT')
export class TagsController {
  constructor(private readonly tags: TagsService) {}

  @Get()
  list() {
    return this.tags.list();
  }

  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.tags.get(id);
  }

  @Post()
  create(@Body() dto: CreateTagDto, @CurrentUser() actor: AuthUser) {
    return this.tags.create(dto, actor.id);
  }

  @Put(':id')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateTagDto,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.tags.update(id, dto, actor.id);
  }

  @Delete(':id')
  @HttpCode(204)
  remove(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.tags.remove(id, actor.id);
  }

  @Put('assignments/:entityType/:entityId')
  updateAssignments(
    @Param('entityType', new ParseEnumPipe(TagEntityType))
    entityType: TagEntityType,
    @Param('entityId', ParseUUIDPipe) entityId: string,
    @Body() dto: UpdateTagAssignmentsDto,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.tags.updateAssignments(entityType, entityId, dto, actor.id);
  }
}
