import { Controller, Get } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import request from 'supertest';
import { configureApp } from './configure-app';
import { setupSwagger, swaggerEnabled } from './swagger';

@Controller()
class PingController {
  @Get('ping')
  ping() {
    return { ok: true };
  }
}

describe('the configured application', () => {
  let app: NestExpressApplication;
  let root: string;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'configure-app-'));
    for (const file of [
      'uploads/patients/patient-1/20261201/photo.png',
      'uploads/visits/page.html',
      'uploads/tmp/transcribe/payload.svg',
      'uploads/pharmacy-agent/session-1/invoice.pdf',
    ]) {
      mkdirSync(join(root, file, '..'), { recursive: true });
      writeFileSync(join(root, file), '<html><script>alert(document.domain)</script></html>');
    }
    jest.spyOn(process, 'cwd').mockReturnValue(root);
    const module = await Test.createTestingModule({ controllers: [PingController] }).compile();
    app = module.createNestApplication<NestExpressApplication>({ logger: false });
    configureApp(app);
    await app.init();
  });

  afterAll(async () => {
    await app.close();
    jest.restoreAllMocks();
    rmSync(root, { recursive: true, force: true });
  });

  it('answers its API routes', async () => {
    await request(app.getHttpServer()).get('/ping').expect(200, { ok: true });
  });

  it('grants credentialed CORS only to the clinic frontend', async () => {
    const own = await request(app.getHttpServer()).get('/ping').set('Origin', 'http://localhost:3000');
    const foreign = await request(app.getHttpServer()).get('/ping').set('Origin', 'https://evil.example');

    expect(own.headers['access-control-allow-origin']).toBe('http://localhost:3000');
    expect(own.headers['access-control-allow-credentials']).toBe('true');
    expect(foreign.headers['access-control-allow-origin']).toBeUndefined();
  });

  it.each([
    '/uploads/patients/patient-1/20261201/photo.png',
    '/uploads/visits/page.html',
    '/uploads/tmp/transcribe/payload.svg',
    '/uploads/pharmacy-agent/session-1/invoice.pdf',
  ])('does not serve %s to anyone', async path => {
    const response = await request(app.getHttpServer()).get(path);

    expect(response.status).toBe(404);
    expect(response.text).not.toContain('<script>');
  });
});

describe('the security headers on every response', () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    const module = await Test.createTestingModule({ controllers: [PingController] }).compile();
    app = module.createNestApplication<NestExpressApplication>({ logger: false });
    configureApp(app);
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('adds helmet headers to API responses and hides the framework', async () => {
    const { headers } = await request(app.getHttpServer()).get('/ping').expect(200);

    expect(headers['content-security-policy']).toContain("default-src 'self'");
    expect(headers['content-security-policy']).toContain("object-src 'none'");
    expect(headers['content-security-policy']).toContain("frame-ancestors 'self'");
    expect(headers['x-content-type-options']).toBe('nosniff');
    expect(headers['strict-transport-security']).toMatch(/^max-age=\d+/);
    expect(headers['x-frame-options']).toBe('SAMEORIGIN');
    expect(headers['cross-origin-resource-policy']).toBe('same-origin');
    expect(headers['x-powered-by']).toBeUndefined();
  });

  it('adds them to 404 answers too', async () => {
    const { headers } = await request(app.getHttpServer()).get('/nothing-here').expect(404);

    expect(headers['x-content-type-options']).toBe('nosniff');
    expect(headers['content-security-policy']).toContain("default-src 'self'");
  });

  it('still answers a preflight from the clinic frontend with its CORS grant', async () => {
    const preflight = await request(app.getHttpServer())
      .options('/ping')
      .set('Origin', 'http://localhost:3000')
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'content-type,authorization,idempotency-key')
      .expect(204);

    expect(preflight.headers['access-control-allow-origin']).toBe('http://localhost:3000');
    expect(preflight.headers['access-control-allow-credentials']).toBe('true');
    expect(preflight.headers['access-control-allow-methods']).toContain('POST');
    expect(preflight.headers['access-control-allow-headers']).toMatch(/idempotency-key/i);
    expect(preflight.headers['x-content-type-options']).toBe('nosniff');
  });

  it('still refuses a preflight from a foreign origin', async () => {
    const preflight = await request(app.getHttpServer())
      .options('/ping')
      .set('Origin', 'https://evil.example')
      .set('Access-Control-Request-Method', 'POST');

    expect(preflight.headers['access-control-allow-origin']).toBeUndefined();
  });
});

