import { Controller, ExecutionContext, Get, INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { THROTTLER_LIMIT, THROTTLER_TTL } from '@nestjs/throttler/dist/throttler.constants';
import { ThrottlerGuard } from '@nestjs/throttler';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AuditLogsController } from '../../modules/audit-logs/audit-logs.controller';
import { AuditLogsService } from '../../modules/audit-logs/audit-logs.service';
import { AuthModule } from '../../modules/auth/auth.module';
import { InventoryPurchaseActionsController } from '../../modules/inventory/inventory-purchase-actions.controller';
import { PatientsController } from '../../modules/patients/patients.controller';
import { PatientsService } from '../../modules/patients/patients.service';
import { PharmacyAgentController } from '../../modules/pharmacy-agent/pharmacy-agent.controller';
import { PharmacyPurchaseInvoiceController } from '../../modules/pharmacy/pharmacy-purchase-invoice.controller';
import { ReportsController } from '../../modules/reports/reports.controller';
import { VisitsController } from '../../modules/visits/visits.controller';
import { VoiceFillController } from '../../modules/voice-fill/voice-fill.controller';
import { VoiceFillService } from '../../modules/voice-fill/voice-fill.service';
import { WhatsAppTemplatesController } from '../../modules/whatsapp-templates/whatsapp-templates.controller';
import { JwtAuthGuard } from '../guards/jwt-auth.guard';
import { diagnosticValidationPipe } from '../logging/http-observability';
import { configureApp, trustProxyHops } from './configure-app';
import {
  AI_THROTTLE_LIMIT,
  DEFAULT_GLOBAL_THROTTLE_LIMIT,
  EXPORT_THROTTLE_LIMIT,
  GLOBAL_THROTTLER,
  THROTTLE_WINDOW_MS,
  globalThrottleLimit,
  globalThrottlers,
  isFileExportRequest,
} from './throttling';

@Controller()
class PingController {
  @Get('ping')
  ping() {
    return { ok: true };
  }

}

const signedInDoctor = {
  canActivate: (context: ExecutionContext) => {
    context.switchToHttp().getRequest().user = { id: 'doctor', branchId: 'branch', role: 'DOCTOR' };
    return true;
  },
};

const boot = async (options: {
  limit?: string;
  controllers?: any[];
  providers?: any[];
  trustProxyHops?: string;
}): Promise<INestApplication> => {
  const previous = process.env.TRUST_PROXY_HOPS;
  if (options.trustProxyHops === undefined) delete process.env.TRUST_PROXY_HOPS;
  else process.env.TRUST_PROXY_HOPS = options.trustProxyHops;
  const module = await Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({
        ignoreEnvFile: true,
        isGlobal: true,
        load: [() => (options.limit ? { THROTTLE_GLOBAL_LIMIT: options.limit } : {})],
      }),
      GLOBAL_THROTTLER,
    ],
    controllers: options.controllers ?? [PingController],
    providers: [...(options.providers ?? []), { provide: APP_GUARD, useClass: ThrottlerGuard }],
  })
    .overrideGuard(JwtAuthGuard)
    .useValue(signedInDoctor)
    .compile();
  const app = module.createNestApplication<NestExpressApplication>({ logger: false });
  configureApp(app);
  app.useGlobalPipes(diagnosticValidationPipe());
  await app.init();
  if (previous === undefined) delete process.env.TRUST_PROXY_HOPS;
  else process.env.TRUST_PROXY_HOPS = previous;
  return app;
};

const exportContext = (query: Record<string, unknown>) =>
  ({ switchToHttp: () => ({ getRequest: () => ({ query }) }) }) as unknown as ExecutionContext;

