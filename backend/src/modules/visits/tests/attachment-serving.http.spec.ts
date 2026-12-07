import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import request from 'supertest';
import { JwtAuthGuard } from '../../../shared/guards/jwt-auth.guard';
import { ReviewBookingService } from '../review-booking';
import { VisitsController } from '../visits.controller';
import { VisitsService } from '../visits.service';

jest.mock('file-type', () => ({ fileTypeFromBuffer: jest.fn() }));

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const GIF = Buffer.from('GIF89a-synthetic');
const SECRET = Buffer.from('<html><script>alert(document.cookie)</script></html>');
const TODAY = new Date().toISOString().slice(0, 10).replace(/-/g, '');

interface StoredVisit { branchId: string; attachments: string | null; version: number }

describe('stored attachments are served only through authenticated routes', () => {
  let app: INestApplication;
  let appRoot: string;
  let visits: Record<string, StoredVisit>;
  let patients: Record<string, string>;
  let dbPhotos: Record<string, { visitId: string; branchId: string; contentType: string; data: Uint8Array }>;
  let draftPhotos: Record<string, { patientId: string; dateStr: string; contentType: string; data: Uint8Array }>;

  const file = (relative: string, bytes: Buffer) => {
    mkdirSync(join(appRoot, relative, '..'), { recursive: true });
    writeFileSync(join(appRoot, relative), bytes);
  };

  beforeAll(async () => {
    const db: any = {
      visit: {
        findFirst: async ({ where }: any) => {
          const stored = visits[where.id];
          return stored && { id: where.id, ...stored, patient: { branchId: stored.branchId }, doctor: { branchId: stored.branchId } };
        },
        update: async ({ where, data }: any) => {
          visits[where.id].attachments = data.attachments;
          visits[where.id].version += 1;
          return { version: visits[where.id].version };
        },
      },
      visitAttachment: {
        findMany: async () => [],
        findFirst: async ({ where }: any) => {
          const photo = dbPhotos[where.id];
          return photo && photo.visitId === where.visitId && photo.branchId === where.visit.patient.branchId ? photo : null;
        },
        delete: async () => undefined,
      },
      patient: { findFirst: async ({ where }: any) => (patients[where.id] === where.branchId ? { id: where.id } : null) },
      draftAttachment: {
        findMany: async () => [],
        findFirst: async ({ where }: any) => {
          const photo = draftPhotos[where.id];
          return photo && photo.patientId === where.patientId && photo.dateStr === where.dateStr ? photo : null;
        },
      },
      $queryRaw: async () => [],
      $transaction: async (work: (tx: unknown) => unknown) => work(db),
    };
    const module = await Test.createTestingModule({
      controllers: [VisitsController],
      providers: [
        { provide: VisitsService, useValue: new VisitsService(db) },
        { provide: ReviewBookingService, useValue: {} },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: () => true })
      .compile();
    app = module.createNestApplication();
    app.use((req: any, _res: unknown, next: () => void) => {
      req.user = { id: 'doctor-a', branchId: 'branch-a', role: 'DOCTOR' };
      next();
    });
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    appRoot = mkdtempSync(join(tmpdir(), 'attachment-serving-'));
    jest.spyOn(process, 'cwd').mockReturnValue(appRoot);
    patients = { 'patient-a': 'branch-a', 'patient-b': 'branch-b' };
    visits = {
      'visit-a': { branchId: 'branch-a', version: 3, attachments: JSON.stringify(['/uploads/visits/front.png', '/uploads/visits/old.gif']) },
      'visit-b': { branchId: 'branch-b', version: 1, attachments: JSON.stringify(['/uploads/visits/other-branch.png']) },
    };
    dbPhotos = {};
    draftPhotos = {};
    file('uploads/visits/front.png', PNG);
    file('uploads/visits/old.gif', GIF);
    file('uploads/visits/other-branch.png', Buffer.from('another branch'));
    file('uploads/visits/unlisted.png', Buffer.from('not on this visit'));
    file(`uploads/patients/patient-a/${TODAY}/draft.png`, PNG);
    file(`uploads/patients/patient-b/${TODAY}/draft.png`, Buffer.from('another branch draft'));
  });

  afterEach(() => {
    jest.restoreAllMocks();
    rmSync(appRoot, { recursive: true, force: true });
  });

  const get = (url: string) => request(app.getHttpServer()).get(url).buffer().parse((res, done) => {
    const chunks: Buffer[] = [];
    res.on('data', (chunk: Buffer) => chunks.push(chunk));
    res.on('end', () => done(null, Buffer.concat(chunks)));
  });

  const expectSafeHeaders = (headers: Record<string, string>, type: string) => {
    expect(headers['content-type']).toBe(type);
    expect(headers['x-content-type-options']).toBe('nosniff');
    expect(headers['content-disposition']).toBe('attachment');
    expect(headers['cache-control']).toBe('private, no-store');
  };

  describe('lists', () => {
    it('hand out API URLs for legacy visit and draft photos, never /uploads paths', async () => {
      const visitList = await request(app.getHttpServer()).get('/visits/visit-a/photos').expect(200);
      expect(visitList.body.attachments.sort()).toEqual([
        '/visits/visit-a/photos/legacy/front.png',
        '/visits/visit-a/photos/legacy/old.gif',
      ]);
      const draftList = await request(app.getHttpServer()).get('/visits/photos/draft/patient-a').expect(200);
      expect(draftList.body.attachments).toEqual([`/visits/photos/draft/patient-a/${TODAY}/legacy/draft.png`]);
      expect(JSON.stringify([visitList.body, draftList.body])).not.toContain('/uploads/');
    });
  });

  describe('GET /visits/:id/photos/legacy/:filename', () => {
    it('returns the bytes of a listed photo with the safe header policy', async () => {
      const png = await get('/visits/visit-a/photos/legacy/front.png').expect(200);
      expect(png.body).toEqual(PNG);
      expectSafeHeaders(png.headers, 'image/png');
      const gif = await get('/visits/visit-a/photos/legacy/old.gif').expect(200);
      expect(gif.body).toEqual(GIF);
      expectSafeHeaders(gif.headers, 'image/gif');
    });

    it('hides another branch’s visit and its files', async () => {
      await get('/visits/visit-b/photos/legacy/other-branch.png').expect(404);
      await get('/visits/missing/photos/legacy/front.png').expect(404);
    });

    it('hides a file that exists on disk but is not on this visit', async () => {
      await get('/visits/visit-a/photos/legacy/unlisted.png').expect(404);
      await get('/visits/visit-a/photos/legacy/other-branch.png').expect(404);
    });

    it.each([
      '..%2F..%2Fsecret.png',
      '%2e%2e%2fsecret.png',
      '..%2Fvisits%2Ffront.png',
      '%2Fetc%2Fpasswd',
      'front.png%00.html',
    ])('rejects the traversal filename %s', async filename => {
      file('secret.png', SECRET);
      await get(`/visits/visit-a/photos/legacy/${filename}`).expect(404);
    });

    it('never serves a listed path that escapes the visit folder or is not an image', async () => {
      file('uploads/visits/payload.html', SECRET);
      file('uploads/visits/payload.svg', SECRET);
      file('secret.png', SECRET);
      visits['visit-a'].attachments = JSON.stringify([
        '/uploads/visits/payload.html',
        '/uploads/visits/payload.svg',
        '/uploads/visits/../../secret.png',
        '/uploads/visits/front.png',
      ]);
      await get('/visits/visit-a/photos/legacy/payload.html').expect(404);
      await get('/visits/visit-a/photos/legacy/payload.svg').expect(404);
      await get('/visits/visit-a/photos/legacy/secret.png').expect(404);
      const list = await request(app.getHttpServer()).get('/visits/visit-a/photos').expect(200);
      expect(list.body.attachments).toEqual(['/visits/visit-a/photos/legacy/front.png']);
      await get('/visits/visit-a/photos/legacy/front.png').expect(200);
    });
  });

  describe('GET /visits/photos/draft/:patientId/:dateStr/legacy/:filename', () => {
    it('returns a legacy draft photo with the safe header policy', async () => {
      const response = await get(`/visits/photos/draft/patient-a/${TODAY}/legacy/draft.png`).expect(200);
      expect(response.body).toEqual(PNG);
      expectSafeHeaders(response.headers, 'image/png');
    });

    it('hides another branch’s patient, other dates, unknown files and traversal', async () => {
      file('secret.png', SECRET);
      await get(`/visits/photos/draft/patient-b/${TODAY}/legacy/draft.png`).expect(404);
      await get(`/visits/photos/draft/patient-a/19990101/legacy/draft.png`).expect(404);
      await get(`/visits/photos/draft/patient-a/${TODAY}/legacy/missing.png`).expect(404);
      await get(`/visits/photos/draft/patient-a/${TODAY}/legacy/..%2F..%2F..%2F..%2Fsecret.png`).expect(404);
      await get(`/visits/photos/draft/patient-a/..%2F..%2F/legacy/secret.png`).expect(404);
    });
  });

  describe('database-backed photos', () => {
    it.each([
      ['text/html', 'application/octet-stream'],
      ['image/svg+xml', 'application/octet-stream'],
      ['image/png; charset=utf-8', 'image/png'],
      ['IMAGE/JPEG', 'image/jpeg'],
      ['image/webp', 'image/webp'],
    ])('serve stored type %s as %s with the safe header policy', async (stored, served) => {
      dbPhotos['photo-1'] = { visitId: 'visit-a', branchId: 'branch-a', contentType: stored, data: new Uint8Array(PNG) };
      draftPhotos['draft-1'] = { patientId: 'patient-a', dateStr: TODAY, contentType: stored, data: new Uint8Array(PNG) };
      const visitPhoto = await get('/visits/visit-a/photos/photo-1').expect(200);
      expect(visitPhoto.body).toEqual(PNG);
      expectSafeHeaders(visitPhoto.headers, served);
      const draftPhoto = await get(`/visits/photos/draft/patient-a/${TODAY}/draft-1`).expect(200);
      expectSafeHeaders(draftPhoto.headers, served);
    });

    it('still hides another branch’s photo', async () => {
      dbPhotos['photo-2'] = { visitId: 'visit-b', branchId: 'branch-b', contentType: 'image/png', data: new Uint8Array(PNG) };
      await get('/visits/visit-b/photos/photo-2').expect(404);
    });
  });

  describe('DELETE /visits/:id/photos/legacy/:filename', () => {
    it('removes a listed legacy photo and its file, and the list stops showing it', async () => {
      const response = await request(app.getHttpServer()).delete('/visits/visit-a/photos/legacy/front.png').expect(200);
      expect(response.body.visitVersion).toBe(4);
      expect(response.body.attachments).toEqual(['/visits/visit-a/photos/legacy/old.gif']);
      expect(existsSync(join(appRoot, 'uploads/visits/front.png'))).toBe(false);
      await get('/visits/visit-a/photos/legacy/front.png').expect(404);
    });

    it('does not delete another branch’s photo or one that is not on the visit', async () => {
      await request(app.getHttpServer()).delete('/visits/visit-b/photos/legacy/other-branch.png').expect(404);
      await request(app.getHttpServer()).delete('/visits/visit-a/photos/legacy/unlisted.png').expect(404);
      await request(app.getHttpServer()).delete('/visits/visit-a/photos/legacy/..%2Funlisted.png').expect(404);
      expect(existsSync(join(appRoot, 'uploads/visits/other-branch.png'))).toBe(true);
      expect(existsSync(join(appRoot, 'uploads/visits/unlisted.png'))).toBe(true);
    });

    it('no longer deletes from a url in the request body', async () => {
      const response = await request(app.getHttpServer()).delete('/visits/visit-a/photos/legacy').send({ url: '/uploads/visits/front.png' });
      expect(response.status).toBe(404);
      expect(existsSync(join(appRoot, 'uploads/visits/front.png'))).toBe(true);
    });
  });
});
