import { Controller, Get, Header, HttpCode, Param, Post, StreamableFile } from '@nestjs/common';
import { Roles } from '../auth/auth.guard.js';
import { type AuthUser, CurrentUser } from '../auth/current-user.js';
import { QueueService } from '../queues/queue.service.js';
import { BackupsService } from './backups.service.js';

@Controller('backups')
@Roles('ADMIN')
export class BackupsController {
  constructor(private readonly backups: BackupsService, private readonly queues: QueueService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  list() {
    return this.backups.list();
  }

  @Post()
  @HttpCode(202)
  async create(@CurrentUser() actor: AuthUser) {
    const id = await this.backups.requestBackup(actor.id);
    await this.queues.enqueueBackup(id).catch(() => undefined); // The periodic dispatch retries a Redis outage.
    return { id };
  }

  @Get(':id/download')
  @Header('Cache-Control', 'no-store')
  async download(@Param('id') id: string) {
    const { stream, size, filename } = await this.backups.download(id);
    return new StreamableFile(stream, {
      type: 'application/octet-stream', disposition: `attachment; filename="${filename}"`, length: size,
    });
  }

  @Post(':id/restore')
  @HttpCode(202)
  async restore(@Param('id') id: string, @CurrentUser() actor: AuthUser) {
    const requestId = await this.backups.requestRestore(id, actor.id);
    await this.queues.enqueueRestore(id, requestId).catch(() => undefined);
    return { id };
  }
}