describe('the global throttle', () => {
  it('allows 600 requests a minute unless THROTTLE_GLOBAL_LIMIT sets a positive whole number', () => {
    expect(DEFAULT_GLOBAL_THROTTLE_LIMIT).toBe(600);
    expect(globalThrottleLimit(undefined)).toBe(600);
    expect(globalThrottleLimit('25')).toBe(25);
    for (const unusable of ['', '0', '-5', '1.5', 'many', null]) {
      expect(globalThrottleLimit(unusable)).toBe(600);
    }
  });

  it('is written in milliseconds, so the window is one minute and not 60 ms', () => {
    const [global] = globalThrottlers(undefined);

    expect(global).toMatchObject({ ttl: 60_000, limit: 600 });
    expect(THROTTLE_WINDOW_MS).toBe(60_000);
  });

  it('is what the auth module installs for every route', async () => {
    const imports = Reflect.getMetadata('imports', AuthModule) as unknown[];

    expect(imports).toContain(GLOBAL_THROTTLER);
    const options = (GLOBAL_THROTTLER.providers as any[])[0];
    expect(options.useFactory({ get: () => undefined })).toMatchObject([
      { ttl: 60_000, limit: 600 },
      { name: 'export', ttl: 60_000, limit: 10 },
    ]);
    expect(options.useFactory({ get: (key: string) => (key === 'THROTTLE_GLOBAL_LIMIT' ? '900' : undefined) })[0]).toMatchObject({
      ttl: 60_000,
      limit: 900,
    });
  });

  describe('counting and resetting', () => {
    let app: INestApplication;

    beforeAll(async () => {
      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'clearImmediate', 'queueMicrotask'] });
      app = await boot({ limit: '3' });
    });

    afterAll(async () => {
      await app.close();
      jest.useRealTimers();
    });

    const ping = () => request(app.getHttpServer()).get('/ping');

    it('answers 429 after the configured limit and lets requests through again only once 60 seconds have passed', async () => {
      for (let i = 0; i < 3; i++) await ping().expect(200);
      const refused = await ping().expect(429);
      expect(refused.headers['retry-after']).toBe('60');

      jest.advanceTimersByTime(59_000);
      await ping().expect(429);

      jest.advanceTimersByTime(1_000);
      await ping().expect(200);
    });
  });

  it('does not answer 429 to a busy dashboard sharing one clinic address', async () => {
    const app = await boot({});
    try {
      for (let i = 0; i < 150; i++) await request(app.getHttpServer()).get('/ping').expect(200);
    } finally {
      await app.close();
    }
  });
});

describe('the client address behind the hosting proxy', () => {
  it('trusts exactly TRUST_PROXY_HOPS hops, defaulting to 1 in production and 0 elsewhere', () => {
    expect(trustProxyHops({ NODE_ENV: 'production' })).toBe(1);
    expect(trustProxyHops({ NODE_ENV: 'development' })).toBe(0);
    expect(trustProxyHops({})).toBe(0);
    expect(trustProxyHops({ NODE_ENV: 'production', TRUST_PROXY_HOPS: '2' })).toBe(2);
    expect(trustProxyHops({ NODE_ENV: 'production', TRUST_PROXY_HOPS: '0' })).toBe(0);
    expect(trustProxyHops({ NODE_ENV: 'production', TRUST_PROXY_HOPS: 'false' })).toBe(0);
    expect(trustProxyHops({ NODE_ENV: 'development', TRUST_PROXY_HOPS: '1' })).toBe(1);
  });

  it.each(['true', '-1', '1.5', 'all', '1,2', '100', ''])('never trusts every proxy for TRUST_PROXY_HOPS=%p', (value) => {
    expect(trustProxyHops({ NODE_ENV: 'production', TRUST_PROXY_HOPS: value })).toBe(1);
    expect(trustProxyHops({ NODE_ENV: 'test', TRUST_PROXY_HOPS: value })).toBe(0);
  });

  describe('with one trusted hop', () => {
    let app: INestApplication;

    beforeAll(async () => {
      app = await boot({ limit: '2', trustProxyHops: '1' });
    });
    afterAll(async () => {
      await app.close();
    });

    const ping = (forwardedFor: string) =>
      request(app.getHttpServer()).get('/ping').set('X-Forwarded-For', forwardedFor);

    it('gives each client address its own bucket and ignores extra left-most entries a client supplies', async () => {
      await ping('203.0.113.10').expect(200);
      await ping('203.0.113.10').expect(200);
      await ping('203.0.113.10').expect(429);

      await ping('203.0.113.11').expect(200);

      await ping('198.51.100.7, 203.0.113.10').expect(429);
      await ping('198.51.100.8, 192.0.2.1, 203.0.113.10').expect(429);
    });
  });

  describe('with no trusted hop', () => {
    let app: INestApplication;

    beforeAll(async () => {
      app = await boot({ limit: '2' });
    });
    afterAll(async () => {
      await app.close();
    });

    it('ignores X-Forwarded-For, so a client cannot dodge the limit by changing it', async () => {
      await request(app.getHttpServer()).get('/ping').set('X-Forwarded-For', '203.0.113.1').expect(200);
      await request(app.getHttpServer()).get('/ping').set('X-Forwarded-For', '203.0.113.2').expect(200);
      await request(app.getHttpServer()).get('/ping').set('X-Forwarded-For', '203.0.113.3').expect(429);
    });
  });
});

