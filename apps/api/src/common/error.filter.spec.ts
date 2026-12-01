import { BadRequestException, ForbiddenException, HttpException } from '@nestjs/common';
import { ErrorFilter } from './error.filter.js';

function run(exception: unknown) {
  let status = 0;
  let body: unknown;
  const res = { status: (s: number) => ({ json: (b: unknown) => ((status = s), (body = b)) }) };
  const host = { switchToHttp: () => ({ getResponse: () => res }) };
  new ErrorFilter().catch(exception, host as never);
  return { status, body };
}

describe('ErrorFilter', () => {
  it('hides details of validation errors behind a generic message', () => {
    const { status, body } = run(new BadRequestException(['email must be an email', 'secret detail']));
    expect(status).toBe(400);
    expect(body).toEqual({ error: 'VALIDATION_FAILED', message: 'Invalid request' });
  });

  it('maps 403 to FORBIDDEN', () => {
    expect(run(new ForbiddenException()).body).toEqual({ error: 'FORBIDDEN', message: 'Access denied' });
  });

  it('returns a generic 500 and never the error text for unknown errors', () => {
    const { status, body } = run(new Error('connection string postgres://user:pw@host'));
    expect(status).toBe(500);
    expect(JSON.stringify(body)).not.toContain('postgres');
  });

  it('passes through coded errors that our own services raise', () => {
    const { status, body } = run(
      new HttpException({ error: 'RATE_LIMITED', message: 'Too many attempts. Try again later.', retryAfterSeconds: 5 }, 429),
    );
    expect(status).toBe(429);
    expect(body).toMatchObject({ error: 'RATE_LIMITED', retryAfterSeconds: 5 });
  });
});
