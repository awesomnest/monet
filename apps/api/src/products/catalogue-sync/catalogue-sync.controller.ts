import {
  BadRequestException, Body, Controller, Get, HttpCode, Post, UploadedFile, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Roles } from '../../auth/auth.guard.js';
import { CurrentUser, type AuthUser } from '../../auth/current-user.js';
import { CATALOGUE_MAX_BYTES } from './catalogue-document.js';
import { CataloguePreviewDto, ConfirmCatalogueDto, ShareCatalogueDto } from './catalogue-sync.dto.js';
import { CatalogueSyncService } from './catalogue-sync.service.js';

@Controller('catalogue-sync')
@Roles('ADMIN', 'ADULT')
export class CatalogueSyncController {
  constructor(private readonly catalogue: CatalogueSyncService) {}

  @Get('status')
  status() {
    return this.catalogue.status();
  }

  @Post('pull-preview')
  @HttpCode(200)
  pull(@CurrentUser() actor: AuthUser) {
    return this.catalogue.pullPreview(actor.id);
  }

  @Post('file-preview')
  @HttpCode(200)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: CATALOGUE_MAX_BYTES, files: 1, fields: 0 } }))
  file(@UploadedFile() file: { buffer: Buffer } | undefined, @CurrentUser() actor: AuthUser) {
    if (!file) throw new BadRequestException('FILE_REQUIRED');
    return this.catalogue.pullPreview(actor.id, file.buffer);
  }

  @Post('resolve-preview')
  @HttpCode(200)
  choices(@Body() dto: ConfirmCatalogueDto, @CurrentUser() actor: AuthUser) {
    return this.catalogue.refinePreview(dto, actor.id);
  }

  @Post('apply')
  @HttpCode(200)
  apply(@Body() dto: CataloguePreviewDto, @CurrentUser() actor: AuthUser) {
    return this.catalogue.apply(dto.previewId, actor.id);
  }

  @Post('share-preview')
  @HttpCode(200)
  share(@Body() dto: ShareCatalogueDto, @CurrentUser() actor: AuthUser) {
    return this.catalogue.sharePreview(actor.id, dto.fileOnly ?? false);
  }

  @Post('share-pr')
  @HttpCode(200)
  openPr(@Body() dto: CataloguePreviewDto, @CurrentUser() actor: AuthUser) {
    return this.catalogue.sharePr(dto.previewId, actor.id);
  }
}
