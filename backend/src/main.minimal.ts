import { NestFactory } from '@nestjs/core';
import { AppMinimalModule } from './app.minimal.module';
import { ExpressAdapter, type NestExpressApplication } from '@nestjs/platform-express';
import { Logger } from '@nestjs/common';
import { configureApp } from './shared/http/configure-app';
import { setupSwagger } from './shared/http/swagger';

async function bootstrap() {
  const logger = new Logger('BootstrapMinimal');
  logger.log('Starting Clinic Management System backend (minimal entry)');
  const app = await NestFactory.create<NestExpressApplication>(
    AppMinimalModule,
    new ExpressAdapter(),
  );
  configureApp(app);
  setupSwagger(app, {
    title: 'Clinic Management System API (Minimal)',
    description: 'API docs available in minimal boot mode',
  });

  const port = Number(process.env.PORT ?? 4000);
  await app.listen(port);
  logger.log(
    `Clinic Management System minimal backend listening on port ${port}`,
  );
}
void bootstrap();
