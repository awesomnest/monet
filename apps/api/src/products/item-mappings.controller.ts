import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { Roles } from '../auth/auth.guard.js';
import { type AuthUser, CurrentUser } from '../auth/current-user.js';
import { CreateItemMappingDto, UpdateItemMappingDto } from './products.dto.js';
import { ItemMappingsService } from './item-mappings.service.js';

@Controller('item-mappings')
@Roles('ADMIN', 'ADULT')
export class ItemMappingsController {
  constructor(private readonly mappings: ItemMappingsService) {}

  @Get()
  list(
    @Query('merchantId') merchantId?: string,
    @Query('recent') recent?: string,
    @Query('limit') limit?: string,
  ) {
    const parsedLimit = limit && /^\d+$/.test(limit) ? Number(limit) : undefined;
    return this.mappings.list(merchantId, {
      recent: recent === '1' || recent === 'true',
      limit: parsedLimit,
    });
  }

  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.mappings.get(id);
  }

  @Post()
  create(@Body() dto: CreateItemMappingDto, @CurrentUser() actor: AuthUser) {
    return this.mappings.create(dto, actor.id);
  }

  @Put(':id')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateItemMappingDto,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.mappings.update(id, dto, actor.id);
  }

  @Delete(':id')
  delete(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: AuthUser) {
    return this.mappings.delete(id, actor.id);
  }
}
