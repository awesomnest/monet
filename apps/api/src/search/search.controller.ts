import { Body, Controller, Get, Header, Param, ParseUUIDPipe, Put, Query } from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { Roles } from '../auth/auth.guard.js';
import { CurrentUser, type AuthUser } from '../auth/current-user.js';
import { GlobalSearchQueryDto, UpdateReceiptItemWarrantyDto, WarrantyListQueryDto } from './search.dto.js';
import { SearchService } from './search.service.js';

@Controller()
@Roles('ADMIN', 'ADULT')
export class SearchController {
  constructor(private readonly searchService: SearchService) {}

  @Get('search')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Permission-scoped global household search across transactions, receipts, items, merchants, events, and tags' })
  search(@Query() query: GlobalSearchQueryDto, @CurrentUser() actor: AuthUser) {
    return this.searchService.search(query, actor.id);
  }

  @Get('warranties')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'List receipt items tracked in the Warranty Vault' })
  warranties(@Query() query: WarrantyListQueryDto, @CurrentUser() actor: AuthUser) {
    return this.searchService.listWarranties(query, actor.id);
  }

  @Put('receipt-items/:id/warranty')
  @ApiOperation({ summary: 'Set or clear warranty tracking fields on a receipt item' })
  updateWarranty(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateReceiptItemWarrantyDto,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.searchService.updateItemWarranty(id, dto, actor.id);
  }
}
