import type { ExecutionContext } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { Throttle, ThrottlerModule, type ThrottlerOptions } from '@nestjs/throttler';
import type { Request } from 'express';

/**
 * @cc [owner:nareshshah139,label:security] throttle-window-is-milliseconds
 * Every throttle window MUST be written in milliseconds, because @nestjs/throttler v6 reads ttl as
 * milliseconds. A ttl of 60 is a 60 ms window that never limits anything, so a one-minute window
 * MUST be exactly 60_000.
 */
export const THROTTLE_WINDOW_MS = 60_000;

/**
 * @cc [owner:nareshshah139,label:security] global-throttle-default
 * A route with no tighter limit MUST be limited to 600 requests a minute per client and route,
 * enough for a dashboard page and several staff sharing one clinic address. The
 * THROTTLE_GLOBAL_LIMIT environment variable MAY replace 600 with a positive whole number; any
 * other value MUST leave 600 in force. Ordinary use MUST NOT be answered with 429.
 */
export const DEFAULT_GLOBAL_THROTTLE_LIMIT = 600;

export const AI_THROTTLE_LIMIT = 20;
export const EXPORT_THROTTLE_LIMIT = 10;

export function globalThrottleLimit(configured: unknown): number {
  const limit = Number(configured);
  return Number.isInteger(limit) && limit > 0 ? limit : DEFAULT_GLOBAL_THROTTLE_LIMIT;
}

/**
 * @cc [owner:nareshshah139,label:security] same-route-file-exports-throttled
 * A request that asks an ordinary list route for a file, with export=true or format=csv or
 * format=xlsx, MUST be counted against the export limit of 10 a minute per client and route, while
 * the same route without those parameters MUST stay on the global limit.
 */
export function isFileExportRequest(context: ExecutionContext): boolean {
  const { query } = context.switchToHttp().getRequest<Request>();
  return query.export === 'true' || query.format === 'csv' || query.format === 'xlsx';
}

export function globalThrottlers(configuredLimit: unknown): ThrottlerOptions[] {
  return [
    { ttl: THROTTLE_WINDOW_MS, limit: globalThrottleLimit(configuredLimit) },
    {
      name: 'export',
      ttl: THROTTLE_WINDOW_MS,
      limit: EXPORT_THROTTLE_LIMIT,
      skipIf: (context) => !isFileExportRequest(context),
    },
  ];
}

export const GLOBAL_THROTTLER = ThrottlerModule.forRootAsync({
  imports: [ConfigModule],
  inject: [ConfigService],
  useFactory: (config: ConfigService) => globalThrottlers(config.get('THROTTLE_GLOBAL_LIMIT')),
});

/**
 * @cc [owner:nareshshah139,label:security] ai-routes-throttled
 * Every route that sends audio, images, documents or text to OpenAI, Codex or another paid model
 * MUST carry AI_THROTTLE, which allows at most 20 requests a minute per client and route, so one
 * session cannot run up model costs.
 */
export const AI_THROTTLE = Throttle({ default: { ttl: THROTTLE_WINDOW_MS, limit: AI_THROTTLE_LIMIT } });

/**
 * @cc [owner:nareshshah139,label:security] export-routes-throttled
 * Every route that exists only to hand over a bulk file or data dump MUST carry EXPORT_THROTTLE,
 * which allows at most 10 requests a minute per client and route.
 */
export const EXPORT_THROTTLE = Throttle({ default: { ttl: THROTTLE_WINDOW_MS, limit: EXPORT_THROTTLE_LIMIT } });
