import { ExecutionContext, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { UserRole } from '@prisma/client';
import request from 'supertest';
import { JwtAuthGuard } from '../../shared/guards/jwt-auth.guard';
import { diagnosticValidationPipe } from '../../shared/logging/http-observability';
import { WhatsAppTemplatesController } from './whatsapp-templates.controller';
import { PrismaService } from '../../shared/database/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { WhatsAppTemplatesService } from './whatsapp-templates.service';

describe('WhatsApp template requests over HTTP', () => {
  let app: INestApplication;
  const svc = {
    create: jest.fn().mockResolvedValue({ id: 'created' }),
    update: jest.fn().mockResolvedValue({ id: 'updated' }),
    remove: jest.fn().mockResolvedValue({ success: true }),
    generate: jest.fn().mockResolvedValue({ contentHtml: '<b>Hi</b>', contentText: 'Hi', variables: [] }),
    sendTest: jest.fn().mockResolvedValue({ success: true }),
  };
  let user: { id: string; branchId: string; role: UserRole };
  const doctor = { id: 'doctor-1', branchId: 'branch-1', role: UserRole.DOCTOR };
  const admin = { id: 'admin-1', branchId: 'branch-1', role: UserRole.ADMIN };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [WhatsAppTemplatesController],
      providers: [{ provide: WhatsAppTemplatesService, useValue: svc }],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: (context: ExecutionContext) => {
          context.switchToHttp().getRequest<{ user: typeof user }>().user = user;
          return true;
        },
      })
      .compile();
    app = module.createNestApplication({ logger: false });
    app.useGlobalPipes(diagnosticValidationPipe());
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    Object.values(svc).forEach((fn) => fn.mockClear());
    user = doctor;
  });

  const http = () => request(app.getHttpServer());

  const createBody = {
    name: 'Appointment confirmation',
    touchpoint: 'appointment_confirmation',
    language: 'en_US',
    contentHtml: '<p>Hi <b>{{patient_name}}</b></p>',
    contentText: 'Hi {{patient_name}}',
    variables: ['patient_name', 'doctor_name'],
    ownerScope: 'ME',
  };
  const updateBody = {
    name: 'Renamed',
    touchpoint: 'appointment_reminder',
    language: 'hi',
    contentHtml: '<i>Reminder</i>',
    contentText: 'Reminder',
    variables: ['patient_name'],
    isActive: false,
  };
  const generateBody = {
    touchpoint: 'invoice_share',
    language: 'en',
    variables: ['patient_name', 'invoice_total'],
    hints: 'Mention the clinic name',
    tone: 'friendly',
  };

  describe('create', () => {
    it('hands every field of a valid body to the service unchanged', async () => {
      await http().post('/whatsapp/templates').send(createBody).expect(201);
      expect(svc.create).toHaveBeenCalledWith('branch-1', 'doctor-1', createBody);
    });

    it('accepts a body with only the required fields', async () => {
      const minimal = { name: 'Minimal', touchpoint: 'invoice_share', contentText: 'Hello' };
      await http().post('/whatsapp/templates').send(minimal).expect(201);
      expect(svc.create).toHaveBeenCalledWith('branch-1', 'doctor-1', minimal);
    });

    it('makes a doctor the owner even when the body asks for a branch template', async () => {
      await http().post('/whatsapp/templates').send({ ...createBody, ownerScope: 'BRANCH' }).expect(201);
      expect(svc.create.mock.calls[0][1]).toBe('doctor-1');
    });

    it('lets an admin create a branch template', async () => {
      user = admin;
      await http().post('/whatsapp/templates').send({ ...createBody, ownerScope: 'BRANCH' }).expect(201);
      expect(svc.create.mock.calls[0][1]).toBeNull();
    });

    it('drops fields the body does not declare, so a client cannot choose the owner', async () => {
      await http().post('/whatsapp/templates').send({ ...createBody, ownerId: 'someone-else', branchId: 'other-branch', id: 'x' }).expect(201);
      expect(svc.create).toHaveBeenCalledWith('branch-1', 'doctor-1', createBody);
      expect(svc.create.mock.calls[0][2]).not.toHaveProperty('ownerId');
      expect(svc.create.mock.calls[0][2]).not.toHaveProperty('branchId');
    });

    it.each([
      ['no body', {}],
      ['a missing name', { ...createBody, name: undefined }],
      ['an empty name', { ...createBody, name: '' }],
      ['a name over 120 characters', { ...createBody, name: 'n'.repeat(121) }],
      ['a numeric name', { ...createBody, name: 7 }],
      ['a missing touchpoint', { ...createBody, touchpoint: undefined }],
      ['a missing contentText', { ...createBody, contentText: undefined }],
      ['an empty contentText', { ...createBody, contentText: '' }],
      ['a contentText over 4096 characters', { ...createBody, contentText: 'x'.repeat(4097) }],
      ['a non-string contentHtml', { ...createBody, contentHtml: { html: '<b>x</b>' } }],
      ['a contentHtml over 20000 characters', { ...createBody, contentHtml: 'x'.repeat(20001) }],
      ['variables that are not an array', { ...createBody, variables: 'patient_name' }],
      ['a non-string variable', { ...createBody, variables: ['patient_name', 7] }],
      ['more than 50 variables', { ...createBody, variables: Array.from({ length: 51 }, (_, i) => `v${i}`) }],
      ['an unknown ownerScope', { ...createBody, ownerScope: 'EVERYONE' }],
      ['a non-string language', { ...createBody, language: ['en'] }],
    ])('rejects %s', async (_label, body) => {
      await http().post('/whatsapp/templates').send(body).expect(400);
      expect(svc.create).not.toHaveBeenCalled();
    });
  });

  describe('update', () => {
    it('hands every field of a valid body to the service unchanged', async () => {
      await http().patch('/whatsapp/templates/template-1').send(updateBody).expect(200);
      expect(svc.update).toHaveBeenCalledWith('branch-1', 'template-1', 'doctor-1', false, updateBody);
    });

    it('accepts a partial body', async () => {
      await http().patch('/whatsapp/templates/template-1').send({ isActive: true }).expect(200);
      expect(svc.update).toHaveBeenCalledWith('branch-1', 'template-1', 'doctor-1', false, { isActive: true });
    });

    it.each([
      ['ADMIN', UserRole.ADMIN],
      ['OWNER', UserRole.OWNER],
    ])('tells the service an %s may change any template', async (_label, role) => {
      user = { ...admin, role };
      await http().patch('/whatsapp/templates/template-1').send(updateBody).expect(200);
      expect(svc.update.mock.calls[0][3]).toBe(true);
    });

    it('drops fields the body does not declare, so a client cannot reassign the owner', async () => {
      await http().patch('/whatsapp/templates/template-1').send({ ...updateBody, ownerId: null, branchId: 'other-branch' }).expect(200);
      expect(svc.update).toHaveBeenCalledWith('branch-1', 'template-1', 'doctor-1', false, updateBody);
    });

    it.each([
      ['an empty name', { name: '' }],
      ['a non-boolean isActive', { isActive: 'yes' }],
      ['a non-string contentHtml', { contentHtml: 5 }],
      ['a contentHtml over 20000 characters', { contentHtml: 'x'.repeat(20001) }],
      ['a non-string variable', { variables: [{ key: 'a' }] }],
      ['an empty contentText', { contentText: '' }],
    ])('rejects %s', async (_label, body) => {
      await http().patch('/whatsapp/templates/template-1').send(body).expect(400);
      expect(svc.update).not.toHaveBeenCalled();
    });
  });

  describe('delete', () => {
    it.each([
      ['a doctor', doctor, false],
      ['an admin', admin, true],
    ])('passes %s identity and privilege to the service', async (_label, who, isAdmin) => {
      user = who;
      await http().delete('/whatsapp/templates/template-1').expect(200, { success: true });
      expect(svc.remove).toHaveBeenCalledWith('branch-1', 'template-1', who.id, isAdmin);
    });
  });

  describe('generate', () => {
    it('hands every field of a valid body to the service unchanged', async () => {
      await http().post('/whatsapp/templates/generate').send(generateBody).expect(201);
      expect(svc.generate).toHaveBeenCalledWith(generateBody);
    });

    it('accepts just a touchpoint', async () => {
      await http().post('/whatsapp/templates/generate').send({ touchpoint: 'invoice_share' }).expect(201);
      expect(svc.generate).toHaveBeenCalledWith({ touchpoint: 'invoice_share' });
    });

    it.each([
      ['a missing touchpoint', { ...generateBody, touchpoint: undefined }],
      ['an unknown tone', { ...generateBody, tone: 'sarcastic' }],
      ['hints over 1000 characters', { ...generateBody, hints: 'h'.repeat(1001) }],
      ['non-string hints', { ...generateBody, hints: ['a'] }],
      ['non-string variables', { ...generateBody, variables: [1, 2] }],
    ])('rejects %s', async (_label, body) => {
      await http().post('/whatsapp/templates/generate').send(body).expect(400);
      expect(svc.generate).not.toHaveBeenCalled();
    });
  });

  describe('test-send', () => {
    const postTest = () => http().post('/whatsapp/templates/template-1/test');

    it('rejects a non-E.164 test-message destination at the controller boundary', async () => {
      await postTest().send({ to: '2025550123' }).expect(400);
      expect(svc.sendTest).not.toHaveBeenCalled();
    });

    it.each([
      {},
      { to: 2025550123 },
      { to: ['+12025550123'] },
      { to: '+02025550123' },
      { to: '+1234567890123456' },
      { to: '+1 2025550123' },
      { to: '+12025550123', variables: 'patient_name' },
      { to: '+12025550123', variables: ['patient_name'] },
    ])('rejects an invalid test-send body %j', async (body) => {
      await postTest().send(body).expect(400);
      expect(svc.sendTest).not.toHaveBeenCalled();
    });

    it('forwards the E.164 destination and variables unchanged', async () => {
      const to = '+12025550123';
      const variables = { patientName: 'Test Patient' };

      await postTest().send({ to, variables }).expect(201, { success: true });
      expect(svc.sendTest).toHaveBeenCalledWith({
        templateId: 'template-1',
        branchId: doctor.branchId,
        requesterId: doctor.id,
        isAdminOrOwner: false,
        toPhoneE164: to,
        variables,
      });
    });

    it('tells the service an admin may test-send any template', async () => {
      user = admin;
      await postTest().send({ to: '+12025550123' }).expect(201);
      expect(svc.sendTest.mock.calls[0][0]).toMatchObject({ requesterId: 'admin-1', isAdminOrOwner: true });
    });
  });
});

