import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { LeafletsController } from './leaflets.controller.js';
import { LeafletsService } from './leaflets.service.js';

@Module({
  imports: [AuditModule],
  controllers: [LeafletsController],
  providers: [LeafletsService],
  exports: [LeafletsService],
})
export class LeafletsModule {}
