import { NestFactory } from '@nestjs/core';
import { Logger } from '@nestjs/common';
import { ExpressAdapter, type NestExpressApplication } from '@nestjs/platform-express';
import { configureApp } from './shared/http/configure-app';
import { setupSwagger } from './shared/http/swagger';

// Ensure iconv-lite encodings are available at runtime (workaround for raw-body/iconv-lite packaging issues)
import 'iconv-lite/encodings';
import * as iconv from 'iconv-lite';
iconv.encodingExists('utf-8');

async function bootstrap() {
  const useMinimal = process.env.MINIMAL_BOOT === 'true';
  const logger = new Logger('Bootstrap');

  if (useMinimal) {
    const mod = (await import(
      './app.minimal.module.js'
    )) as typeof import('./app.minimal.module.js');
    logger.log('Starting Clinic Management System backend (minimal mode)');
    const app = await NestFactory.create<NestExpressApplication>(
      mod.AppMinimalModule,
      new ExpressAdapter(),
    );
    configureApp(app);
    setupSwagger(app, {
      title: 'Clinic Management System API (Minimal)',
      description: 'API docs available in minimal boot mode',
    });

    app.enableShutdownHooks();

    const port = Number(process.env.PORT ?? 4000);
    await app.listen(port, '0.0.0.0');
    logger.log(
      `Clinic Management System backend (minimal) listening on port ${port}`,
    );
    return;
  }

  const mod = (await import('./app.module.js')) as typeof import('./app.module.js');
  logger.log('Starting Clinic Management System backend');
  const app = await NestFactory.create<NestExpressApplication>(
    mod.AppModule,
    new ExpressAdapter(),
  );
  configureApp(app);
  app.enableShutdownHooks();
  setupSwagger(app, {
    title: 'Clinic Management System API',
    description: 'Comprehensive API documentation for all modules',
  });

  const port = Number(process.env.PORT ?? 4000);
  await app.listen(port, '0.0.0.0');
  logger.log(`Clinic Management System backend listening on port ${port}`);
}
void bootstrap();
