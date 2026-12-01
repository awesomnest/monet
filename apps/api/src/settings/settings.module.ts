import { Module } from '@nestjs/common';
import { QueuesModule } from '../queues/queues.module.js';
import { SettingsController } from './settings.controller.js';
import { SettingsService } from './settings.service.js';

@Module({ imports: [QueuesModule], controllers: [SettingsController], providers: [SettingsService] })
export class SettingsModule {}
