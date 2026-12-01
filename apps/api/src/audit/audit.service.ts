import { Injectable } from '@nestjs/common';
import type { Prisma, PrismaClient } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.module.js';

/** Anything that can insert an audit row: the Prisma client or a transaction client. */
export type AuditDb = Pick<PrismaClient, 'auditLog'>;

export interface AuditEntry {
  actorId?: string | null;
  entityType: string;
  entityId?: string | null;
  action: string;
  before?: unknown;
  after?: unknown;
}

const SENSITIVE_KEY = /pass(word)?|token|secret|hash|key|authorization|cookie|credential|raw_?json/i;

/** Removes sensitive fields from audit snapshots (plan section 25). */
export function redact(value: unknown): Prisma.InputJsonValue | undefined {
  if (value === undefined || value === null) return undefined;
  if (Array.isArray(value)) return value.map((v) => redact(v) ?? null);
  if (value instanceof Date) return value.toISOString();
  // Decimal (and similar value objects) serialise themselves, exactly, as strings.
  if (typeof value === 'object' && typeof (value as { toJSON?: unknown }).toJSON === 'function') {
    return redact((value as { toJSON(): unknown }).toJSON());
  }
  if (typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => !SENSITIVE_KEY.test(key))
        .map(([key, entry]) => [key, redact(entry) ?? null]),
    );
  }
  if (typeof value === 'bigint') return value.toString();
  return value as string | number | boolean;
}

@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Writes one audit row. For a business change, pass the transaction client of that change so
   * both are committed or rolled back together. Without `db`, the row is written on its own
   * (security events such as failed logins).
   */
  async record(entry: AuditEntry, db: AuditDb = this.prisma): Promise<void> {
    await db.auditLog.create({
      data: {
        actorId: entry.actorId ?? null,
        entityType: entry.entityType,
        entityId: entry.entityId ?? null,
        action: entry.action,
        before: redact(entry.before),
        after: redact(entry.after),
      },
    });
  }
}
