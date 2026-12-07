import type { NestExpressApplication } from '@nestjs/platform-express';
import helmet from 'helmet';
import { CORS_OPTIONS } from '../cors-origins';
import {
  diagnosticValidationPipe,
  installHttpObservability,
} from '../logging/http-observability';
import { configureRequestBody } from './request-body';

/**
 * @cc [owner:nareshshah139,label:security] trust-proxy-counted-hops
 * The client address behind Railway MUST come from exactly TRUST_PROXY_HOPS trusted proxy hops
 * (default 1 in production, 0 elsewhere; 0 or false turns it off), so an X-Forwarded-For entry a
 * client writes never chooses its own throttle bucket. The app MUST NOT trust every proxy, and a
 * TRUST_PROXY_HOPS that is not a whole number of one or two digits, or false, MUST fall back to
 * that default.
 */
export function trustProxyHops(env: NodeJS.ProcessEnv): number {
  const configured = env.TRUST_PROXY_HOPS?.trim().toLowerCase();
  if (configured === 'false') return 0;
  if (configured && /^\d{1,2}$/.test(configured)) return Number(configured);
  return env.NODE_ENV === 'production' ? 1 : 0;
}

/**
 * @cc [owner:nareshshah139,label:security] api-security-headers
 * Every API response, including CORS preflights and the /docs page when it is mounted, MUST carry
 * helmet's default security headers: Content-Security-Policy, Strict-Transport-Security,
 * X-Content-Type-Options nosniff, X-Frame-Options and Cross-Origin-Resource-Policy same-origin,
 * and no X-Powered-By. CORS for the allowed frontend origins and the Swagger page MUST keep
 * working under them.
 */
export function installSecurityHeaders(app: NestExpressApplication): void {
  app.use(helmet());
}

/**
 * @cc [owner:nareshshah139,label:security] no-public-uploads
 * Every boot mode MUST configure the app through this function and it MUST NOT mount
 * static file serving. Stored patient, consultation and pharmacy files MUST be reachable
 * only through authenticated, branch-scoped API routes, so GET /uploads/... returns 404.
 */
export function configureApp(app: NestExpressApplication): void {
  app.set('trust proxy', trustProxyHops(process.env));
  installSecurityHeaders(app);
  installHttpObservability(app);
  configureRequestBody(app);
  app.enableCors(CORS_OPTIONS);
  app.useGlobalPipes(diagnosticValidationPipe());
}
