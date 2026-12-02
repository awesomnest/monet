import {
  type CanActivate,
  type ExecutionContext,
  applyDecorators,
  Injectable,
  SetMetadata,
  UnauthorizedException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { ApiOperation, ApiSecurity } from '@nestjs/swagger';
import type { Role } from '../generated/prisma/enums.js';
import { AppConfig } from '../config/app-config.js';
import type { AuthedRequest } from './current-user.js';
import { FOOD_SERVICE_TOKEN_PREFIX, FoodServicePrincipalService } from './food-service-principal.service.js';

export const IS_PUBLIC = 'isPublic';
export const ROLES = 'roles';
export const ALLOW_PASSWORD_CHANGE = 'allowPasswordChange';
export const ALLOW_BOOTSTRAP = 'allowBootstrap';
const FOOD_READ = 'foodRead';
const FOOD_SERVICE_MANAGEMENT = 'foodServiceManagement';

/** Requires a dedicated service credential authorized for food.read. */
export const FoodRead = () => applyDecorators(
  SetMetadata(FOOD_READ, true),
  ApiSecurity('foodServiceBearer'),
);

/** Disables the user-authenticated management routes while the food service is off. */
export const FoodServiceManagement = () => SetMetadata(FOOD_SERVICE_MANAGEMENT, true);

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
    private readonly foodService: FoodServicePrincipalService,
    private readonly config: AppConfig,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    const foodRead = this.reflector.getAllAndOverride<boolean>(FOOD_READ, targets);
    const foodManagement = this.reflector.getAllAndOverride<boolean>(FOOD_SERVICE_MANAGEMENT, targets);
    if ((foodRead || foodManagement) && !this.config.get('DALI_FOOD_SERVICE_ENABLED')) {
      throw new NotFoundException();
    }

    const req = context.switchToHttp().getRequest<AuthedRequest>();
    const authorization = req.headers.authorization ?? '';
    const [foodScheme, foodToken, extra] = authorization.trim().split(/\s+/);
    if (foodRead) {
      if (foodScheme !== 'Bearer' || !foodToken || extra || !(await this.foodService.isAuthorized(foodToken))) {
        throw new UnauthorizedException();
      }
      return true;
    }

    // A service credential never enters the user JWT path or the public-route bypass.
    if (foodToken?.startsWith(FOOD_SERVICE_TOKEN_PREFIX)) throw new ForbiddenException();
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;

    const [scheme, token] = authorization.split(' ');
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
    if (foodManagement && !(await this.foodService.isActiveAdministrator(req.user.id))) {
      throw new ForbiddenException();
    }
    return true;
  }
}
