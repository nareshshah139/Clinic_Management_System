import { INestApplication } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { PrismaClient, UserRole } from '@prisma/client';
import crypto = require('crypto');
import { execFileSync } from 'child_process';
import { resolve } from 'path';
import request from 'supertest';
import { JwtAuthGuard } from '../../../shared/guards/jwt-auth.guard';
import { RolesGuard } from '../../../shared/guards/roles.guard';
import { diagnosticValidationPipe } from '../../../shared/logging/http-observability';
import { UsersController } from '../users.controller';
import { UsersService } from '../users.service';

const databaseTests = process.env.USER_ROLE_RANK_TEST_DATABASE_URL ? describe : describe.skip;
databaseTests('user role rank on PostgreSQL', () => {
  const schema = `user_role_rank_${crypto.randomUUID().replaceAll('-', '')}`;
  let admin: PrismaClient;
  let db: PrismaClient;
  let app: INestApplication;
  let created = false;
  const staff = { owner: 'OWNER', admin: 'ADMIN', admin2: 'ADMIN', doctor: 'DOCTOR', doctor2: 'DOCTOR', nurse: 'NURSE', reception: 'RECEPTION' } as const;
  const snapshot = async () => ({
    users: await db.user.findMany({ orderBy: { id: 'asc' } }),
    branches: await db.branch.findMany({ orderBy: { id: 'asc' } }),
    roles: await db.role.findMany({ orderBy: { id: 'asc' } }),
    permissions: await db.permission.findMany({ orderBy: { id: 'asc' } }),
  });
  const send = (method: 'post' | 'patch' | 'delete', path: string, as: keyof typeof staff, body?: object) =>
    (request(app.getHttpServer()) as any)[method](path).set('x-user', as).send(body);
  const newUser = (role: string, email = 'new.hire@example.test') =>
    ({ firstName: 'New', lastName: 'Hire', email, password: 'Password1!', role });

  beforeAll(async () => {
    const url = new URL(process.env.USER_ROLE_RANK_TEST_DATABASE_URL!);
    if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) throw new Error('Tests require local PostgreSQL');
    url.searchParams.set('schema', 'public');
    admin = new PrismaClient({ datasourceUrl: url.toString() });
    await admin.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
    created = true;
    url.searchParams.set('schema', schema);
    execFileSync(process.execPath, [require.resolve('prisma/build/index.js'), 'db', 'push', '--skip-generate', '--schema', resolve('prisma/schema.prisma')],
      { stdio: 'pipe', env: { ...process.env, DATABASE_URL: url.toString() } });
    db = new PrismaClient({ datasourceUrl: url.toString() });
    await db.branch.create({ data: { id: 'branch', name: 'Branch', address: 'Synthetic' } });
    for (const [id, role] of Object.entries(staff)) {
      await db.user.create({ data: { id, firstName: id, lastName: 'Staff', email: `${id}@example.test`, password: 'NO_LOGIN', role, branchId: 'branch' } });
    }
    await db.role.createMany({ data: Object.values(UserRole).map((name) => ({ name })) });
    await db.permission.create({ data: { id: 'perm', name: 'reports:read', resource: 'reports', action: 'read' } });

    const authenticate = { canActivate: (context: any) => {
      const req = context.switchToHttp().getRequest();
      const id = req.headers['x-user'];
      if (!(id in staff)) return false;
      req.user = { id, role: staff[id as keyof typeof staff], branchId: 'branch' };
      return true;
    } };
    const module = await Test.createTestingModule({
      controllers: [UsersController],
      providers: [
        { provide: UsersService, useValue: new UsersService(db as any, {} as any) },
        { provide: APP_GUARD, useValue: authenticate },
        { provide: APP_GUARD, useClass: RolesGuard },
      ],
    }).overrideGuard(JwtAuthGuard).useValue(authenticate).compile();
    app = module.createNestApplication();
    app.useGlobalPipes(diagnosticValidationPipe());
    await app.init();
  }, 120000);

  afterAll(async () => {
    await app?.close();
    await db?.$disconnect();
    if (created) await admin.$executeRawUnsafe(`DROP SCHEMA "${schema}" CASCADE`);
    await admin?.$disconnect();
  });

  describe.each([
    ['admin', ['OWNER', 'ADMIN'], ['owner', 'admin', 'admin2']],
    ['doctor', ['OWNER', 'ADMIN', 'DOCTOR'], ['owner', 'admin', 'doctor', 'doctor2']],
  ] as const)('%s', (caller, forbiddenRoles, outranking) => {
    it.each(forbiddenRoles)('cannot create a %s', async (role) => {
      const before = await snapshot();
      await send('post', '/users', caller, newUser(role)).expect(403);
      expect(await snapshot()).toEqual(before);
    });

    it.each(forbiddenRoles)('cannot promote themselves or a nurse to %s', async (role) => {
      const before = await snapshot();
      for (const id of [caller, 'nurse']) {
        await send('patch', `/users/${id}/role`, caller, { role }).expect(403);
        await send('patch', `/users/${id}`, caller, { role }).expect(403);
      }
      expect(await snapshot()).toEqual(before);
    });

    it.each(outranking)('cannot edit, re-status, re-permission or delete %s', async (id) => {
      const before = await snapshot();
      await send('patch', `/users/${id}`, caller, { firstName: 'Hijacked' }).expect(403);
      await send('patch', `/users/${id}/status`, caller, { status: 'INACTIVE' }).expect(403);
      await send('patch', `/users/${id}/permissions`, caller, { permissions: ['reports:read'] }).expect(403);
      await send('delete', `/users/${id}`, caller).expect(403);
      if (id !== caller) {
        await send('patch', `/users/${id}/profile`, caller, { firstName: 'Hijacked', metadata: { whatsappPhoneNumberId: 'attacker' } }).expect(403);
        await send('post', `/users/${id}/change-password`, caller,
          { currentPassword: 'NO_LOGIN', newPassword: 'Password1!x', confirmPassword: 'Password1!x' }).expect(403);
      }
      expect(await snapshot()).toEqual(before);
    });

    it('may change branches, roles and permissions', async () => {
      await send('post', '/users/branches', caller, { name: `Annex ${caller}`, address: '1 Road' }).expect(201);
      await send('patch', '/users/branches/branch', caller, { phone: '9999999999' }).expect(200);
      const role = await send('post', '/users/roles', caller, { name: `Auditor ${caller}` }).expect(201);
      await send('patch', `/users/roles/${role.body.id}`, caller, { description: `Edited by ${caller}` }).expect(200);
      const permission = await send('post', '/users/permissions', caller, { name: `audit:${caller}`, resource: 'audit', action: caller }).expect(201);
      await send('patch', '/users/permissions/perm', caller, { description: `Edited by ${caller}` }).expect(200);

      expect(await db.branch.findFirst({ where: { name: `Annex ${caller}` } })).not.toBeNull();
      expect(await db.branch.findUniqueOrThrow({ where: { id: 'branch' } })).toMatchObject({ phone: '9999999999' });
      expect(await db.role.findUniqueOrThrow({ where: { id: role.body.id } })).toMatchObject({ description: `Edited by ${caller}` });
      expect(await db.permission.findUniqueOrThrow({ where: { id: 'perm' } })).toMatchObject({ description: `Edited by ${caller}` });

      await send('delete', `/users/roles/${role.body.id}`, caller).expect(200);
      await send('delete', `/users/permissions/${permission.body.id}`, caller).expect(200);
      expect(await db.role.findUnique({ where: { id: role.body.id } })).toBeNull();
      expect(await db.permission.findUnique({ where: { id: permission.body.id } })).toBeNull();
    });
  });

  it.each(['nurse', 'reception'] as const)('keeps %s from changing branches, roles or permissions', async (caller) => {
    const before = await snapshot();
    await send('post', '/users/branches', caller, { name: 'Rogue', address: '1 Road' }).expect(403);
    await send('patch', '/users/branches/branch', caller, { name: 'Rogue' }).expect(403);
    await send('delete', '/users/branches/branch', caller).expect(403);
    await send('post', '/users/roles', caller, { name: 'Rogue' }).expect(403);
    await send('patch', '/users/roles/anything', caller, { description: 'Rogue' }).expect(403);
    await send('delete', '/users/roles/anything', caller).expect(403);
    await send('post', '/users/permissions', caller, { name: 'rogue', resource: 'x', action: 'y' }).expect(403);
    await send('patch', '/users/permissions/perm', caller, { description: 'Rogue' }).expect(403);
    await send('delete', '/users/permissions/perm', caller).expect(403);
    expect(await snapshot()).toEqual(before);
  });

  it('lets a manager edit their own profile and a lower-ranked user profile', async () => {
    await send('patch', '/users/doctor/profile', 'doctor', { firstName: 'Self' }).expect(200);
    await send('patch', '/users/doctor2/profile', 'admin', { firstName: 'Managed' }).expect(200);
    expect(await db.user.findMany({ where: { id: { in: ['doctor', 'doctor2'] } }, select: { id: true, firstName: true }, orderBy: { id: 'asc' } }))
      .toEqual([{ id: 'doctor', firstName: 'Self' }, { id: 'doctor2', firstName: 'Managed' }]);
  });

  it('lets an admin create and assign a doctor, and a doctor create and assign a nurse', async () => {
    await send('post', '/users', 'admin', newUser('DOCTOR', 'hired.doctor@example.test')).expect(201);
    await send('patch', '/users/reception/role', 'admin', { role: 'DOCTOR' }).expect(200);
    expect((await db.user.findUniqueOrThrow({ where: { id: 'reception' } })).role).toBe('DOCTOR');
    await send('post', '/users', 'doctor', newUser('NURSE', 'hired.nurse@example.test')).expect(201);
    await send('patch', '/users/nurse/role', 'doctor', { role: 'RECEPTION' }).expect(200);
    expect((await db.user.findUniqueOrThrow({ where: { id: 'nurse' } })).role).toBe('RECEPTION');
  });

  it('lets the owner create an owner, promote to owner and edit an admin', async () => {
    await send('post', '/users', 'owner', newUser('OWNER', 'second.owner@example.test')).expect(201);
    await send('patch', '/users/nurse/role', 'owner', { role: 'OWNER' }).expect(200);
    await send('patch', '/users/admin2', 'owner', { firstName: 'Renamed' }).expect(200);
    expect(await db.user.findMany({ where: { id: { in: ['nurse', 'admin2'] } }, select: { id: true, role: true, firstName: true }, orderBy: { id: 'asc' } }))
      .toEqual([{ id: 'admin2', role: 'ADMIN', firstName: 'Renamed' }, { id: 'nurse', role: 'OWNER', firstName: 'nurse' }]);
    await send('post', '/users/roles', 'owner', { name: 'Auditor' }).expect(201);
    await send('post', '/users/branches', 'owner', { name: 'Second', address: '2 Road' }).expect(201);
  });
});
