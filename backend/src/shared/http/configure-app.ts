import type { NestExpressApplication } from '@nestjs/platform-express';
import { CORS_OPTIONS } from '../cors-origins';
import {
  diagnosticValidationPipe,
  installHttpObservability,
} from '../logging/http-observability';
import { configureRequestBody } from './request-body';

/**
 * @cc [owner:nareshshah139,label:security] no-public-uploads
 * Every boot mode MUST configure the app through this function and it MUST NOT mount
 * static file serving. Stored patient, consultation and pharmacy files MUST be reachable
 * only through authenticated, branch-scoped API routes, so GET /uploads/... returns 404.
 */
export function configureApp(app: NestExpressApplication): void {
  installHttpObservability(app);
  configureRequestBody(app);
  app.enableCors(CORS_OPTIONS);
  app.useGlobalPipes(diagnosticValidationPipe());
}
