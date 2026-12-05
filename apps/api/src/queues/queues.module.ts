import { Module } from '@nestjs/common';
import { AiCheckRealtimeService } from '../ai/ai-check-realtime.service.js';
import { AiCheckSocketService } from '../ai/ai-check-socket.service.js';
import { AiSuggestionsService } from '../ai/ai-suggestions.service.js';
import { BackupsController } from '../backup/backups.controller.js';
import { BackupsService } from '../backup/backups.service.js';
import { ExchangeRatesModule } from '../exchange-rates/exchange-rates.module.js';
import { InboxAiController } from '../inbox/inbox-ai.controller.js';
import { InboxModule } from '../inbox/inbox.module.js';
import { ReceiptBatchesController } from '../receipts/receipt-batches.controller.js';
import { ReceiptsModule } from '../receipts/receipts.module.js';
import { RecurringModule } from '../recurring/recurring.module.js';
import { QueueService } from './queue.service.js';

@Module({
  imports: [ReceiptsModule, InboxModule, ExchangeRatesModule, RecurringModule],
  controllers: [ReceiptBatchesController, BackupsController, InboxAiController],
  providers: [QueueService, BackupsService, AiSuggestionsService, AiCheckRealtimeService, AiCheckSocketService],
  exports: [QueueService, AiCheckRealtimeService],
})
export class QueuesModule {}
