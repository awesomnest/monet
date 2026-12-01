import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBody, ApiConsumes } from '@nestjs/swagger';
import { Roles } from '../auth/auth.guard.js';
import { type AuthUser, CurrentUser } from '../auth/current-user.js';
import { MAX_IMAGE_BYTES } from './image-qr.js';
import { ReceiptImageSlot } from './receipt-image-slot.js';
import {
  AllocateProportionalDiscountDto,
  ImportReceiptDto,
  ImportReceiptImageDto,
  ReceiptPaymentDto,
  ReceiptQueryDto,
  SetDiscountAllocationsDto,
} from './receipts.dto.js';
import { ReceiptsService } from './receipts.service.js';

const IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{8,100}$/;

/** The part of the multer file that is used. */
type UploadedPhoto = { buffer: Buffer; originalname: string };

/**
 * Who pays is the adult's business. A CHILD can upload but never names an account, and only gets back
 * enough to know how it went (EPIC-004, "CHILD uploads").
 */
function checkAccountField(u: AuthUser, { accountId, paymentInstrumentId, payerPersonId, affectsBalance }: ImportReceiptImageDto): void {
  if (u.role === 'CHILD' && (accountId != null || paymentInstrumentId != null || payerPersonId != null || affectsBalance != null)) {
    throw new BadRequestException();
  }
}

const forRole = <T extends { id: string; status: string; failureReason: string | null }>(u: AuthUser, receipt: T) =>
  u.role === 'CHILD' ? { id: receipt.id, status: receipt.status, failureReason: receipt.failureReason } : receipt;

@Controller('receipts')
@Roles('ADMIN', 'ADULT')
export class ReceiptsController {
  constructor(private readonly receipts: ReceiptsService) {}

  @Get()
  list(@Query() q: ReceiptQueryDto, @CurrentUser() actor: AuthUser) {
    return this.receipts.list(q, actor.id);
  }

  @Get('lookup-status')
  lookupStatus() {
    return this.receipts.lookupStatus();
  }

  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: AuthUser) {
    return this.receipts.get(id, actor.id);
  }

  @Post()
  @Roles('ADMIN', 'ADULT', 'CHILD')
  async import(
    @Body() dto: ImportReceiptDto,
    @CurrentUser() u: AuthUser,
    @Headers('idempotency-key') key?: string,
  ) {
    checkAccountField(u, dto);
    const idempotencyKey = this.parseKey(key);
    return forRole(u, await this.receipts.importOne(dto, u.id, { retryFailed: u.role !== 'CHILD', idempotencyKey }));
  }

  /** multer keeps the photo in memory when no storage is set. It is read, then dropped, and never written to disk. */
  @Post('image')
  @Roles('ADMIN', 'ADULT', 'CHILD')
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: {
        file: { type: 'string', format: 'binary' },
        // Available to ADMIN and ADULT.
        accountId: { type: 'string', format: 'uuid' },
        paymentInstrumentId: { type: 'string', format: 'uuid' },
        payerPersonId: { type: 'string', format: 'uuid' },
        beneficiaryId: { type: 'string', format: 'uuid' },
        affectsBalance: { type: 'boolean' },
      },
    },
  })
  @UseInterceptors(
    ReceiptImageSlot,
    FileInterceptor('file', { limits: { fileSize: MAX_IMAGE_BYTES, files: 1, fields: 6, fieldSize: 1024 } }),
  )
  async importImage(
    @UploadedFile() file: UploadedPhoto | undefined,
    @Body() dto: ImportReceiptImageDto,
    @CurrentUser() u: AuthUser,
    @Headers('idempotency-key') key?: string,
  ) {
    if (!file) throw new BadRequestException({ error: 'FILE_REQUIRED', message: 'Send the photo in the "file" field' });
    checkAccountField(u, dto);
    const idempotencyKey = this.parseKey(key);
    return forRole(u, await this.receipts.importImage(file, dto, u.id, { retryFailed: u.role !== 'CHILD', idempotencyKey }));
  }

  private parseKey(raw?: string): string | undefined {
    if (raw === undefined) return undefined;
    if (!IDEMPOTENCY_KEY.test(raw)) throw new BadRequestException();
    return raw;
  }

  @Put(':id/payment')
  payment(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ReceiptPaymentDto, @CurrentUser() u: AuthUser) {
    return this.receipts.correctPayment(id, dto, u.id);
  }

  @Post(':id/reprocess')
  @HttpCode(200)
  reprocess(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) {
    return this.receipts.reprocess(id, u.id);
  }

  @Put(':id/discounts/:discountItemId/allocations')
  setDiscountAllocations(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('discountItemId', ParseUUIDPipe) discountItemId: string,
    @Body() dto: SetDiscountAllocationsDto,
    @CurrentUser() u: AuthUser,
  ) {
    return this.receipts.setDiscountAllocations(id, discountItemId, dto, u.id);
  }

  @Post(':id/discounts/:discountItemId/allocate-proportional')
  @HttpCode(200)
  allocateDiscountProportionally(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('discountItemId', ParseUUIDPipe) discountItemId: string,
    @Body() dto: AllocateProportionalDiscountDto,
    @CurrentUser() u: AuthUser,
  ) {
    return this.receipts.allocateDiscountProportionally(id, discountItemId, dto, u.id);
  }

  @Delete(':id/discounts/:discountItemId/allocations')
  @HttpCode(200)
  clearDiscountAllocations(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('discountItemId', ParseUUIDPipe) discountItemId: string,
    @CurrentUser() u: AuthUser,
  ) {
    return this.receipts.clearDiscountAllocations(id, discountItemId, u.id);
  }
}
