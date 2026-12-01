import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { Roles } from '../auth/auth.guard.js';
import { type AuthUser, CurrentUser } from '../auth/current-user.js';
import { ClassificationPreviewDto, ClassifyReceiptItemDto } from './receipt-classification.dto.js';
import { ReceiptClassificationService } from './receipt-classification.service.js';
import { UpdateReceiptItemDto } from './receipts.dto.js';
import { ReceiptsService } from './receipts.service.js';

@Controller('receipt-items')
@Roles('ADMIN', 'ADULT')
export class ReceiptItemsController {
  constructor(
    private readonly receipts: ReceiptsService,
    private readonly classification: ReceiptClassificationService,
  ) {}

  @Get(':id/classification')
  preview(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: ClassificationPreviewDto,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.classification.preview(id, query.scope, query.history === 'true', actor.id);
  }

  @Get(':id/classification/suggestion')
  suggestion(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: AuthUser) {
    return this.classification.suggestion(id, actor.id);
  }

  @Post(':id/classification')
  classify(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ClassifyReceiptItemDto,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.classification.apply(id, dto, actor.id);
  }

  @Put(':id')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateReceiptItemDto,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.receipts.updateItem(id, dto, actor.id);
  }
}
