import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { AppConfig } from '../config/app-config.js';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.module.js';

export const eligibleOwner: Prisma.PersonWhereInput = {
  isActive: true, user: { isActive: true, role: { in: ['ADMIN', 'ADULT'] } },
};

export interface AccountScope {
  see: string[];
  read: string[];
  write: string[];
  owned: string[];
}

export const readableReceipts = (ids: string[]) => ({
  OR: [{ accountId: null }, { accountId: { in: ids } }],
} satisfies Prisma.ReceiptWhereInput);

export const fullyReadableTransactions = (ids: string[]): Prisma.TransactionWhereInput => ({
  accountId: { in: ids }, OR: [{ toAccountId: null }, { toAccountId: { in: ids } }],
});

@Injectable()
export class AccountAccessService {
  private readonly transferKey: Buffer;

  constructor(private readonly prisma: PrismaService, config: AppConfig) {
    this.transferKey = createHash('sha256').update('monet transfer destinations\0').update(config.get('JWT_SECRET')).digest();
  }

  async scope(actorId: string, db: Prisma.TransactionClient = this.prisma): Promise<AccountScope> {
    const actor = await db.user.findFirst({
      where: { id: actorId, isActive: true, role: { in: ['ADMIN', 'ADULT'] } },
      select: { person: { select: { id: true, isActive: true } } },
    });
    const result: AccountScope = { see: [], read: [], write: [], owned: [] };
    if (!actor) return result;
    const personId = actor.person?.isActive ? actor.person.id : undefined;
    const accounts = await db.account.findMany({
      select: { id: true, othersAccess: true, owners: { where: { personId: personId ?? '00000000-0000-0000-0000-000000000000' }, select: { personId: true } } },
    });
    for (const { id, othersAccess, owners } of accounts) {
      const owner = Boolean(personId && owners.length);
      const level = owner ? 'WRITE' : othersAccess;
      if (owner) result.owned.push(id);
      if (level !== 'NONE') result.see.push(id);
      if (level === 'READ' || level === 'WRITE') result.read.push(id);
      if (level === 'WRITE') result.write.push(id);
    }
    return result;
  }

  async inboxWhere(ids: string[], db: Prisma.TransactionClient = this.prisma): Promise<Prisma.InboxItemWhereInput> {
    const hidden = { accountId: { not: null, notIn: ids } };
    const [receipts, lines, files, occurrences] = await Promise.all([
      db.receipt.findMany({ where: hidden, select: { id: true } }),
      db.receiptItem.findMany({ where: { receipt: hidden }, select: { id: true } }),
      db.receiptImportBatchItem.findMany({ where: { batch: hidden }, select: { id: true } }),
      db.recurringOccurrence.findMany({ where: { rule: { accountId: { notIn: ids } } }, select: { id: true } }),
    ]);
    const blocked = [
      { entityType: 'RECEIPT', entityId: { in: receipts.map(({ id }) => id) } },
      { entityType: 'RECEIPT_ITEM', entityId: { in: lines.map(({ id }) => id) } },
      { entityType: 'UPLOAD_FILE', entityId: { in: files.map(({ id }) => id) } },
      { entityType: 'RECURRING_OCCURRENCE', entityId: { in: occurrences.map(({ id }) => id) } },
    ];
    return { NOT: { OR: blocked } };
  }

  async lockAccounts(db: Prisma.TransactionClient, ids: (string | null | undefined)[]) {
    for (const id of [...new Set(ids.filter((value): value is string => Boolean(value)))].sort()) {
      // Serialize ledger and settings writes while concurrent inserts check their foreign keys.
      await db.$queryRaw`SELECT id FROM accounts WHERE id = ${id}::uuid FOR NO KEY UPDATE`;
    }
  }

  requireWrite(scope: AccountScope, id: string | null | undefined): void {
    if (!id || scope.write.includes(id.toLowerCase())) return;
    if (!scope.see.includes(id.toLowerCase())) throw new NotFoundException();
    throw new ForbiddenException('ACCOUNT_WRITE_REQUIRED');
  }

  requireRead(scope: AccountScope, id: string | null | undefined): void {
    if (id && !scope.read.includes(id.toLowerCase())) throw new NotFoundException();
  }

  opaqueDestination(id: string, actorId: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.transferKey, iv);
    cipher.setAAD(Buffer.from(actorId));
    const encrypted = Buffer.concat([cipher.update(id, 'utf8'), cipher.final()]);
    return 'destination_' + Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64url');
  }

  destinationId(selection: string, actorId: string, scope: AccountScope): string {
    if (!selection.startsWith('destination_')) {
      this.requireRead(scope, selection);
      return selection.toLowerCase();
    }
    try {
      const encrypted = Buffer.from(selection.slice('destination_'.length), 'base64url');
      if (encrypted.length !== 64) throw new Error();
      const decipher = createDecipheriv('aes-256-gcm', this.transferKey, encrypted.subarray(0, 12));
      decipher.setAAD(Buffer.from(actorId));
      decipher.setAuthTag(encrypted.subarray(12, 28));
      return Buffer.concat([decipher.update(encrypted.subarray(28)), decipher.final()]).toString('utf8');
    } catch {
      throw new NotFoundException();
    }
  }
}
