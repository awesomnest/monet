import { Decimal } from 'decimal.js';
import { redact } from './audit.service.js';

describe('redact', () => {
  it('removes passwords, tokens, hashes and keys at any depth', () => {
    const out = redact({
      email: 'a@b.c',
      passwordHash: 'h',
      nested: { refreshToken: 't', apiKey: 'k', keep: 1 },
      list: [{ secret: 's', ok: true }],
    });
    expect(out).toEqual({ email: 'a@b.c', nested: { keep: 1 }, list: [{ ok: true }] });
  });

  it('serialises dates and returns undefined for empty input', () => {
    expect(redact(new Date('2026-01-02T03:04:05Z'))).toBe('2026-01-02T03:04:05.000Z');
    expect(redact(null)).toBeUndefined();
    expect(redact(undefined)).toBeUndefined();
  });

  it('serialises decimal amounts exactly, as strings', () => {
    expect(redact({ amount: new Decimal('12.50') })).toEqual({ amount: '12.5' });
  });
});
