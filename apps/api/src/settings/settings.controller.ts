import { Body, Controller, Get, HttpCode, Post, Put, ServiceUnavailableException } from '@nestjs/common';
import { Roles } from '../auth/auth.guard.js';
import { CurrentUser, type AuthUser } from '../auth/current-user.js';
import { QueueService } from '../queues/queue.service.js';
import { TestAiConnectionDto, UpdatePriceWarningsDto, UpdateSettingsDto } from './settings.dto.js';
import { SettingsService } from './settings.service.js';

@Controller('settings')
@Roles('ADMIN')
export class SettingsController {
  constructor(
    private readonly settings: SettingsService,
    private readonly queues: QueueService,
  ) {}

  @Get()
  get() {
    return this.settings.get();
  }

  @Get('price-warnings')
  getPriceWarnings() {
    return this.settings.getPriceWarnings();
  }

  @Put('price-warnings')
  updatePriceWarnings(@Body() { updatedAt, ...settings }: UpdatePriceWarningsDto, @CurrentUser() user: AuthUser) {
    return this.settings.updatePriceWarnings(settings, updatedAt, user.id);
  }

  @Get('failed-jobs')
  async failedJobs() {
    try {
      return await this.queues.failedJobs();
    } catch {
      throw new ServiceUnavailableException({ error: 'SERVICE_UNAVAILABLE', message: 'Queues unavailable' });
    }
  }

  @Put()
  async update(@Body() dto: UpdateSettingsDto, @CurrentUser() user: AuthUser) {
    const settings = await this.settings.update(dto, user.id);
    if (settings.aiReady) void this.queues.dispatchAiSuggestions();
    return settings;
  }

  @Post('ai/test')
  @HttpCode(200)
  testAiConnection(@Body() dto: TestAiConnectionDto) {
    return this.settings.testAiConnection(dto);
  }

  @Post('ai/check-inbox')
  @HttpCode(200)
  checkInboxWithAi() {
    return this.queues.triggerAiInboxCheck();
  }
}
