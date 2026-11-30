import { INestApplication } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { JwtAuthGuard } from '../../../shared/guards/jwt-auth.guard';
import { diagnosticValidationPipe } from '../../../shared/logging/http-observability';
import { AppointmentsController } from '../appointments.controller';
import { AppointmentsService } from '../appointments.service';

jest.mock('file-type', () => ({ fileTypeFromBuffer: jest.fn() }));

describe('room schedule over HTTP', () => {
  let app: INestApplication;
  const service = { getRoomSchedule: jest.fn(async () => ({ appointments: [] })) };

  beforeAll(async () => {
    const auth = { canActivate: (ctx: any) => {
      ctx.switchToHttp().getRequest().user = { id: 'admin-user', branchId: 'branch-1', role: 'ADMIN' };
      return true;
    } };
    const module = await Test.createTestingModule({
      controllers: [AppointmentsController],
      providers: [
        { provide: AppointmentsService, useValue: service },
        { provide: APP_GUARD, useValue: auth },
      ],
    }).overrideGuard(JwtAuthGuard).useValue(auth).compile();
    app = module.createNestApplication();
    app.useGlobalPipes(diagnosticValidationPipe());
    await app.init();
  });

  afterAll(() => app.close());
  beforeEach(() => jest.clearAllMocks());

  it('passes the calendar the Rooms page asks for to the service', async () => {
    const res = await request(app.getHttpServer()).get('/appointments/room/room-1/schedule?date=2099-01-01&calendar=CONFIRMED');
    expect(res.status).toBe(200);
    expect(service.getRoomSchedule).toHaveBeenCalledWith('room-1', '2099-01-01', 'branch-1', 'CONFIRMED');
  });

  it('names no calendar for a caller that sends none', async () => {
    const res = await request(app.getHttpServer()).get('/appointments/room/room-1/schedule?date=2099-01-01');
    expect(res.status).toBe(200);
    expect(service.getRoomSchedule).toHaveBeenCalledWith('room-1', '2099-01-01', 'branch-1', undefined);
  });

  it('rejects a calendar that does not exist', async () => {
    const res = await request(app.getHttpServer()).get('/appointments/room/room-1/schedule?date=2099-01-01&calendar=ALL');
    expect(res.status).toBe(400);
    expect(service.getRoomSchedule).not.toHaveBeenCalled();
  });
});
