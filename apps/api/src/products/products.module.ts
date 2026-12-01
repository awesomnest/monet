import { CatalogueSyncController } from './catalogue-sync/catalogue-sync.controller.js';
import { CatalogueSyncService } from './catalogue-sync/catalogue-sync.service.js';
import { CatalogueGit } from './catalogue-sync/catalogue-git.js';
import { Module } from '@nestjs/common';
import { CategoriesModule } from '../categories/categories.module.js';
import { BrandsController } from './brands.controller.js';
import { ProductsController } from './products.controller.js';
import { ProductVariantsController } from './product-variants.controller.js';
import { ItemMappingsController } from './item-mappings.controller.js';
import { BrandsService } from './brands.service.js';
import { ProductsService } from './products.service.js';
import { ProductVariantsService } from './product-variants.service.js';
import { ItemMappingsService } from './item-mappings.service.js';

@Module({
  imports: [CategoriesModule],
  controllers: [
    BrandsController,
    CatalogueSyncController,
    ProductsController,
    ProductVariantsController,
    ItemMappingsController,
  ],
  providers: [
    BrandsService,
    CatalogueGit,
    CatalogueSyncService,
    ProductsService,
    ProductVariantsService,
    ItemMappingsService,
  ],
  exports: [
    BrandsService,
    ProductsService,
    ProductVariantsService,
    ItemMappingsService,
  ],
})
export class ProductsModule {}
