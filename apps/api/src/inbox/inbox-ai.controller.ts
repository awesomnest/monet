import { Body, Controller, Get, HttpCode, Optional, Post } from '@nestjs/common';
import { AiCheckRealtimeService } from '../ai/ai-check-realtime.service.js';
import { Roles } from '../auth/auth.guard.js';
import { CurrentUser, type AuthUser } from '../auth/current-user.js';
import { QueueService } from '../queues/queue.service.js';
import { TriggerAiInboxCheckDto } from './inbox.dto.js';

@Controller('inbox')
@Roles('ADMIN', 'ADULT')
export class InboxAiController {
  constructor(
    private readonly queues: QueueService,
    @Optional() private readonly realtime?: AiCheckRealtimeService,
  ) {}

  @Post('ai-check')
  @HttpCode(200)
  checkInboxWithAi(@Body() dto?: TriggerAiInboxCheckDto) {
    return this.queues.triggerAiInboxCheck(Boolean(dto?.includeOpenSuggestions));
  }

  @Get('ai-check/status')
  status(@CurrentUser() actor: AuthUser) {
    return this.realtime?.snapshotForUser(actor.id);
  }
}
