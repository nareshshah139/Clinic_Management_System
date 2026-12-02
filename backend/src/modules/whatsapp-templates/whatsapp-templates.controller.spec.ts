import { ExecutionContext, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { UserRole } from '@prisma/client';
import { Server } from 'node:http';
import request from 'supertest';
import { PrismaService } from '../../shared/database/prisma.service';
import { JwtAuthGuard } from '../../shared/guards/jwt-auth.guard';
import { diagnosticValidationPipe } from '../../shared/logging/http-observability';
import { NotificationsService } from '../notifications/notifications.service';
import { WhatsAppTemplatesController } from './whatsapp-templates.controller';
import { WhatsAppTemplatesService } from './whatsapp-templates.service';

describe('WhatsApp template test-send', () => {
  let app: INestApplication<Server>;
  const sendTest = jest.fn().mockResolvedValue({ success: true });
  const user = { id: 'doctor-1', branchId: 'branch-1', role: UserRole.DOCTOR };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [WhatsAppTemplatesController],
      providers: [
        { provide: WhatsAppTemplatesService, useValue: { sendTest } },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: (context: ExecutionContext) => {
          context.switchToHttp().getRequest<{ user: typeof user }>().user =
            user;
          return true;
        },
      })
      .compile();
    app = module.createNestApplication<INestApplication<Server>>();
    app.useGlobalPipes(diagnosticValidationPipe());
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    sendTest.mockClear();
  });

  const postTest = () =>
    request(app.getHttpServer()).post('/whatsapp/templates/template-1/test');

  it('rejects a non-E.164 test-message destination at the controller boundary', async () => {
    await postTest().send({ to: '2025550123' }).expect(400);
    expect(sendTest).not.toHaveBeenCalled();
  });

  it.each([
    {},
    { to: 2025550123 },
    { to: ['+12025550123'] },
    { to: '+02025550123' },
    { to: '+1234567890123456' },
    { to: '+1 2025550123' },
  ])('rejects an invalid test-send body %j', async (body) => {
    await postTest().send(body).expect(400);
    expect(sendTest).not.toHaveBeenCalled();
  });

  it('forwards the E.164 destination and variables unchanged', async () => {
    const to = '+12025550123';
    const variables = { patientName: 'Test Patient' };

    await postTest().send({ to, variables }).expect(201, { success: true });
    expect(sendTest).toHaveBeenCalledWith({
      templateId: 'template-1',
      branchId: user.branchId,
      requesterId: user.id,
      isAdminOrOwner: false,
      toPhoneE164: to,
      variables,
    });
  });
});

describe('Branch WhatsApp template mutations', () => {
  let app: INestApplication<Server>;
  const doctor = {
    id: 'doctor-1',
    branchId: 'branch-1',
    role: UserRole.DOCTOR,
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [WhatsAppTemplatesController],
      providers: [
        WhatsAppTemplatesService,
        {
          provide: PrismaService,
          useValue: {
            whatsAppTemplate: {
              findFirst: jest.fn().mockResolvedValue({ ownerId: null }),
            },
          },
        },
        { provide: NotificationsService, useValue: {} },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: (context: ExecutionContext) => {
          context.switchToHttp().getRequest<{ user: typeof doctor }>().user =
            doctor;
          return true;
        },
      })
      .compile();
    app = module.createNestApplication<INestApplication<Server>>();
    app.useGlobalPipes(diagnosticValidationPipe());
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it.each(['patch', 'delete'] as const)(
    'forbids a doctor from changing a branch template with %s',
    async (method) => {
      await request(app.getHttpServer())
        [method]('/whatsapp/templates/template-1')
        .expect(403);
    },
  );
});
