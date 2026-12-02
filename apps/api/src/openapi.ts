import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { APP_VERSION } from './config/app-version.js';

export function configureOpenApi(app: INestApplication): void {
  const options = new DocumentBuilder()
    .setTitle('MONET API')
    .setVersion(APP_VERSION)
    .addBearerAuth()
    .addBearerAuth({ type: 'http', scheme: 'bearer', bearerFormat: 'MONET food service token' }, 'foodServiceBearer')
    .addSecurityRequirements('bearer')
    .build();
  const document = () => SwaggerModule.createDocument(app, options);
  SwaggerModule.setup('api/v1/openapi', app, document, {
    raw: ['json'],
    ui: false,
    jsonDocumentUrl: '/api/v1/openapi.json',
  });
}
