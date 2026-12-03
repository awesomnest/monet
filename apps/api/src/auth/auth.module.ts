import { Global, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { AppConfig } from '../config/app-config.js';
import { AuthController } from './auth.controller.js';
import { AuthGuard } from './auth.guard.js';
import { AuthService } from './auth.service.js';
import { FoodServiceCategoryService } from './food-service-category.service.js';
import { FoodServicePrincipalController } from './food-service-principal.controller.js';
import { FoodServicePrincipalService } from './food-service-principal.service.js';
import { LoginLimiter } from './login-limiter.js';

@Global()
@Module({
  imports: [
    JwtModule.registerAsync({
      inject: [AppConfig],
      useFactory: (config: AppConfig) => ({
        secret: config.get('JWT_SECRET'),
        signOptions: { algorithm: 'HS256' },
        verifyOptions: { algorithms: ['HS256'] },
      }),
    }),
  ],
  controllers: [AuthController, FoodServicePrincipalController],
  providers: [AuthService, FoodServiceCategoryService, FoodServicePrincipalService, LoginLimiter, { provide: APP_GUARD, useClass: AuthGuard }],
  exports: [JwtModule],
})
export class AuthModule {}
