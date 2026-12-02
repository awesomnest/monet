import { Module, forwardRef } from '@nestjs/common';
import { CategoriesModule } from '../categories/categories.module.js';
import { InboxController } from './inbox.controller.js';
import { InboxService } from './inbox.service.js';
import { ReceiptsModule } from '../receipts/receipts.module.js';
import { ProductsModule } from '../products/products.module.js';

@Module({
  imports: [forwardRef(() => ReceiptsModule), ProductsModule, CategoriesModule],
  controllers: [InboxController],
  providers: [InboxService],
  exports: [InboxService],
})
export class InboxModule {}
