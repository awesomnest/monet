import { randomBytes, randomUUID } from 'node:crypto';
import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import { PrismaService } from '../prisma/prisma.module.js';
import { hashToken, safeEqual } from './crypto.js';

export const FOOD_SERVICE_TOKEN_PREFIX = 'monet_food_';
const FOOD_READ_SCOPE = 'food.read';
const TOKEN_PATTERN = /^monet_food_([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})\.[A-Za-z0-9_-]{43}$/;
const principalFields = { id: true, name: true, scope: true, createdAt: true, rotatedAt: true, revokedAt: true } as const;

function generateCredential(id: string) {
  const token = `${FOOD_SERVICE_TOKEN_PREFIX}${id}.${randomBytes(32).toString('base64url')}`;
  return { token, verifier: hashToken(token) };
}

@Injectable()
export class FoodServicePrincipalService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  async isActiveAdministrator(id: string): Promise<boolean> {
    const user = await this.prisma.user.findUnique({
      where: { id, role: 'ADMIN', isActive: true, mustChangePassword: false },
      select: { id: true },
    });
    return user !== null;
  }

  async isAuthorized(token: string): Promise<boolean> {
    const id = TOKEN_PATTERN.exec(token)?.[1];
    if (!id) return false;

    const principal = await this.prisma.foodServicePrincipal.findUnique({
      where: { id },
      select: { scope: true, revokedAt: true, verifier: true },
    });
    if (principal?.scope !== FOOD_READ_SCOPE || principal.revokedAt || !principal.verifier) return false;
    return safeEqual(principal.verifier, hashToken(token));
  }

  list() {
    return this.prisma.foodServicePrincipal.findMany({
      select: principalFields,
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    });
  }

  async issue(name: string, actorId: string) {
    const id = randomUUID();
    const { token, verifier } = generateCredential(id);

    const principal = await this.prisma.$transaction(async (tx) => {
      const created = await tx.foodServicePrincipal.create({
        data: { id, name, scope: FOOD_READ_SCOPE, verifier },
        select: principalFields,
      });
      await this.audit.record({
        actorId,
        entityType: 'food_service_principal',
        entityId: id,
        action: 'food_service_principal.issue',
        after: created,
      }, tx);
      return created;
    });

    return { ...principal, token };
  }

  async rotate(id: string, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const before = await tx.foodServicePrincipal.findUnique({
        where: { id }, select: { id: true, revokedAt: true, verifier: true },
      });
      if (!before) throw new NotFoundException();
      if (before.revokedAt) throw new ConflictException();
      const { token, verifier } = generateCredential(before.id);

      // Match the previously read verifier so overlapping rotations cannot both succeed.
      const [rotated] = await tx.foodServicePrincipal.updateManyAndReturn({
        where: { id, revokedAt: null, verifier: before.verifier },
        data: { verifier, rotatedAt: new Date() },
        select: principalFields,
      });
      if (!rotated) throw new ConflictException();

      await this.audit.record({
        actorId,
        entityType: 'food_service_principal',
        entityId: rotated.id,
        action: 'food_service_principal.rotate',
        after: rotated,
      }, tx);
      return { ...rotated, token };
    });
  }

  async revoke(id: string, actorId: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const [revoked] = await tx.foodServicePrincipal.updateManyAndReturn({
        where: { id, revokedAt: null },
        data: { verifier: null, revokedAt: new Date() },
        select: principalFields,
      });
      if (!revoked) {
        const existing = await tx.foodServicePrincipal.findUnique({ where: { id }, select: { id: true } });
        if (!existing) throw new NotFoundException();
        return;
      }

      await this.audit.record({
        actorId,
        entityType: 'food_service_principal',
        entityId: revoked.id,
        action: 'food_service_principal.revoke',
        after: revoked,
      }, tx);
    });
  }
}