describe('WhatsApp templates through the real service over HTTP', () => {
  let app: INestApplication;
  let rows: Map<string, Record<string, any>>;
  let user: { id: string; branchId: string; role: UserRole };
  const doctor = { id: 'doctor-1', branchId: 'branch-1', role: UserRole.DOCTOR };
  const admin = { id: 'admin-1', branchId: 'branch-1', role: UserRole.ADMIN };

  beforeAll(async () => {
    let next = 0;
    const prisma = {
      whatsAppTemplate: {
        create: async ({ data }: any) => {
          const row = { id: `tpl-${++next}`, isActive: true, ...data };
          rows.set(row.id, row);
          return row;
        },
        findFirst: async ({ where }: any) => {
          const row = rows.get(where.id);
          return row && row.branchId === where.branchId ? row : null;
        },
        update: async ({ where, data }: any) => {
          const row = rows.get(where.id)!;
          Object.entries(data).forEach(([key, value]) => {
            if (value !== undefined) row[key] = value;
          });
          return row;
        },
        delete: async ({ where }: any) => {
          rows.delete(where.id);
        },
      },
    };
    const module = await Test.createTestingModule({
      controllers: [WhatsAppTemplatesController],
      providers: [
        WhatsAppTemplatesService,
        { provide: PrismaService, useValue: prisma },
        { provide: NotificationsService, useValue: { sendWhatsApp: jest.fn() } },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: (context: ExecutionContext) => {
          context.switchToHttp().getRequest<{ user: typeof user }>().user = user;
          return true;
        },
      })
      .compile();
    app = module.createNestApplication({ logger: false });
    app.useGlobalPipes(diagnosticValidationPipe());
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    rows = new Map();
    user = doctor;
  });

  const http = () => request(app.getHttpServer());
  const hostile = '<b>Hello</b><br><img src=x onerror=alert(1)><script>alert(2)</script><a href="javascript:alert(3)">open</a>';
  const body = { name: 'Hello', touchpoint: 'appointment_confirmation', contentText: 'Hello', contentHtml: hostile };

  it('stores a doctor-created template with its formatting and none of the payload', async () => {
    const created = await http().post('/whatsapp/templates').send(body).expect(201);

    expect(created.body).toMatchObject({ name: 'Hello', ownerId: 'doctor-1', contentText: 'Hello' });
    expect(rows.get(created.body.id)!.contentHtml).toMatch(/^<b>Hello<\/b><br\s*\/?>open$/);
  });

  it('stores an edit of the HTML sanitized as well', async () => {
    const created = await http().post('/whatsapp/templates').send({ ...body, contentHtml: '<i>clean</i>' }).expect(201);
    await http().patch(`/whatsapp/templates/${created.body.id}`).send({ contentHtml: hostile }).expect(200);

    expect(rows.get(created.body.id)!.contentHtml).toMatch(/^<b>Hello<\/b><br\s*\/?>open$/);
  });

  it('lets a doctor test-send a branch template but keeps edits and deletes with an admin', async () => {
    user = admin;
    const branch = await http().post('/whatsapp/templates').send({ ...body, ownerScope: 'BRANCH' }).expect(201);
    expect(branch.body.ownerId).toBeNull();

    user = doctor;
    await http().patch(`/whatsapp/templates/${branch.body.id}`).send({ name: 'Hijacked', contentHtml: hostile }).expect(403);
    await http().delete(`/whatsapp/templates/${branch.body.id}`).expect(403);
    expect(rows.get(branch.body.id)).toMatchObject({ name: 'Hello' });
    await http().post(`/whatsapp/templates/${branch.body.id}/test`).send({ to: '+12025550123' }).expect(201);

    user = admin;
    await http().patch(`/whatsapp/templates/${branch.body.id}`).send({ name: 'Renamed' }).expect(200);
    expect(rows.get(branch.body.id)).toMatchObject({ name: 'Renamed' });
    await http().delete(`/whatsapp/templates/${branch.body.id}`).expect(200);
    expect(rows.has(branch.body.id)).toBe(false);
  });

  it('keeps one doctor out of another doctor’s template', async () => {
    const mine = await http().post('/whatsapp/templates').send(body).expect(201);

    user = { id: 'doctor-2', branchId: 'branch-1', role: UserRole.DOCTOR };
    await http().patch(`/whatsapp/templates/${mine.body.id}`).send({ name: 'Hijacked' }).expect(403);
    await http().delete(`/whatsapp/templates/${mine.body.id}`).expect(403);
    expect(rows.get(mine.body.id)).toMatchObject({ name: 'Hello' });

    user = doctor;
    await http().patch(`/whatsapp/templates/${mine.body.id}`).send({ name: 'Mine again' }).expect(200);
  });
});
