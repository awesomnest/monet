import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { Roles } from '../auth/auth.guard.js';
import { type AuthUser, CurrentUser } from '../auth/current-user.js';
import { CreateBrandDto, UpdateBrandDto } from './products.dto.js';
import { BrandsService } from './brands.service.js';

@Controller('brands')
@Roles('ADMIN', 'ADULT')
export class BrandsController {
  constructor(private readonly brands: BrandsService) {}

  @Get()
  list() {
    return this.brands.list();
  }

  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.brands.get(id);
  }

  @Post()
  create(@Body() dto: CreateBrandDto, @CurrentUser() actor: AuthUser) {
    return this.brands.create(dto, actor.id);
  }

  @Put(':id')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateBrandDto,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.brands.update(id, dto, actor.id);
  }
}
