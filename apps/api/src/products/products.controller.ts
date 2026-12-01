import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { Roles } from '../auth/auth.guard.js';
import { type AuthUser, CurrentUser } from '../auth/current-user.js';
import { CreateProductDto, MergeProductsDto, PriceHistoryQueryDto, ProductQueryDto, UpdateProductDto } from './products.dto.js';
import { ProductsService } from './products.service.js';

@Controller('products')
@Roles('ADMIN', 'ADULT')
export class ProductsController {
  constructor(private readonly products: ProductsService) {}

  @Get()
  list(@Query() q: ProductQueryDto) {
    return this.products.list(q);
  }

  @Get(':id/merge-preview')
  mergePreview(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: AuthUser) {
    return this.products.mergePreview(id, actor.id);
  }

  @Get(':id/price-history')
  priceHistory(@Param('id', ParseUUIDPipe) id: string, @Query() query: PriceHistoryQueryDto, @CurrentUser() actor: AuthUser) {
    return this.products.priceHistory(id, query, actor.id);
  }

  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.products.get(id);
  }

  @Post()
  create(@Body() dto: CreateProductDto, @CurrentUser() actor: AuthUser) {
    return this.products.create(dto, actor.id);
  }

  @Put(':id')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateProductDto,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.products.update(id, dto, actor.id);
  }

  @Post(':id/merge')
  merge(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: MergeProductsDto,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.products.merge(id, dto.targetProductId, actor.id, dto.expectedReceiptItemCount);
  }
}
