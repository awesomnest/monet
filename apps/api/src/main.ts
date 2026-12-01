import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module.js';
import { AppConfig } from './config/app-config.js';
import { configureApp } from './setup.js';

const app = await NestFactory.create<NestExpressApplication>(AppModule);
configureApp(app);
const config = app.get(AppConfig);
app.set('trust proxy', ['loopback', ...config.get('TRUSTED_PROXY_IPS')]);
app.enableShutdownHooks();
if (config.get('NODE_ENV') === 'development') {
  const { configureOpenApi } = await import('./openapi.js');
  configureOpenApi(app);
}

const logger = new Logger('Bootstrap');
if (!config.get('COOKIE_SECURE')) {
  logger.warn('COOKIE_SECURE=false: temporary HTTP stage A, test data only (plan decision 19)');
}
await app.listen(config.get('API_PORT'), config.get('API_HOST'));
logger.log(`API listening on ${config.get('API_HOST')}:${config.get('API_PORT')}`);
