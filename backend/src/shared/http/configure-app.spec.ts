import { Controller, Get } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import request from 'supertest';
import { configureApp } from './configure-app';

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
