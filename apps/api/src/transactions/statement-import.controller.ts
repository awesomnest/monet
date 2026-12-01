import { Body, Controller, HttpCode, Param, ParseUUIDPipe, Post, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBody, ApiConsumes } from '@nestjs/swagger';
import { Roles } from '../auth/auth.guard.js';
import { type AuthUser, CurrentUser } from '../auth/current-user.js';
import { MAX_STATEMENT_CSV_BYTES, STATEMENT_PRESETS } from './statement-csv.js';
import { CommitStatementDto, PreviewStatementDto } from './statement-import.dto.js';
import { StatementImportService } from './statement-import.service.js';

type UploadedCsv = { buffer?: Buffer; originalname?: string; size?: number };

@Controller('accounts')
@Roles('ADMIN', 'ADULT')
export class StatementImportController {
  constructor(private readonly statements: StatementImportService) {}

  @Post(':id/statement-imports/preview')
  @HttpCode(200)
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: {
        file: { type: 'string', format: 'binary' },
        preset: { type: 'string', enum: [...STATEMENT_PRESETS] },
        mapping: { type: 'string' },
      },
    },
  })
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: MAX_STATEMENT_CSV_BYTES, files: 1, fields: 4, fieldSize: 4096 },
    }),
  )
  preview(
    @Param('id', ParseUUIDPipe) id: string,
    @UploadedFile() file: UploadedCsv | undefined,
    @Body() dto: PreviewStatementDto,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.statements.preview(id.toLowerCase(), file, dto, actor.id);
  }

  @Post(':id/statement-imports/commit')
  commit(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CommitStatementDto,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.statements.commit(id.toLowerCase(), dto, actor.id);
  }
}
