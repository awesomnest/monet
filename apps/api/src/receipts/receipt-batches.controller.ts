import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
  UseInterceptors,
} from '@nestjs/common';
import { ApiBody, ApiConsumes, ApiQuery } from '@nestjs/swagger';
import { Roles } from '../auth/auth.guard.js';
import { type AuthUser, CurrentUser } from '../auth/current-user.js';
import { QueueService } from '../queues/queue.service.js';
import {
  type BatchUploadRequest,
  ReceiptBatchUpload,
} from './receipt-batch-upload.js';
import { AppendReceiptDraftDto, BatchBalanceImpactDto, BatchInspectionDto, CreateReceiptDraftDto } from './receipt-draft.dto.js';
import { ReceiptDraftService } from './receipt-draft.service.js';
import { ReceiptBatchService } from './receipt-batch.service.js';
import { ReceiptImageSlot } from './receipt-image-slot.js';
import {
  ImportReceiptBatchDto,
  ImportReceiptImageDto,
} from './receipts.dto.js';

@Controller('receipts/batch')
@Roles('ADMIN', 'ADULT')
export class ReceiptBatchesController {
  constructor(
    private readonly batches: ReceiptBatchService,
    private readonly drafts: ReceiptDraftService,
    private readonly queues: QueueService,
  ) {}

  @Post('inspect')
  @HttpCode(HttpStatus.OK)
  inspect(@Body() dto: BatchInspectionDto) {
    return this.drafts.inspect(dto.codes);
  }

  @Post('drafts')
  startDraft(@Body() dto: CreateReceiptDraftDto, @CurrentUser() user: AuthUser) {
    return this.drafts.start(dto, user.id);
  }

  @Put(':jobId/positions')
  append(
    @Param('jobId', ParseUUIDPipe) jobId: string,
    @Body() dto: AppendReceiptDraftDto, @CurrentUser() user: AuthUser,
  ) {
    return this.drafts.append(jobId, dto, user.id);
  }

  @Post(':jobId/finalize')
  @HttpCode(HttpStatus.ACCEPTED)
  async finalize(@Param('jobId', ParseUUIDPipe) jobId: string, @CurrentUser() user: AuthUser) {
    const { itemIds, ...confirmation } = await this.drafts.finalize(jobId, user.id);
    void this.queues.enqueueBatchItems(itemIds).catch(() => undefined);
    return confirmation;
  }

  @Put(':jobId/balance-impact')
  changeImpact(
    @Param('jobId', ParseUUIDPipe) jobId: string,
    @Body() dto: BatchBalanceImpactDto, @CurrentUser() user: AuthUser,
  ) {
    return this.drafts.changeImpact(jobId, dto.affectsBalance, user.id);
  }

  @Post('start')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiBody({
    schema: {
      type: 'object',
      required: ['accountId'],
      properties: {
        accountId: { type: 'string', format: 'uuid' },
        beneficiaryId: { type: 'string', format: 'uuid' },
      },
    },
  })
  async start(
    @Body() payment: ImportReceiptBatchDto,
    @CurrentUser() user: AuthUser,
  ) {
    const { id } = await this.batches.create([], payment, user.id);
    return { jobId: id };
  }

  @Post()
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiQuery({
    name: 'jobId',
    required: false,
    schema: { type: 'string', format: 'uuid' },
    description: 'The job returned by POST /receipts/batch/start.',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['images'],
      properties: {
        accountId: {
          type: 'string',
          format: 'uuid',
          description: 'Required when jobId is omitted.',
        },
        beneficiaryId: {
          type: 'string',
          format: 'uuid',
          description: 'Optional when jobId is omitted.',
        },
        images: {
          type: 'array',
          minItems: 1,
          maxItems: 100,
          items: { type: 'string', format: 'binary' },
        },
      },
    },
  })
  @UseInterceptors(ReceiptImageSlot, ReceiptBatchUpload)
  async create(
    @Req() request: BatchUploadRequest,
    @Body() payment: ImportReceiptImageDto,
    @Query('jobId', new ParseUUIDPipe({ optional: true }))
    jobId: string | undefined,
    @Query('position') position: string | undefined,
    @CurrentUser() user: AuthUser,
  ) {
    let result: { id: string; itemIds: string[] };
    if (jobId) {
      if (payment.accountId || payment.beneficiaryId || payment.affectsBalance !== undefined)
        throw new BadRequestException();
      if (position !== undefined) {
        if (!/^\d{1,4}$/.test(position) || request.receiptPhotos.length !== 1) throw new BadRequestException();
        return this.drafts.storePhoto(jobId, Number(position), request.receiptPhotos[0]!, user.id);
      }
      result = await this.batches.upload(jobId, request.receiptPhotos, user.id);
    } else {
      if (position !== undefined || !payment.accountId) throw new BadRequestException();
      result = await this.batches.create(
        request.receiptPhotos,
        { accountId: payment.accountId, beneficiaryId: payment.beneficiaryId, affectsBalance: payment.affectsBalance },
        user.id,
      );
    }
    // A Redis outage leaves the saved items eligible for the queue's recovery pass.
    void this.queues.enqueueBatchItems(result.itemIds).catch(() => undefined);
    return { jobId: result.id };
  }

  @Get('history')
  history(@CurrentUser() user: AuthUser) {
    return this.batches.history(user.id);
  }

  @Get(':jobId')
  get(
    @Param('jobId', ParseUUIDPipe) jobId: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.batches.get(jobId, user.id);
  }
}
