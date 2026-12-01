import {
  Body,
  Controller,
  Delete,
  Get,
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
import { Roles } from '../auth/auth.guard.js';
import { type AuthUser, CurrentUser } from '../auth/current-user.js';
import {
  BatchCreateOffersDto,
  CreatePromotionalOfferDto,
  ListOffersQueryDto,
  SyncLeafletFeedDto,
  UpdatePromotionalOfferDto,
} from './leaflets.dto.js';
import { LeafletsService } from './leaflets.service.js';

@Controller('leaflets')
@Roles('ADMIN', 'ADULT')
export class LeafletsController {
  constructor(private readonly leaflets: LeafletsService) {}

  @Get('merchants')
  listMerchants() {
    return this.leaflets.listMerchants();
  }

  @Get('offers')
  listOffers(@Query() query: ListOffersQueryDto) {
    return this.leaflets.listOffers(query);
  }

  @Post('offers')
  createOffer(@Body() dto: CreatePromotionalOfferDto, @CurrentUser() actor: AuthUser) {
    return this.leaflets.createOffer(dto, actor.id);
  }

  @Post('offers/batch')
  batchCreateOffers(@Body() dto: BatchCreateOffersDto, @CurrentUser() actor: AuthUser) {
    return this.leaflets.batchCreateOffers(dto, actor.id);
  }

  @Put('offers/:id')
  updateOffer(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdatePromotionalOfferDto,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.leaflets.updateOffer(id, dto, actor.id);
  }

  @Delete('offers/:id')
  @HttpCode(204)
  deleteOffer(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: AuthUser) {
    return this.leaflets.deleteOffer(id, actor.id);
  }

  @Post('extract-preview')
  @HttpCode(200)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024 } }))
  extractPreview(@UploadedFile() file: { buffer?: Buffer; mimetype?: string; size?: number }) {
    return this.leaflets.extractPreviewFromImage(file);
  }

  @Post('sync')
  @Roles('ADMIN')
  sync(@Body() dto: SyncLeafletFeedDto, @CurrentUser() actor: AuthUser) {
    return this.leaflets.syncConfiguredFeed(dto, actor.id);
  }
}
