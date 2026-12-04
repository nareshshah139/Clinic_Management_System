import { INestApplication } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { PrismaClient, User } from '@prisma/client';
import { createHash, randomBytes, randomUUID } from 'crypto';
import { execFileSync } from 'child_process';
import { google } from 'googleapis';
import { resolve } from 'path';
import request from 'supertest';
import { decryptToken } from '../../shared/crypto/token-cipher';
import { PrismaService } from '../../shared/database/prisma.service';
import { JwtAuthGuard } from '../../shared/guards/jwt-auth.guard';
import { RolesGuard } from '../../shared/guards/roles.guard';
import { GoogleCalendarController } from './google-calendar.controller';
import { GoogleCalendarService } from './google-calendar.service';

const REFRESH_TOKEN = '1//0g-synthetic-refresh-token';
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

const databaseTests = process.env.TOKEN_ENCRYPTION_TEST_DATABASE_URL ? describe : describe.skip;
databaseTests('Google Calendar linking against PostgreSQL', () => {
  const schema = `google_calendar_${randomUUID().replaceAll('-', '')}`;
  const savedEnv = { ...process.env };
  let admin: PrismaClient;
  let db: PrismaClient;
  let created = false;
  let app: INestApplication;
  let service: GoogleCalendarService;
  let branchA: string;
  let branchB: string;
  let doctor: User;
  let receptionist: User;
  let colleague: User;
  let outsider: User;
  let getToken: jest.SpyInstance;
  let setCredentials: jest.SpyInstance;
  let eventsInsert: jest.Mock;

  const as = (user: User) => (req: request.Test) => req.set('x-test-user', user.id);
  const http = (user: User) => ({
    get: (url: string) => as(user)(request(app.getHttpServer()).get(url)),
    post: (url: string) => as(user)(request(app.getHttpServer()).post(url)),
  });
  const begin = async (user: User, redirect?: string) => {
    const res = await http(user)
      .get(`/google-calendar/auth-url${redirect === undefined ? '' : `?redirect=${encodeURIComponent(redirect)}`}`)
      .expect(200);
    const url = new URL(res.body.url);
    return { url, state: url.searchParams.get('state') as string };
  };
  const stored = (user: User) => db.user.findUniqueOrThrow({ where: { id: user.id } });
  const expectNotLinked = async (user: User) => {
    const row = await stored(user);
    expect(row.googleRefreshToken).toBeNull();
    expect(row.googleCalendarId).toBeNull();
  };

  beforeAll(async () => {
    Object.assign(process.env, {
      GCAL_CLIENT_ID: 'synthetic-client',
      GCAL_CLIENT_SECRET: 'synthetic-secret',
      GCAL_REDIRECT_URI: 'https://clinic.example/dashboard/appointments/google-callback',
      TOKEN_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
    });
    const url = new URL(process.env.TOKEN_ENCRYPTION_TEST_DATABASE_URL!);
    if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) throw new Error('Tests require local PostgreSQL');
    url.searchParams.set('schema', 'public');
    admin = new PrismaClient({ datasourceUrl: url.toString() });
    await admin.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
    created = true;
    url.searchParams.set('schema', schema);
    execFileSync(process.execPath, [require.resolve('prisma/build/index.js'), 'db', 'push', '--skip-generate', '--schema', resolve('prisma/schema.prisma')], {
      env: { ...process.env, DATABASE_URL: url.toString() },
      stdio: 'pipe',
    });
    db = new PrismaClient({ datasourceUrl: url.toString() });
    branchA = (await db.branch.create({ data: { name: 'SYNTHETIC A', address: 'Test' } })).id;
    branchB = (await db.branch.create({ data: { name: 'SYNTHETIC B', address: 'Test' } })).id;
    const user = (branchId: string, role: 'DOCTOR' | 'RECEPTION', label: string) =>
      db.user.create({ data: { branchId, firstName: label, lastName: 'Synthetic', email: `${label}.${randomUUID()}@example.invalid`, password: 'NO_LOGIN', role } });
    doctor = await user(branchA, 'DOCTOR', 'doctor');
    colleague = await user(branchA, 'DOCTOR', 'colleague');
    receptionist = await user(branchA, 'RECEPTION', 'reception');
    outsider = await user(branchB, 'DOCTOR', 'outsider');

    const module = await Test.createTestingModule({
      controllers: [GoogleCalendarController],
      providers: [GoogleCalendarService, { provide: PrismaService, useValue: db }],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: () => true })
      .compile();
    app = module.createNestApplication();
    app.use(async (req: any, _res: unknown, next: () => void) => {
      const id = req.headers['x-test-user'];
      const found = id ? await db.user.findUnique({ where: { id } }) : null;
      req.user = found && { id: found.id, userId: found.id, email: found.email, role: found.role, branchId: found.branchId };
      next();
    });
    app.useGlobalGuards(new RolesGuard(new Reflector()));
    await app.init();
    service = module.get(GoogleCalendarService);
  }, 120000);

  afterAll(async () => {
    await app?.close();
    await db?.$disconnect();
    if (created) await admin.$executeRawUnsafe(`DROP SCHEMA "${schema}" CASCADE`);
    await admin?.$disconnect();
    for (const key of ['GCAL_CLIENT_ID', 'GCAL_CLIENT_SECRET', 'GCAL_REDIRECT_URI', 'TOKEN_ENCRYPTION_KEY']) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
  });

  beforeEach(async () => {
    getToken = jest
      .spyOn(google.auth.OAuth2.prototype, 'getToken')
      .mockImplementation((async () => ({ tokens: { refresh_token: REFRESH_TOKEN, access_token: 'access' } })) as any);
    setCredentials = jest.spyOn(google.auth.OAuth2.prototype, 'setCredentials');
    eventsInsert = jest.fn(async () => ({ data: { id: 'google-event-1' } }));
    jest.spyOn(google, 'calendar').mockImplementation((() => ({
      calendars: { get: async () => ({ data: { id: 'primary', summary: 'Dr Synthetic' } }) },
      events: { insert: eventsInsert, patch: jest.fn(), delete: jest.fn() },
    })) as any);
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await db.appointment.deleteMany({});
    await db.googleCalendarAuthState.deleteMany({});
    await db.user.updateMany({ data: { googleRefreshToken: null, googleCalendarId: null } });
  });

  describe('starting a connection', () => {
    it('hands Google a random nonce, never the redirect, and keeps only its hash for 10 minutes', async () => {
      const before = Date.now();
      const { url, state } = await begin(doctor, '/dashboard/patients');

      expect(state).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(url.href).not.toContain('patients');
      const row = await db.googleCalendarAuthState.findUniqueOrThrow({ where: { userId: doctor.id } });
      expect(row).toMatchObject({ userId: doctor.id, branchId: branchA, stateHash: sha256(state), redirectPath: '/dashboard/patients' });
      expect(JSON.stringify(row)).not.toContain(state);
      const ttl = row.expiresAt.getTime() - before;
      expect(ttl).toBeGreaterThan(9 * 60_000);
      expect(ttl).toBeLessThanOrEqual(10 * 60_000 + 5_000);
    });

    it('issues a different nonce every time and a newer one replaces the older', async () => {
      const first = await begin(doctor);
      const second = await begin(doctor);
      expect(second.state).not.toBe(first.state);
      expect(await db.googleCalendarAuthState.count({ where: { userId: doctor.id } })).toBe(1);

      await http(doctor).post('/google-calendar/exchange').send({ code: 'c', state: first.state }).expect(400);
      await expectNotLinked(doctor);
      await http(doctor).post('/google-calendar/exchange').send({ code: 'c', state: second.state }).expect(201);
    });

    it('reports Google Calendar as unconfigured, and refuses to start, without the encryption key', async () => {
      const key = process.env.TOKEN_ENCRYPTION_KEY;
      delete process.env.TOKEN_ENCRYPTION_KEY;
      try {
        expect((await http(doctor).get('/google-calendar/configured').expect(200)).body).toEqual({ configured: false });
        await http(doctor).get('/google-calendar/auth-url').expect(400);
        expect(await db.googleCalendarAuthState.count()).toBe(0);
      } finally {
        process.env.TOKEN_ENCRYPTION_KEY = key;
      }
      expect((await http(doctor).get('/google-calendar/configured').expect(200)).body).toEqual({ configured: true });
    });
  });

  describe('completing a connection', () => {
    it('links the calendar and stores only the encrypted refresh token', async () => {
      const { state } = await begin(doctor);
      const res = await http(doctor).post('/google-calendar/exchange').send({ code: 'auth-code', state }).expect(201);

      expect(res.body).toMatchObject({ success: true, calendarId: 'primary', redirect: '/dashboard/appointments' });
      expect(getToken).toHaveBeenCalledWith('auth-code');
      const row = await stored(doctor);
      expect(row.googleRefreshToken).toMatch(/^enc:v1:/);
      expect(row.googleRefreshToken).not.toContain(REFRESH_TOKEN);
      expect(decryptToken(row.googleRefreshToken!)).toBe(REFRESH_TOKEN);
      expect(row.googleCalendarId).toBe('primary');
      expect((await http(doctor).get('/google-calendar/status').expect(200)).body).toMatchObject({ connected: true, calendarId: 'primary' });
      expect(JSON.stringify((await http(doctor).get('/google-calendar/status').expect(200)).body)).not.toContain(REFRESH_TOKEN);
    });

    it.each([
      ['no state', undefined],
      ['an empty state', ''],
      ['an unrelated state', 'not-the-issued-state'],
      ['a non-string state', ['a', 'b']],
    ])('rejects %s and links nothing', async (_name, bad) => {
      const { state } = await begin(doctor);
      await http(doctor).post('/google-calendar/exchange').send({ code: 'auth-code', state: bad }).expect(400);
      await expectNotLinked(doctor);
      await http(doctor).post('/google-calendar/exchange').send({ code: 'auth-code', state }).expect(201);
    });

    it('rejects a connection that was never started', async () => {
      await http(doctor).post('/google-calendar/exchange').send({ code: 'auth-code', state: randomBytes(32).toString('base64url') }).expect(400);
      expect(getToken).not.toHaveBeenCalled();
      await expectNotLinked(doctor);
    });

    it('rejects an expired state and links nothing', async () => {
      const { state } = await begin(doctor);
      await db.googleCalendarAuthState.update({ where: { userId: doctor.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
      await http(doctor).post('/google-calendar/exchange').send({ code: 'auth-code', state }).expect(400);
      expect(getToken).not.toHaveBeenCalled();
      await expectNotLinked(doctor);
    });

    it("rejects another user's state, leaves that user's connection intact, and links nothing", async () => {
      const victim = await begin(doctor);
      const attacker = await begin(colleague);

      await http(doctor).post('/google-calendar/exchange').send({ code: 'attacker-code', state: attacker.state }).expect(400);
      await expectNotLinked(doctor);
      await expectNotLinked(colleague);
      expect(getToken).not.toHaveBeenCalled();

      await http(receptionist).post('/google-calendar/exchange').send({ code: 'attacker-code', state: victim.state }).expect(400);
      await expectNotLinked(receptionist);

      await http(doctor).post('/google-calendar/exchange').send({ code: 'real-code', state: victim.state }).expect(201);
      expect((await stored(doctor)).googleRefreshToken).toMatch(/^enc:v1:/);
    });

    it("rejects a state issued for another branch's session of the same user", async () => {
      const { state } = await begin(doctor);
      await db.googleCalendarAuthState.update({ where: { userId: doctor.id }, data: { branchId: branchB } });
      await http(doctor).post('/google-calendar/exchange').send({ code: 'auth-code', state }).expect(400);
      expect(getToken).not.toHaveBeenCalled();
      await expectNotLinked(doctor);
    });

    it('accepts a state only once', async () => {
      const { state } = await begin(doctor);
      await http(doctor).post('/google-calendar/exchange').send({ code: 'auth-code', state }).expect(201);
      await db.user.update({ where: { id: doctor.id }, data: { googleRefreshToken: null, googleCalendarId: null } });

      await http(doctor).post('/google-calendar/exchange').send({ code: 'auth-code', state }).expect(400);
      await expectNotLinked(doctor);
      expect(getToken).toHaveBeenCalledTimes(1);
    });

    it('lets exactly one of two simultaneous requests with the same state through', async () => {
      const { state } = await begin(doctor);
      const results = await Promise.all([
        http(doctor).post('/google-calendar/exchange').send({ code: 'auth-code', state }),
        http(doctor).post('/google-calendar/exchange').send({ code: 'auth-code', state }),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([201, 400]);
      expect(getToken).toHaveBeenCalledTimes(1);
    });

    it('keeps the stored link when a failed attempt arrives with a bad state', async () => {
      const { state } = await begin(doctor);
      await http(doctor).post('/google-calendar/exchange').send({ code: 'auth-code', state }).expect(201);
      const linked = (await stored(doctor)).googleRefreshToken;

      await http(doctor).post('/google-calendar/exchange').send({ code: 'other-code', state: 'forged' }).expect(400);
      expect((await stored(doctor)).googleRefreshToken).toBe(linked);
    });

    it('does not consume the state when the code is missing', async () => {
      const { state } = await begin(doctor);
      await http(doctor).post('/google-calendar/exchange').send({ state }).expect(400);
      await http(doctor).post('/google-calendar/exchange').send({ code: 'auth-code', state }).expect(201);
    });
  });

  describe('the browser redirect callback', () => {
    const callback = (user: User, code: string, state: string | undefined) =>
      http(user)
        .get(`/google-calendar/callback?code=${code}${state === undefined ? '' : `&state=${encodeURIComponent(state)}`}`)
        .redirects(0);

    it('sends the browser to the saved local path after linking', async () => {
      const { state } = await begin(doctor, '/dashboard/patients?tab=today');
      const res = await callback(doctor, 'auth-code', state).expect(303);
      expect(res.headers.location).toBe('/dashboard/patients?tab=today');
      expect((await stored(doctor)).googleRefreshToken).toMatch(/^enc:v1:/);
    });

    it.each(['https://evil.example', '//evil.example', '/\\evil.example', 'javascript:alert(1)', '/%2fevil.example', undefined])(
      'ignores the unsafe redirect %j and uses the default page',
      async (unsafe) => {
        const { state } = await begin(doctor, unsafe);
        const res = await callback(doctor, 'auth-code', state).expect(303);
        expect(res.headers.location).toBe('/dashboard/appointments');
        expect((await db.user.findUniqueOrThrow({ where: { id: doctor.id } })).googleRefreshToken).toMatch(/^enc:v1:/);
        await db.user.update({ where: { id: doctor.id }, data: { googleRefreshToken: null, googleCalendarId: null } });
      },
    );

    it('does not treat the state as a redirect target', async () => {
      await begin(doctor);
      const res = await callback(doctor, 'auth-code', 'https://evil.example').expect(400);
      expect(res.headers.location).toBeUndefined();
      await expectNotLinked(doctor);
    });

    it('rejects a callback with a missing, wrong, or replayed state and links nothing', async () => {
      const { state } = await begin(doctor);
      await callback(doctor, 'auth-code', undefined).expect(400);
      await callback(doctor, 'auth-code', 'forged').expect(400);
      await callback(receptionist, 'auth-code', state).expect(400);
      await expectNotLinked(doctor);
      await expectNotLinked(receptionist);

      await callback(doctor, 'auth-code', state).expect(303);
      await db.user.update({ where: { id: doctor.id }, data: { googleRefreshToken: null, googleCalendarId: null } });
      await callback(doctor, 'auth-code', state).expect(400);
      await expectNotLinked(doctor);
    });

    it('returns the saved local path from the exchange too, so the page never uses the state to navigate', async () => {
      const { state } = await begin(doctor, '//evil.example');
      const res = await http(doctor).post('/google-calendar/exchange').send({ code: 'auth-code', state }).expect(201);
      expect(res.body.redirect).toBe('/dashboard/appointments');
    });
  });

  describe("reading another user's connection", () => {
    it('answers 404 without revealing the email for a user in another branch', async () => {
      await db.user.update({ where: { id: outsider.id }, data: { googleRefreshToken: 'x', googleCalendarId: 'primary' } });
      const res = await http(doctor).get(`/google-calendar/status/${outsider.id}`).expect(404);
      expect(JSON.stringify(res.body)).not.toContain(outsider.email);
      expect(JSON.stringify(res.body)).not.toContain('primary');
      await http(doctor).get('/google-calendar/status/does-not-exist').expect(404);
    });

    it('shows a same-branch doctor their connection state, never the token', async () => {
      await db.user.update({ where: { id: colleague.id }, data: { googleRefreshToken: 'enc:v1:secret-material', googleCalendarId: 'primary' } });
      const res = await http(receptionist).get(`/google-calendar/status/${colleague.id}`).expect(200);
      expect(res.body).toEqual({ connected: true, calendarId: 'primary', email: colleague.email });
      expect(JSON.stringify(res.body)).not.toContain('secret-material');
    });
  });

  describe('syncing appointments', () => {
    const bookFor = async (who: User) => {
      const patient = await db.patient.create({ data: { branchId: branchA, name: 'SYNTHETIC Patient', phone: '0000000000', gender: 'FEMALE' } });
      return db.appointment.create({ data: { branchId: branchA, patientId: patient.id, doctorId: who.id, date: new Date('2099-03-02'), slot: '09:00-09:30' } });
    };

    it('uses the decrypted refresh token to talk to Google', async () => {
      const { state } = await begin(doctor);
      await http(doctor).post('/google-calendar/exchange').send({ code: 'auth-code', state }).expect(201);
      const appointment = await bookFor(doctor);

      expect(await service.syncAppointmentEvent(appointment.id, doctor.id)).toEqual({ eventId: 'google-event-1' });
      expect(setCredentials).toHaveBeenLastCalledWith({ refresh_token: REFRESH_TOKEN });
    });

    it('keeps working for a token stored in plaintext before encryption existed, and encrypts it when the doctor reconnects', async () => {
      await db.user.update({ where: { id: doctor.id }, data: { googleRefreshToken: '1//legacy-plaintext', googleCalendarId: 'primary' } });
      const appointment = await bookFor(doctor);
      expect(await service.syncAppointmentEvent(appointment.id, doctor.id)).toEqual({ eventId: 'google-event-1' });
      expect(setCredentials).toHaveBeenLastCalledWith({ refresh_token: '1//legacy-plaintext' });

      getToken.mockImplementation((async () => ({ tokens: { access_token: 'access-only' } })) as any);
      const { state } = await begin(doctor);
      await http(doctor).post('/google-calendar/exchange').send({ code: 'auth-code', state }).expect(201);
      const row = await stored(doctor);
      expect(row.googleRefreshToken).toMatch(/^enc:v1:/);
      expect(decryptToken(row.googleRefreshToken!)).toBe('1//legacy-plaintext');
    });

    it('treats a stored token that can no longer be decrypted as not connected', async () => {
      await db.user.update({ where: { id: doctor.id }, data: { googleRefreshToken: 'enc:v1:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', googleCalendarId: 'primary' } });
      const appointment = await bookFor(doctor);
      const result = await service.syncAppointmentEvent(appointment.id, doctor.id);
      expect(result.error).toMatch(/No connected Google Calendar/);
      expect(eventsInsert).not.toHaveBeenCalled();
    });
  });
});
