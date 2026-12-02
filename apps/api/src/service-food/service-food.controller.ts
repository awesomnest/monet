import { Controller, Get, Header, Query } from '@nestjs/common';
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { FoodRead } from '../auth/auth.guard.js';
import {
  FOOD_DEFAULT_PAGE_SIZE,
  FOOD_MAX_PAGE_SIZE,
  FoodFeedService,
} from './food-feed.service.js';
import { FoodPricesService } from './food-prices.service.js';
import {
  capabilitiesSchema,
  cataloguePageSchema,
  FoodPageQuery,
  FoodPricesQuery,
  offersPageSchema,
  pricesPageSchema,
  purchasesPageSchema,
} from './service-food.dto.js';

const capabilities = ['catalogue', 'purchases', 'prices', 'offers'] as const;

@Controller('service/food')
@ApiTags('Food service')
@FoodRead()
export class ServiceFoodController {
  constructor(
    private readonly feeds: FoodFeedService,
    private readonly priceObservations: FoodPricesService,
  ) {}

  @Get('capabilities')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ schema: capabilitiesSchema })
  capabilities() {
    return {
      contractVersion: 1,
      enabledCapabilities: capabilities,
      pageLimits: { default: FOOD_DEFAULT_PAGE_SIZE, max: FOOD_MAX_PAGE_SIZE },
    };
  }

  @Get('catalogue')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ schema: cataloguePageSchema })
  catalogue(@Query() { cursor, pageSize }: FoodPageQuery) {
    return this.feeds.page('catalogue', cursor, pageSize);
  }

  @Get('purchases')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ schema: purchasesPageSchema })
  purchases(@Query() { cursor, pageSize }: FoodPageQuery) {
    return this.feeds.page('purchases', cursor, pageSize);
  }

  @Get('prices')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ schema: pricesPageSchema })
  prices(@Query() { productId, cursor, pageSize }: FoodPricesQuery) {
    return this.priceObservations.page(productId, cursor, pageSize);
  }

  @Get('offers')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ schema: offersPageSchema })
  offers(@Query() { cursor, pageSize }: FoodPageQuery) {
    return this.feeds.page('offers', cursor, pageSize);
  }
}
