import { Module } from '@nestjs/common';
import { PocketMoneyController } from './pocket-money.controller.js';
import { PocketMoneyService } from './pocket-money.service.js';

@Module({
  controllers: [PocketMoneyController],
  providers: [PocketMoneyService],
  exports: [PocketMoneyService],
})
export class PocketMoneyModule {}
