import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { Roles } from '../auth/auth.guard.js';
import { type AuthUser, CurrentUser } from '../auth/current-user.js';
import { CategoryQueryDto, CreateCategoryDto, MergeCategoriesDto, UpdateCategoryDto } from './categories.dto.js';
import { CategoriesService } from './categories.service.js';

@Controller('categories')
@Roles('ADMIN', 'ADULT')
export class CategoriesController {
  constructor(private readonly categories: CategoriesService) {}

  @Get()
  list(@Query() query: CategoryQueryDto) {
    return this.categories.list(query.includeDeleted === 'true');
  }

  @Get(':id/merge-preview')
  mergePreview(@Param('id', ParseUUIDPipe) id: string) {
    return this.categories.mergePreview(id);
  }

  @Post()
  create(@Body() dto: CreateCategoryDto, @CurrentUser() user: AuthUser) {
    return this.categories.create(dto, user.id);
  }

  @Put(':id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateCategoryDto, @CurrentUser() user: AuthUser) {
    return this.categories.update(id, dto, user.id);
  }

  @Post(':id/merge')
  @HttpCode(200)
  merge(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: MergeCategoriesDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.categories.merge(id, dto.targetCategoryId, user.id);
  }

  @Delete(':id')
  @HttpCode(204)
  remove(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.categories.remove(id, user.id);
  }
}
