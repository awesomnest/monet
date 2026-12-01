import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { AppConfig } from '../config/app-config.js';
import { ACCESS_TOKEN_SECONDS, AuthService, REFRESH_TOKEN_DAYS, type Session } from './auth.service.js';
import { ChangePasswordDto, LoginDto } from './auth.dto.js';
import { AllowWhileMustChangePassword, Public } from './auth.guard.js';
import { CurrentUser, type AuthUser } from './current-user.js';
import { PrismaService } from '../prisma/prisma.module.js';

const COOKIE_NAME = 'monet_refresh';
const COOKIE_PATH = '/api/v1/auth';

@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly config: AppConfig,
    private readonly prisma: PrismaService,
  ) {}

  @Public()
  @Post('login')
  @HttpCode(200)
  async login(@Body() dto: LoginDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const session = await this.auth.login(dto.email, dto.password, req.ip ?? 'unknown');
    return this.respond(res, session);
  }

  @Public()
  @Post('refresh')
  @HttpCode(200)
  async refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    // CSRF defence: the refresh cookie is SameSite=Strict, and the Origin must also match.
    const origin = req.headers.origin;
    if (origin && origin !== this.config.get('WEB_ORIGIN')) throw new ForbiddenException();

    const raw = (req.cookies as Record<string, string> | undefined)?.[COOKIE_NAME];
    try {
      const session = await this.auth.refresh(raw);
      return this.respond(res, session);
    } catch (e) {
      res.clearCookie(COOKIE_NAME, this.cookieOptions());
      throw e;
    }
  }

  @Post('logout')
  @AllowWhileMustChangePassword()
  @HttpCode(204)
  async logout(@CurrentUser() user: AuthUser, @Res({ passthrough: true }) res: Response): Promise<void> {
    await this.auth.logout(user.id);
    res.clearCookie(COOKIE_NAME, this.cookieOptions());
  }

  @Post('password')
  @AllowWhileMustChangePassword()
  @HttpCode(204)
  async changePassword(
    @CurrentUser() user: AuthUser,
    @Body() dto: ChangePasswordDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    await this.auth.changePassword(user.id, dto.currentPassword, dto.newPassword);
    res.clearCookie(COOKIE_NAME, this.cookieOptions());
  }

  @Get('me')
  @AllowWhileMustChangePassword()
  async me(@CurrentUser() user: AuthUser) {
    const row = await this.prisma.user.findUniqueOrThrow({
      where: { id: user.id },
      select: { id: true, email: true, role: true, locale: true, mustChangePassword: true, person: { select: { name: true } } },
    });
    return row;
  }

  private cookieOptions() {
    return {
      httpOnly: true,
      secure: this.config.get('COOKIE_SECURE'),
      sameSite: 'strict' as const,
      path: COOKIE_PATH,
    };
  }

  private respond(res: Response, session: Session) {
    const { refreshToken, ...body } = session;
    if (refreshToken) {
      res.cookie(COOKIE_NAME, refreshToken, {
        ...this.cookieOptions(),
        maxAge: REFRESH_TOKEN_DAYS * 24 * 60 * 60 * 1000,
      });
    }
    return { ...body, expiresIn: ACCESS_TOKEN_SECONDS };
  }
}
