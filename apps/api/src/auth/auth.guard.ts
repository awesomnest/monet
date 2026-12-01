import {
  type CanActivate,
  type ExecutionContext,
  applyDecorators,
  Injectable,
  SetMetadata,
  UnauthorizedException,
  ForbiddenException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { ApiOperation } from '@nestjs/swagger';
import type { Role } from '../generated/prisma/enums.js';
import type { AuthedRequest } from './current-user.js';

export const IS_PUBLIC = 'isPublic';
export const ROLES = 'roles';
export const ALLOW_PASSWORD_CHANGE = 'allowPasswordChange';
export const ALLOW_BOOTSTRAP = 'allowBootstrap';

/**
 * A user who still has a temporary password may only call endpoints marked with this
 * (read own profile, change password, log out). Everything else answers 403.
 */
export const AllowWhileMustChangePassword = () => SetMetadata(ALLOW_PASSWORD_CHANGE, true);

/** Marks an endpoint as reachable without a token (login, refresh, health). */
export const Public = () => applyDecorators(SetMetadata(IS_PUBLIC, true), ApiOperation({ security: [] }));

/** Restricts an endpoint to the listed roles. Without it, any authenticated user passes. */
export const Roles = (...roles: Role[]) => SetMetadata(ROLES, roles);

/**
 * Marks an endpoint as callable from a bootstrap session (env credentials, no DB user).
 * Only POST /users needs this — it creates the first real admin account.
 */
export const AllowBootstrap = () => SetMetadata(ALLOW_BOOTSTRAP, true);

/**
 * Global guard: every endpoint needs a valid access token unless it is @Public(), and the
 * role check runs on the server for every request (plan section 21).
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwt: JwtService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;

    const req = context.switchToHttp().getRequest<AuthedRequest>();
    const [scheme, token] = (req.headers.authorization ?? '').split(' ');
    if (scheme !== 'Bearer' || !token) throw new UnauthorizedException();

    let mustChangePassword = false;
    let isBootstrap = false;
    try {
      const payload = await this.jwt.verifyAsync<{ sub: string; role: Role; mcp?: boolean; bootstrap?: boolean }>(token, {
        algorithms: ['HS256'],
      });
      req.user = { id: payload.sub, role: payload.role, ...(payload.bootstrap ? { bootstrap: true as const } : {}) };
      mustChangePassword = payload.mcp === true;
      isBootstrap = payload.bootstrap === true;
    } catch {
      throw new UnauthorizedException();
    }

    if (mustChangePassword && !this.reflector.getAllAndOverride<boolean>(ALLOW_PASSWORD_CHANGE, targets)) {
      throw new ForbiddenException();
    }

    // Bootstrap sessions may only reach endpoints explicitly marked @AllowBootstrap().
    if (isBootstrap && !this.reflector.getAllAndOverride<boolean>(ALLOW_BOOTSTRAP, targets)) {
      throw new ForbiddenException();
    }

    const required = this.reflector.getAllAndOverride<Role[] | undefined>(ROLES, targets);
    if (required && !required.includes(req.user.role)) throw new ForbiddenException();
    return true;
  }
}
