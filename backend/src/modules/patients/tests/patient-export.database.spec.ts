import { INestApplication } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { execFileSync } from 'child_process';
import { randomUUID } from 'crypto';
import { resolve } from 'path';
import request from 'supertest';
import { ROLE_PERMISSIONS } from '../../../shared/access/role-permissions';
import { JwtAuthGuard } from '../../../shared/guards/jwt-auth.guard';
import { RolesGuard } from '../../../shared/guards/roles.guard';
import { PatientsController } from '../patients.controller';
import { PatientsService } from '../patients.service';

const databaseTests = process.env.PATIENT_EXPORT_TEST_DATABASE_URL ? describe : describe.skip;
databaseTests('bulk patient export over HTTP on PostgreSQL', () => {
  const schema = `patient_export_${randomUUID().replaceAll('-', '')}`;
  let admin: PrismaClient;
  let db: PrismaClient;
  let app: INestApplication;
  let created = false;

  const staff = {
    owner: { role: 'OWNER' },
    admin: { role: 'ADMIN' },
    manager: { role: 'MANAGER' },
    doctor: { role: 'DOCTOR' },
    nurse: { role: 'NURSE' },
    reception: { role: 'RECEPTION' },
    pharmacist: { role: 'PHARMACIST' },
    accountant: { role: 'ACCOUNTANT' },
    granted: { role: 'RECEPTION', permissions: JSON.stringify(['patients:export']) },
    revoked: { role: 'MANAGER', revokedPermissions: JSON.stringify(['patients:export']) },
  } as const;
  type Staff = keyof typeof staff;

  const get = (path: string, as: Staff) => request(app.getHttpServer()).get(path).set('x-user', as);
  const exports = () => db.auditLog.findMany({ where: { action: 'PATIENTS_EXPORTED' }, orderBy: { timestamp: 'asc' } });

  beforeAll(async () => {
    const url = new URL(process.env.PATIENT_EXPORT_TEST_DATABASE_URL!);
    if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) throw new Error('Tests require local PostgreSQL');
    url.searchParams.set('schema', 'public');
    admin = new PrismaClient({ datasourceUrl: url.toString() });
    await admin.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
    created = true;
    url.searchParams.set('schema', schema);
    execFileSync(process.execPath, [require.resolve('prisma/build/index.js'), 'db', 'push', '--skip-generate', '--schema', resolve('prisma/schema.prisma')],
      { stdio: 'pipe', env: { ...process.env, DATABASE_URL: url.toString() } });
    db = new PrismaClient({ datasourceUrl: url.toString() });

    for (const id of ['branch', 'other-branch']) await db.branch.create({ data: { id, name: id, address: 'Synthetic' } });
    for (const [role, permissions] of Object.entries(ROLE_PERMISSIONS)) {
      await db.role.create({ data: { name: role, permissions: JSON.stringify(permissions), isActive: true } });
    }
    for (const [id, grant] of Object.entries(staff)) {
      await db.user.create({ data: { id, firstName: id, lastName: 'Staff', email: `${id}@example.test`, password: 'NO_LOGIN', branchId: 'branch', ...grant } });
    }
    await db.patient.createMany({
      data: [
        { id: 'p1', name: 'Zainab Quillfeather', gender: 'FEMALE', phone: '9000000001', branchId: 'branch', consultationType: 'OFFLINE' },
        { id: 'p2', name: 'Yusuf Marlowe', gender: 'MALE', phone: '9000000002', branchId: 'branch', consultationType: 'ONLINE' },
        { id: 'p3', name: 'Xena Whitlock', gender: 'FEMALE', phone: '9000000003', branchId: 'branch', consultationType: 'OFFLINE' },
        { id: 'elsewhere', name: 'Wendell Otherbranch', gender: 'MALE', phone: '9000000004', branchId: 'other-branch' },
      ],
    });

    const authenticate = { canActivate: (context: any) => {
      const req = context.switchToHttp().getRequest();
      const id = req.headers['x-user'] as Staff;
      if (!(id in staff)) return false;
      req.user = { id, role: staff[id].role, branchId: 'branch' };
      return true;
    } };
    const module = await Test.createTestingModule({
      controllers: [PatientsController],
      providers: [
        { provide: PatientsService, useValue: new PatientsService(db as any, {} as any, {} as any) },
        { provide: APP_GUARD, useValue: authenticate },
        { provide: APP_GUARD, useClass: RolesGuard },
      ],
    }).overrideGuard(JwtAuthGuard).useValue(authenticate).compile();
    app = module.createNestApplication();
    await app.init();
  }, 120000);

  afterAll(async () => {
    await app?.close();
    await db?.$disconnect();
    if (created) await admin.$executeRawUnsafe(`DROP SCHEMA "${schema}" CASCADE`);
    await admin?.$disconnect();
  });

  afterEach(() => db.auditLog.deleteMany({}));

  describe.each(['reception', 'nurse', 'pharmacist', 'accountant', 'revoked'] as const)('%s without patients:export', (as) => {
    it('is refused the export, receives no patient data and leaves no audit entry', async () => {
      const res = await get('/patients?export=true', as).expect(403);
      expect(JSON.stringify(res.body)).not.toMatch(/Quillfeather|Marlowe|Whitlock|9000000/);
      await get('/patients?export=true&search=Zainab&gender=FEMALE', as).expect(403);
      expect(await exports()).toEqual([]);
    });

    it('still reads the paginated patient list', async () => {
      const res = await get('/patients?page=1&limit=2', as).expect(200);
      expect(res.body.data).toHaveLength(2);
      expect(res.body.meta).toMatchObject({ limit: 2, total: 3 });
      expect(await exports()).toEqual([]);
    });
  });

  describe.each(['owner', 'admin', 'manager', 'doctor', 'granted'] as const)('%s with patients:export', (as) => {
    it('receives every patient of the branch and exactly one audit entry for the export', async () => {
      const res = await get('/patients?export=true&limit=1&page=2', as).expect(200);
      expect(res.body.data.map((p: { id: string }) => p.id).sort()).toEqual(['p1', 'p2', 'p3']);
      expect(res.body.meta).toMatchObject({ page: 1, total: 3 });

      const logged = await exports();
      expect(logged).toHaveLength(1);
      expect(logged[0]).toMatchObject({ userId: as, branchId: 'branch', entity: 'Patient', entityId: 'BULK' });
      expect(JSON.parse(logged[0].newValues!)).toEqual({
        count: 3,
        total: 3,
        filters: { gender: null, consultationType: null, dateRange: null, primaryDoctorId: null, searched: false },
      });
    });
  });

  it('records the filters used but none of the patient data, not even the search text', async () => {
    const res = await get('/patients?export=true&search=Zainab&gender=FEMALE&consultationType=OFFLINE', 'admin').expect(200);
    expect(res.body.data.map((p: { id: string }) => p.id)).toEqual(['p1']);

    const [entry] = await exports();
    expect(JSON.parse(entry.newValues!)).toEqual({
      count: 1,
      total: 1,
      filters: { gender: 'FEMALE', consultationType: 'OFFLINE', dateRange: null, primaryDoctorId: null, searched: true },
    });
    expect(JSON.stringify(entry)).not.toMatch(/Zainab|Quillfeather|Marlowe|Whitlock|9000000/);
  });

  it('writes one entry per export and none for ordinary listing', async () => {
    await get('/patients', 'admin').expect(200);
    await get('/patients?export=false', 'admin').expect(200);
    await get('/patients?export=true', 'admin').expect(200);
    await get('/patients?export=true', 'manager').expect(200);
    expect((await exports()).map((entry) => entry.userId)).toEqual(['admin', 'manager']);
  });
});