describe('the throttle on AI routes', () => {
  let app: INestApplication;
  const fillText = jest.fn(async () => ({ fields: {} }));

  beforeAll(async () => {
    app = await boot({
      controllers: [VoiceFillController],
      providers: [{ provide: VoiceFillService, useValue: { fillText } }],
    });
  });
  afterAll(async () => {
    await app.close();
  });

  it(`answers 429 to request ${AI_THROTTLE_LIMIT + 1} in a minute on a model-calling route`, async () => {
    const typed = () =>
      request(app.getHttpServer())
        .post('/voice-fill/visit-consultation/text')
        .set('Content-Type', 'application/json')
        .send({ text: 'BP 120 by 80' });

    const statuses: number[] = [];
    for (let i = 0; i < AI_THROTTLE_LIMIT + 1; i++) statuses.push((await typed()).status);

    expect(statuses.slice(0, AI_THROTTLE_LIMIT).every((status) => status !== 429)).toBe(true);
    expect(statuses[AI_THROTTLE_LIMIT]).toBe(429);
  });

  it.each([
    [VisitsController, ['transcribeAudio', 'startLiveTranscription', 'splitTranscriptSpeakers', 'transcribeHealth', 'autofillLabsFromImage', 'translateTexts']],
    [VoiceFillController, ['fill', 'fillText']],
    [PharmacyAgentController, ['sendMessage']],
    [WhatsAppTemplatesController, ['generate']],
    [PharmacyPurchaseInvoiceController, ['extractPages', 'importPages', 'extractFromDocument', 'importFromDocument', 'locateSources']],
  ])('puts the AI limit on every model-calling route of %p', (controller, handlers) => {
    for (const handler of handlers) {
      const route = (controller.prototype as any)[handler];
      expect([handler, Reflect.getMetadata(`${THROTTLER_LIMIT}default`, route)]).toEqual([handler, AI_THROTTLE_LIMIT]);
      expect([handler, Reflect.getMetadata(`${THROTTLER_TTL}default`, route)]).toEqual([handler, 60_000]);
    }
  });
});

describe('the throttle on bulk exports', () => {
  it.each([
    [{ export: 'true' }, true],
    [{ format: 'xlsx' }, true],
    [{ format: 'csv', search: 'a' }, true],
    [{ export: 'false' }, false],
    [{ export: ['true', 'true'] }, false],
    [{ format: 'pdf' }, false],
    [{ format: 'A5' }, false],
    [{ page: '2' }, false],
    [{}, false],
  ])('treats query %j as a file export: %p', (query, expected) => {
    expect(isFileExportRequest(exportContext(query))).toBe(expected);
  });

  describe('on the patients list, which is also the normal listing route', () => {
    let app: INestApplication;
    const findAll = jest.fn(async () => ({ data: [] }));
    const exportAll = jest.fn(async () => ({ data: [] }));

    beforeAll(async () => {
      app = await boot({
        controllers: [PatientsController],
        providers: [{ provide: PatientsService, useValue: { findAll, exportAll } }],
      });
    });
    afterAll(async () => {
      await app.close();
    });

    it(`counts only export=true, answering 429 to request ${EXPORT_THROTTLE_LIMIT + 1}`, async () => {
      for (let i = 0; i < EXPORT_THROTTLE_LIMIT * 3; i++) {
        await request(app.getHttpServer()).get('/patients?page=1&limit=10').expect(200);
      }
      for (let i = 0; i < EXPORT_THROTTLE_LIMIT; i++) {
        await request(app.getHttpServer()).get('/patients?export=true').expect(200);
      }
      await request(app.getHttpServer()).get('/patients?export=true').expect(429);
      await request(app.getHttpServer()).get('/patients?page=2&limit=10').expect(200);
    });
  });

  describe('on a route that exists only to export', () => {
    let app: INestApplication;
    const exportLogs = jest.fn(async () => 'id,action\n');
    const findAll = jest.fn(async () => ({ data: [] }));

    beforeAll(async () => {
      app = await boot({
        controllers: [AuditLogsController],
        providers: [{ provide: AuditLogsService, useValue: { exportLogs, findAll } }],
      });
    });
    afterAll(async () => {
      await app.close();
    });

    it(`answers 429 to request ${EXPORT_THROTTLE_LIMIT + 1} on both audit export routes, leaving the list alone`, async () => {
      for (let i = 0; i < EXPORT_THROTTLE_LIMIT; i++) {
        await request(app.getHttpServer()).get('/audit-logs/export').expect(200);
        await request(app.getHttpServer()).get('/audit-logs/export/json').expect(200);
      }
      await request(app.getHttpServer()).get('/audit-logs/export').expect(429);
      await request(app.getHttpServer()).get('/audit-logs/export/json').expect(429);
      await request(app.getHttpServer()).get('/audit-logs').expect(200);
    });
  });

  it.each([
    [AuditLogsController, ['exportLogs', 'exportLogsJSON']],
    [ReportsController, ['exportReport']],
    [InventoryPurchaseActionsController, ['registerExport']],
  ])('puts the export limit on every export-only route of %p', (controller, handlers) => {
    for (const handler of handlers) {
      const route = (controller.prototype as any)[handler];
      expect([handler, Reflect.getMetadata(`${THROTTLER_LIMIT}default`, route)]).toEqual([handler, EXPORT_THROTTLE_LIMIT]);
      expect([handler, Reflect.getMetadata(`${THROTTLER_TTL}default`, route)]).toEqual([handler, 60_000]);
    }
  });
});
