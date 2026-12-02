import { Module } from '@nestjs/common';
import { FoodFeedService } from './food-feed.service.js';
import { FoodPricesService } from './food-prices.service.js';
import { ServiceFoodController } from './service-food.controller.js';

@Module({
  controllers: [ServiceFoodController],
  providers: [FoodFeedService, FoodPricesService],
})
export class ServiceFoodModule {}
