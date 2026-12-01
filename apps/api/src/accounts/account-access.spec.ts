import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '../config/app-config.js';
import type { PrismaService } from '../prisma/prisma.module.js';
import {
  AccountAccessService,
  fullyReadableTransactions,
  readableReceipts,
  type AccountScope,
} from './account-access.service.js';

function makeService(prismaMock: Record<string, unknown> = {}) {
  const config = {
    get: (key: string) => {
      if (key === 'JWT_SECRET') return 'unit-test-jwt-secret-32-chars-minimum';
      return undefined;
    },
  } as unknown as AppConfig;
  return new AccountAccessService(prismaMock as unknown as PrismaService, config);
}

describe('AccountAccessService', () => {
  const actorA = '11111111-1111-4111-8111-111111111111';
  const actorB = '22222222-2222-4222-8222-222222222222';
  const accOwned = 'aaaa0000-0000-4000-8000-000000000001';
  const accWrite = 'aaaa0000-0000-4000-8000-000000000002';
  const accRead = 'aaaa0000-0000-4000-8000-000000000003';
  const accSee = 'aaaa0000-0000-4000-8000-000000000004';
  const accNone = 'aaaa0000-0000-4000-8000-000000000005';

  describe('scope()', () => {
    it('returns empty scope for CHILD or inactive users', async () => {
      const db = {
        user: { findFirst: vi.fn().mockResolvedValue(null) },
        account: { findMany: vi.fn() },
      };
      const service = makeService(db);
      const scope = await service.scope(actorA);
      expect(scope).toEqual({ see: [], read: [], write: [], owned: [] });
      expect(db.account.findMany).not.toHaveBeenCalled();
    });

    it('computes owned, see, read, and write sets across all 4 othersAccess levels and joint ownership', async () => {
      const db = {
        user: {
          findFirst: vi.fn().mockResolvedValue({
            person: { id: 'person-a', isActive: true },
          }),
        },
        account: {
          findMany: vi.fn().mockResolvedValue([
            // Owned account with othersAccess=NONE still grants full WRITE to owner
            { id: accOwned, othersAccess: 'NONE', owners: [{ personId: 'person-a' }] },
            // Non-owned accounts with each access level
            { id: accWrite, othersAccess: 'WRITE', owners: [] },
            { id: accRead, othersAccess: 'READ', owners: [] },
            { id: accSee, othersAccess: 'SEE', owners: [] },
            { id: accNone, othersAccess: 'NONE', owners: [] },
          ]),
        },
      };
      const service = makeService(db);
      const scope = await service.scope(actorA);

      expect(scope.owned).toEqual([accOwned]);
      expect(scope.write).toEqual([accOwned, accWrite]);
      expect(scope.read).toEqual([accOwned, accWrite, accRead]);
      expect(scope.see).toEqual([accOwned, accWrite, accRead, accSee]);
      expect(scope.see).not.toContain(accNone);
    });

    it('treats an active user with an inactive person as non-owner', async () => {
      const db = {
        user: {
          findFirst: vi.fn().mockResolvedValue({
            person: { id: 'person-inactive', isActive: false },
          }),
        },
        account: {
          findMany: vi.fn().mockResolvedValue([
            { id: accOwned, othersAccess: 'READ', owners: [{ personId: 'person-inactive' }] },
          ]),
        },
      };
      const service = makeService(db);
      const scope = await service.scope(actorA);
      expect(scope.owned).toEqual([]);
      expect(scope.read).toEqual([accOwned]);
      expect(scope.write).toEqual([]);
    });
  });

  describe('requireWrite() and requireRead()', () => {
    const scope: AccountScope = {
      owned: [accOwned],
      write: [accOwned, accWrite],
      read: [accOwned, accWrite, accRead],
      see: [accOwned, accWrite, accRead, accSee],
    };
    const service = makeService();

    it('allows null/undefined and case-insensitive matching IDs', () => {
      expect(() => service.requireWrite(scope, null)).not.toThrow();
      expect(() => service.requireWrite(scope, undefined)).not.toThrow();
      expect(() => service.requireWrite(scope, accWrite.toUpperCase())).not.toThrow();
      expect(() => service.requireRead(scope, accRead.toUpperCase())).not.toThrow();
    });

    it('throws ForbiddenException(ACCOUNT_WRITE_REQUIRED) when visible but not writable', () => {
      expect(() => service.requireWrite(scope, accRead)).toThrow(ForbiddenException);
      expect(() => service.requireWrite(scope, accSee)).toThrow(ForbiddenException);
    });

    it('throws NotFoundException when account is completely hidden (NONE)', () => {
      expect(() => service.requireWrite(scope, accNone)).toThrow(NotFoundException);
      expect(() => service.requireRead(scope, accNone)).toThrow(NotFoundException);
      expect(() => service.requireRead(scope, accSee)).toThrow(NotFoundException);
    });
  });

  describe('opaqueDestination() and destinationId()', () => {
    const scope: AccountScope = {
      owned: [],
      write: [accWrite],
      read: [accWrite, accRead],
      see: [accWrite, accRead, accSee],
    };
    const service = makeService();

    it('round-trips an opaque destination token for the same actor even when account is SEE-only', () => {
      const token = service.opaqueDestination(accSee, actorA);
      expect(token.startsWith('destination_')).toBe(true);
      expect(service.destinationId(token, actorA, scope)).toBe(accSee);
    });

    it('rejects opaque tokens bound to a different actor (AAD mismatch)', () => {
      const token = service.opaqueDestination(accSee, actorA);
      expect(() => service.destinationId(token, actorB, scope)).toThrow(NotFoundException);
    });

    it('rejects tampered or truncated opaque tokens', () => {
      const token = service.opaqueDestination(accSee, actorA);
      const body = token.slice('destination_'.length);
      const flipped = 'destination_' + (body[0] === 'A' ? 'B' : 'A') + body.slice(1);
      expect(() => service.destinationId(flipped, actorA, scope)).toThrow(NotFoundException);
      expect(() => service.destinationId('destination_short', actorA, scope)).toThrow(NotFoundException);
    });

    it('accepts plain readable UUIDs and rejects plain SEE-only/hidden UUIDs', () => {
      expect(service.destinationId(accRead.toUpperCase(), actorA, scope)).toBe(accRead);
      expect(() => service.destinationId(accSee, actorA, scope)).toThrow(NotFoundException);
      expect(() => service.destinationId(accNone, actorA, scope)).toThrow(NotFoundException);
    });
  });

  describe('helpers & lockAccounts()', () => {
    it('builds readableReceipts and fullyReadableTransactions predicates', () => {
      expect(readableReceipts([accRead])).toEqual({
        OR: [{ accountId: null }, { accountId: { in: [accRead] } }],
      });
      expect(fullyReadableTransactions([accRead])).toEqual({
        accountId: { in: [accRead] },
        OR: [{ toAccountId: null }, { toAccountId: { in: [accRead] } }],
      });
    });

    it('deduplicates and locks accounts in deterministic ascending UUID order', async () => {
      const locked: string[] = [];
      const db = {
        $queryRaw: vi.fn((_strings: TemplateStringsArray, id: string) => {
          locked.push(id);
          return Promise.resolve([]);
        }),
      };
      const service = makeService();
      await service.lockAccounts(db as never, [accWrite, null, accOwned, undefined, accWrite]);
      expect(locked).toEqual([accOwned, accWrite]);
    });
  });
});