describe('the API documentation page', () => {
  const info = { title: 'Docs test', description: 'for tests' };
  const boot = async (env: NodeJS.ProcessEnv) => {
    const module = await Test.createTestingModule({ controllers: [PingController] }).compile();
    const app = module.createNestApplication<NestExpressApplication>({ logger: false });
    configureApp(app);
    setupSwagger(app, info, env);
    await app.init();
    return app;
  };

  it.each([
    [{ NODE_ENV: 'production' }, false],
    [{ NODE_ENV: 'production', ENABLE_SWAGGER: 'false' }, false],
    [{ NODE_ENV: 'production', ENABLE_SWAGGER: 'TRUE' }, false],
    [{ NODE_ENV: 'production', ENABLE_SWAGGER: '1' }, false],
    [{ NODE_ENV: 'production', ENABLE_SWAGGER: 'true' }, true],
    [{ NODE_ENV: 'development' }, true],
    [{ NODE_ENV: 'test' }, true],
    [{}, true],
  ])('decides for %j that it is mounted: %p', (env, mounted) => {
    expect(swaggerEnabled(env)).toBe(mounted);
  });

  it('answers 404 for /docs, /docs-json and /docs-yaml in production without ENABLE_SWAGGER', async () => {
    const app = await boot({ NODE_ENV: 'production' });
    try {
      for (const path of ['/docs', '/docs/', '/docs-json', '/docs-yaml', '/docs/swagger-ui-init.js']) {
        await request(app.getHttpServer()).get(path).expect(404);
      }
      await request(app.getHttpServer()).get('/ping').expect(200);
    } finally {
      await app.close();
    }
  });

  it('serves a working /docs page in production when ENABLE_SWAGGER is true', async () => {
    const app = await boot({ NODE_ENV: 'production', ENABLE_SWAGGER: 'true' });
    try {
      const page = await request(app.getHttpServer()).get('/docs').expect(200);

      expect(page.headers['content-type']).toMatch(/text\/html/);
      expect(page.text).toContain('swagger-ui');
      expect(page.headers['content-security-policy']).toContain("script-src 'self'");
      expect(page.headers['x-content-type-options']).toBe('nosniff');
      await request(app.getHttpServer()).get('/docs-json').expect(200).expect((res) => {
        expect(res.body.info.title).toBe('Docs test');
        expect(res.body.paths['/ping']).toBeDefined();
      });
    } finally {
      await app.close();
    }
  });

  it('needs nothing the page security policy forbids: no inline script, and every asset comes from the same origin', async () => {
    const app = await boot({ NODE_ENV: 'development' });
    try {
      const page = await request(app.getHttpServer()).get('/docs').expect(200);
      const csp = page.headers['content-security-policy'];
      const scripts = [...page.text.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)];
      const assets = [...page.text.matchAll(/(?:src|href)=["']?(\.\/[^"'\s>]+)/g)].map((match) => match[1]);

      expect(csp).toContain("script-src 'self'");
      expect(csp).toContain("style-src 'self' https: 'unsafe-inline'");
      expect(scripts.length).toBeGreaterThan(0);
      for (const [, attributes, body] of scripts) {
        expect(attributes).toMatch(/\bsrc=/);
        expect(body.trim()).toBe('');
      }
      expect(assets.length).toBeGreaterThanOrEqual(5);
      for (const asset of assets) {
        await request(app.getHttpServer()).get(`/docs/${asset.replace('./', '')}`).expect(200);
      }
    } finally {
      await app.close();
    }
  });
});
