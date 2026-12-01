import { ConflictException, NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { AuditService } from '../audit/audit.service.js';
import type { PrismaService } from '../prisma/prisma.module.js';
import { UsersService } from './users.service.js';

describe('UsersService last-admin & session revocation invariants', () => {
  const adminId = '11111111-1111-4111-8111-111111111111';
  const actorId = '22222222-2222-4222-8222-222222222222';

  function makeService(tx: Record<string, unknown>) {
    const prisma = {
      $transaction: vi.fn(async (cb: (client: unknown) => Promise<unknown>) => cb(tx)),
    } as unknown as PrismaService;
    const audit = { record: vi.fn().mockResolvedValue(undefined) } as unknown as AuditService;
    return { service: new UsersService(prisma, audit), audit };
  }

  it('rejects demoting the sole remaining active ADMIN with 409 Conflict', async () => {
    const tx = {
      user: {
        findUnique: vi.fn().mockResolvedValue({ id: adminId, email: 'a@test.invalid', role: 'ADMIN', isActive: true, locale: 'sk', mustChangePassword: false }),
        count: vi.fn().mockResolvedValue(0),
        update: vi.fn(),
      },
      refreshToken: { updateMany: vi.fn() },
    };
    const { service } = makeService(tx);
    await expect(service.update(adminId, { role: 'ADULT' }, actorId)).rejects.toThrow(ConflictException);
    expect(tx.user.update).not.toHaveBeenCalled();
  });

  it('rejects deactivating the sole remaining active ADMIN with 409 Conflict', async () => {
    const tx = {
      user: {
        findUnique: vi.fn().mockResolvedValue({ id: adminId, email: 'a@test.invalid', role: 'ADMIN', isActive: true, locale: 'sk', mustChangePassword: false }),
        count: vi.fn().mockResolvedValue(0),
        update: vi.fn(),
      },
      refreshToken: { updateMany: vi.fn() },
    };
    const { service } = makeService(tx);
    await expect(service.update(adminId, { isActive: false }, actorId)).rejects.toThrow(ConflictException);
    expect(tx.user.update).not.toHaveBeenCalled();
  });

  it('allows demoting an ADMIN when another active ADMIN exists and revokes their refresh tokens', async () => {
    const updated = { id: adminId, email: 'a@test.invalid', role: 'ADULT', isActive: true, locale: 'sk', mustChangePassword: false };
    const tx = {
      user: {
        findUnique: vi.fn().mockResolvedValue({ ...updated, role: 'ADMIN' }),
        count: vi.fn().mockResolvedValue(1),
        update: vi.fn().mockResolvedValue(updated),
      },
      refreshToken: { updateMany: vi.fn().mockResolvedValue({ count: 2 }) },
    };
    const { service, audit } = makeService(tx);
    const res = await service.update(adminId, { role: 'ADULT' }, actorId);
    expect(res.role).toBe('ADULT');
    expect(tx.refreshToken.updateMany).toHaveBeenCalledTimes(1);
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'user.update', entityId: adminId }), tx);
  });

  it('throws 404 NotFoundException when updating a missing user', async () => {
    const tx = {
      user: { findUnique: vi.fn().mockResolvedValue(null) },
    };
    const { service } = makeService(tx);
    await expect(service.update(adminId, { locale: 'en' }, actorId)).rejects.toThrow(NotFoundException);
  });
});
