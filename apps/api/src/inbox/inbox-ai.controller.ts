import { Controller, HttpCode, Post } from '@nestjs/common';
import { Roles } from '../auth/auth.guard.js';
import { QueueService } from '../queues/queue.service.js';

@Controller('inbox')
@Roles('ADMIN', 'ADULT')
export class InboxAiController {
  constructor(private readonly queues: QueueService) {}

  @Post('ai-check')
  @HttpCode(200)
  checkInboxWithAi() {
    return this.queues.triggerAiInboxCheck();
  }
}
