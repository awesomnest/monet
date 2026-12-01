import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { Roles } from '../auth/auth.guard.js';
import { type AuthUser, CurrentUser } from '../auth/current-user.js';
import { CreateProductVariantDto, UpdateProductVariantDto } from './products.dto.js';
import { ProductVariantsService } from './product-variants.service.js';

@Controller('product-variants')
@Roles('ADMIN', 'ADULT')
export class ProductVariantsController {
  constructor(private readonly variants: ProductVariantsService) {}

  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.variants.get(id);
  }

  @Post()
  create(@Body() dto: CreateProductVariantDto, @CurrentUser() actor: AuthUser) {
    return this.variants.create(dto, actor.id);
  }

  @Put(':id')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateProductVariantDto,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.variants.update(id, dto, actor.id);
  }
}
