import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, HttpCode } from '@nestjs/common';
import { Roles } from '../auth/auth.guard.js';
import { type AuthUser, CurrentUser } from '../auth/current-user.js';
import { BulkDismissInboxDto, BulkResolveInboxDto, InboxQueryDto, ResolveInboxDto } from './inbox.dto.js';
import { InboxService } from './inbox.service.js';

@Controller('inbox')
@Roles('ADMIN', 'ADULT')
export class InboxController {
  constructor(private readonly inbox: InboxService) {}

  @Get()
  list(@Query() q: InboxQueryDto, @CurrentUser() actor: AuthUser) {
    return this.inbox.list(q, actor.id);
  }

  @Get('count')
  async count(@CurrentUser() actor: AuthUser) {
    return { total: await this.inbox.countOpen(actor.id) };
  }

  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: AuthUser) {
    return this.inbox.get(id, actor.id);
  }

  @Post(':id/resolve')
  @HttpCode(200)
  resolve(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ResolveInboxDto,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.inbox.resolve(id, dto, actor.id);
  }

  @Post(':id/dismiss')
  @HttpCode(200)
  dismiss(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: AuthUser) {
    return this.inbox.dismiss(id, actor.id);
  }

  @Post('bulk-resolve')
  bulkResolve(@Body() dto: BulkResolveInboxDto, @CurrentUser() actor: AuthUser) {
    return this.inbox.bulkResolve(dto, actor.id);
  }

  @Post('bulk-dismiss')
  bulkDismiss(@Body() dto: BulkDismissInboxDto, @CurrentUser() actor: AuthUser) {
    return this.inbox.bulkDismiss(dto, actor.id);
  }
}
