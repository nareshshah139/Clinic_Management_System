import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';

/**
 * @cc [owner:nareshshah139,label:security] swagger-docs-gated
 * The API documentation at /docs, /docs-json and /docs-yaml MUST be mounted only when NODE_ENV is
 * not production or ENABLE_SWAGGER is exactly true, and both boot modes MUST decide through this
 * function. Otherwise those paths MUST answer 404.
 */
export function swaggerEnabled(env: NodeJS.ProcessEnv): boolean {
  return env.NODE_ENV !== 'production' || env.ENABLE_SWAGGER === 'true';
}

export function setupSwagger(
  app: INestApplication,
  info: { title: string; description: string },
  env: NodeJS.ProcessEnv = process.env,
): void {
  if (!swaggerEnabled(env)) return;
  const config = new DocumentBuilder()
    .setTitle(info.title)
    .setDescription(info.description)
    .setVersion('1.0.0')
    .addBearerAuth({ type: 'http', scheme: 'bearer', bearerFormat: 'JWT' })
    .build();
  SwaggerModule.setup('docs', app, SwaggerModule.createDocument(app, config));
}
