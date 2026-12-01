import { HttpException, type CallHandler, type ExecutionContext } from '@nestjs/common';
import { lastValueFrom, of, Subject } from 'rxjs';
import { describe, expect, it } from 'vitest';
import { ReceiptImageSlot } from './receipt-image-slot.js';

const context = (request: object) =>
  ({ switchToHttp: () => ({ getRequest: () => request }) }) as unknown as ExecutionContext;

describe('ReceiptImageSlot', () => {
  it('lets one photo through at a time and answers 429 RECEIPT_IMAGE_BUSY to the second', async () => {
    const slot = new ReceiptImageSlot();
    const first = new Subject<string>();
    const running = slot.intercept(context({}), { handle: () => first } as CallHandler);
    const done = lastValueFrom(running);

    let thrown: unknown;
    try {
      slot.intercept(context({}), { handle: () => of('x') } as CallHandler);
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(HttpException);
    expect((thrown as HttpException).getStatus()).toBe(429);
    expect((thrown as HttpException).getResponse()).toMatchObject({ error: 'RECEIPT_IMAGE_BUSY' });

    first.next('ok');
    first.complete();
    await done;

    // The slot is free again once the first photo is finished.
    expect(await lastValueFrom(slot.intercept(context({}), { handle: () => of('again') } as CallHandler))).toBe('again');
  });

  it('frees the slot and drops the file bytes when the request fails', async () => {
    const slot = new ReceiptImageSlot();
    const request = { file: { buffer: Buffer.from('photo') } as { buffer?: Buffer } };
    const failing = new Subject<string>();
    const run = lastValueFrom(slot.intercept(context(request), { handle: () => failing } as CallHandler));
    failing.error(new Error('boom'));
    await expect(run).rejects.toThrow('boom');
    expect(request.file.buffer).toBeUndefined();
    expect(await lastValueFrom(slot.intercept(context({}), { handle: () => of('ok') } as CallHandler))).toBe('ok');
  });
});
