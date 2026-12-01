import { type ArgumentsHost, Catch, type ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import type { Response } from 'express';

const CODES: Record<number, string> = {
  400: 'VALIDATION_FAILED',
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  413: 'PAYLOAD_TOO_LARGE',
  415: 'UNSUPPORTED_MEDIA_TYPE',
  429: 'RATE_LIMITED',
};

const MESSAGES: Record<number, string> = {
  400: 'Invalid request',
  401: 'Authentication required',
  403: 'Access denied',
  404: 'Not found',
  409: 'Conflict',
  413: 'File too large',
  415: 'Unsupported file type',
  429: 'Too many requests',
};

/**
 * Standard error body: { error, message } with generic text (plan section 26).
 * Details and stack traces go to the server log only.
 */
@Catch()
export class ErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger('Http');

  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const raw = exception.getResponse();
      const custom = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
      // Our own services may set { error, message, ... } themselves (for example RATE_LIMITED, /ready).
      if (typeof custom.error === 'string' && /^[A-Z_]+$/.test(custom.error)) {
        res.status(status).json(custom);
        return;
      }
      if (status >= 500) this.logger.error(`HTTP ${status}`, exception.stack);
      res.status(status).json({
        error: CODES[status] ?? 'ERROR',
        message: MESSAGES[status] ?? 'Request failed',
      });
      return;
    }

    this.logger.error('Unhandled error', exception instanceof Error ? exception.stack : undefined);
    res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Something went wrong' });
  }
}
