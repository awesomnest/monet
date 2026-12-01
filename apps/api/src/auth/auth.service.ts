import {
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { AppConfig } from '../config/app-config.js';
import type { Role } from '../generated/prisma/enums.js';
import { AuditService } from '../audit/audit.service.js';
import { PrismaService } from '../prisma/prisma.module.js';
import {
  DUMMY_HASH,
  hashPassword,
  hashToken,
  needsRehash,
  newRefreshToken,
  safeEqual,
  verifyPassword,
} from './crypto.js';
import { LoginLimiter } from './login-limiter.js';

export const ACCESS_TOKEN_SECONDS = 15 * 60;
export const REFRESH_TOKEN_DAYS = 30;

export interface Session {
  accessToken: string;
  expiresIn: number;
  /** Absent for bootstrap sessions (no DB user, no persisted refresh token). */
  refreshToken?: string;
  user: { id: string; role: Role; locale: string; mustChangePassword: boolean };
  /** True only for the one-time bootstrap session (env credentials, no DB user). */
  bootstrap?: true;
}

type RefreshOutcome = { kind: 'ok'; session: Session } | { kind: 'invalid' } | { kind: 'reuse' };

const tooManyAttempts = (retryAfterSeconds: number) =>
  new HttpException(
    { error: 'RATE_LIMITED', message: 'Too many attempts. Try again later.', retryAfterSeconds },
    HttpStatus.TOO_MANY_REQUESTS,
  );

export const BOOTSTRAP_SUB = 'bootstrap';

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly audit: AuditService,
    private readonly limiter: LoginLimiter,
    private readonly config: AppConfig,
  ) {}

  async login(emailInput: string, password: string, ip: string): Promise<Session> {
    const email = emailInput.toLowerCase();

    const wait = await this.limiter.retryAfter(email, ip);
    if (wait > 0) {
      await this.audit.record({ entityType: 'auth', action: 'auth.login_blocked', after: { ip } });
      throw tooManyAttempts(wait);
    }

    // Bootstrap path: no users exist yet and env credentials match → issue a one-time
    // bootstrap session. No DB row is created; no refresh token is issued.
    // Once a real user exists this branch is unreachable.
    const bootstrapEmail = this.config.get('ADMIN_EMAIL')?.toLowerCase();
    const bootstrapPassword = this.config.get('ADMIN_PASSWORD');
    if (
      bootstrapEmail &&
      bootstrapPassword &&
      (await this.prisma.user.count()) === 0 &&
      safeEqual(email, bootstrapEmail) &&
      safeEqual(password, bootstrapPassword)
    ) {
      await this.audit.record({ actorId: null, entityType: 'auth', action: 'auth.bootstrap_login', after: { ip } });
      this.logger.warn('Bootstrap login used. Create your real admin account now, then deactivate the bootstrap session.');
      const accessToken = await this.jwt.signAsync(
        { sub: BOOTSTRAP_SUB, role: 'ADMIN', bootstrap: true },
        { expiresIn: ACCESS_TOKEN_SECONDS, algorithm: 'HS256' },
      );
      return {
        accessToken,
        expiresIn: ACCESS_TOKEN_SECONDS,
        user: { id: BOOTSTRAP_SUB, role: 'ADMIN', locale: 'sk', mustChangePassword: false },
        bootstrap: true,
      };
    }

    const user = await this.prisma.user.findUnique({ where: { email } });
    // Always run one Argon2 verification, so unknown emails take as long as wrong passwords.
    const valid = await verifyPassword(user?.passwordHash ?? DUMMY_HASH, password);

    if (!user || !user.isActive || !valid) {
      await this.limiter.recordFailure(email, ip);
      await this.audit.record({
        entityType: 'auth',
        entityId: user?.id ?? null,
        action: 'auth.login_failed',
        after: { ip },
      });
      throw new UnauthorizedException();
    }

    await this.limiter.reset(email);

    return this.prisma.$transaction(async (tx) => {
      if (needsRehash(user.passwordHash)) {
        await tx.user.update({
          where: { id: user.id },
          data: { passwordHash: await hashPassword(password) },
        });
      }
      const session = await this.issue(tx, user, crypto.randomUUID());
      await this.audit.record({ actorId: user.id, entityType: 'auth', entityId: user.id, action: 'auth.login' }, tx);
      return session;
    });
  }

  async refresh(rawToken: string | undefined): Promise<Session> {
    if (!rawToken) throw new UnauthorizedException();
    const tokenHash = hashToken(rawToken);

    const outcome = await this.prisma.$transaction<RefreshOutcome>(async (tx) => {
      const stored = await tx.refreshToken.findUnique({ where: { tokenHash }, include: { user: true } });
      if (!stored) return { kind: 'invalid' };

      // Already used or revoked: an old token is being replayed. Revoke the whole family.
      if (stored.usedAt || stored.revokedAt) return { kind: 'reuse' };
      if (stored.expiresAt <= new Date() || !stored.user.isActive) return { kind: 'invalid' };

      // Atomic claim: only one of two concurrent requests can mark the token as used.
      const claimed = await tx.refreshToken.updateMany({
        where: { id: stored.id, usedAt: null, revokedAt: null },
        data: { usedAt: new Date() },
      });
      if (claimed.count !== 1) return { kind: 'reuse' };

      return { kind: 'ok', session: await this.issue(tx, stored.user, stored.familyId) };
    });

    if (outcome.kind === 'ok') return outcome.session;

    if (outcome.kind === 'reuse') {
      // Done outside the transaction above, so the revocation is kept although we reject.
      const stored = await this.prisma.refreshToken.findUnique({ where: { tokenHash } });
      if (stored) {
        await this.prisma.$transaction(async (tx) => {
          await tx.refreshToken.updateMany({
            where: { familyId: stored.familyId, revokedAt: null },
            data: { revokedAt: new Date() },
          });
          await this.audit.record(
            { actorId: stored.userId, entityType: 'auth', entityId: stored.userId, action: 'auth.refresh_reuse' },
            tx,
          );
        });
      }
    }
    throw new UnauthorizedException();
  }

  /** Logout revokes all refresh tokens of the user (plan section 21). */
  async logout(userId: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await this.revokeAll(tx, userId);
      await this.audit.record({ actorId: userId, entityType: 'auth', entityId: userId, action: 'auth.logout' }, tx);
    });
  }

  async changePassword(userId: string, currentPassword: string, newPassword: string): Promise<void> {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user || !(await verifyPassword(user.passwordHash, currentPassword))) {
      throw new UnauthorizedException();
    }
    const passwordHash = await hashPassword(newPassword);
    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id: userId }, data: { passwordHash, mustChangePassword: false } });
      await this.revokeAll(tx, userId);
      await this.audit.record(
        { actorId: userId, entityType: 'user', entityId: userId, action: 'user.password_changed' },
        tx,
      );
    });
  }

  private revokeAll(tx: Pick<PrismaService, 'refreshToken'>, userId: string) {
    return tx.refreshToken.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });
  }

  private async issue(
    tx: Pick<PrismaService, 'refreshToken'>,
    user: { id: string; role: Role; locale: string; mustChangePassword: boolean },
    familyId: string,
  ): Promise<Session> {
    const refreshToken = newRefreshToken();
    await tx.refreshToken.create({
      data: {
        userId: user.id,
        familyId,
        tokenHash: hashToken(refreshToken),
        expiresAt: new Date(Date.now() + REFRESH_TOKEN_DAYS * 24 * 60 * 60 * 1000),
      },
    });
    const accessToken = await this.jwt.signAsync(
      // `mcp` = must change password: the guard then only lets the user reach the password endpoints.
      { sub: user.id, role: user.role, ...(user.mustChangePassword ? { mcp: true } : {}) },
      { expiresIn: ACCESS_TOKEN_SECONDS, algorithm: 'HS256' },
    );
    return {
      accessToken,
      expiresIn: ACCESS_TOKEN_SECONDS,
      refreshToken,
      user: { id: user.id, role: user.role, locale: user.locale, mustChangePassword: user.mustChangePassword },
    };
  }
}
