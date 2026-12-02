import { Module, forwardRef } from '@nestjs/common';
import { CategoriesModule } from '../categories/categories.module.js';
import { ReceiptDraftService } from './receipt-draft.service.js';
import { ReceiptClassificationService } from './receipt-classification.service.js';
import { ProductsModule } from '../products/products.module.js';
import { EventsModule } from '../events/events.module.js';
import { TagsModule } from '../tags/tags.module.js';
import { EkasaClient } from './ekasa.client.js';
import { ReceiptBatchService } from './receipt-batch.service.js';
import { ReceiptsController } from './receipts.controller.js';
import { ReceiptImageSlot } from './receipt-image-slot.js';
import { ReceiptItemsController } from './receipt-items.controller.js';
import { ReceiptsService } from './receipts.service.js';
import { InboxModule } from '../inbox/inbox.module.js';

@Module({
  imports: [forwardRef(() => InboxModule), CategoriesModule, EventsModule, TagsModule, ProductsModule],
  controllers: [ReceiptsController, ReceiptItemsController],
  providers: [ReceiptClassificationService, ReceiptDraftService, ReceiptsService, ReceiptBatchService, EkasaClient, ReceiptImageSlot],
  exports: [EkasaClient, ReceiptsService, ReceiptBatchService, ReceiptDraftService],
})
export class ReceiptsModule {}
