import { Test, TestingModule } from '@nestjs/testing';
import { AppointmentsService } from './appointments.service';
import { PrismaService } from '../../shared/database/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { NotFoundException } from '@nestjs/common';
import { AppointmentStatus } from '@prisma/client';

describe('AppointmentsService.getRoomSchedule', () => {
  let service: AppointmentsService;
  const branchId = 'branch-1';

  const prismaMock: any = {
    room: { findFirst: jest.fn() },
    appointment: { findMany: jest.fn() },
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AppointmentsService,
        { provide: PrismaService, useValue: prismaMock },
        { provide: NotificationsService, useValue: { sendEmail: jest.fn(), sendWhatsApp: jest.fn() } },
      ],
    }).compile();

    service = module.get<AppointmentsService>(AppointmentsService);
  });

  it('throws NotFound if room missing', async () => {
    prismaMock.room.findFirst.mockResolvedValue(null);
    await expect(service.getRoomSchedule('room-1', '2099-01-01', branchId)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('returns room schedule payload when room exists', async () => {
    prismaMock.room.findFirst.mockResolvedValue({ id: 'room-1', name: 'Room A', type: 'OPD' });
    prismaMock.appointment.findMany.mockResolvedValue([{ slot: '10:00-10:30' }]);

    const res = await service.getRoomSchedule('room-1', '2099-01-01', branchId);
    expect(res.roomId).toBe('room-1');
    expect(res.roomName).toBe('Room A');
    expect(res.appointments[0].slot).toBe('10:00-10:30');
  });

  describe('which appointments a room shows', () => {
    const rowsByStatus = Object.values(AppointmentStatus).map((status) => ({ id: `apt-${status}`, status, slot: '10:00-10:30' }));
    const idsFor = async (calendar?: 'SCHEDULED' | 'CONFIRMED') => {
      prismaMock.room.findFirst.mockResolvedValue({ id: 'room-1', name: 'Room A', type: 'OPD' });
      prismaMock.appointment.findMany.mockImplementation(async ({ where }: any) =>
        rowsByStatus.filter((r) => (where.status.in ? where.status.in.includes(r.status) : r.status !== where.status.not)));
      const res = await service.getRoomSchedule('room-1', '2099-01-01', branchId, calendar);
      return res.appointments.map((a: any) => a.status).sort();
    };

    it('lists only the confirmed calendar, no-shows included, when asked for it', async () => {
      expect(await idsFor('CONFIRMED')).toEqual(
        ['CHECKED_IN', 'COMPLETED', 'CONFIRMED', 'IN_PROGRESS', 'NO_SHOW'],
      );
    });

    it('lists only the to-confirm calendar when asked for it', async () => {
      expect(await idsFor('SCHEDULED')).toEqual(['SCHEDULED']);
    });

    it('keeps listing every booking but cancelled ones for a caller that names no calendar', async () => {
      expect(await idsFor()).toEqual(
        ['CHECKED_IN', 'COMPLETED', 'CONFIRMED', 'IN_PROGRESS', 'NO_SHOW', 'SCHEDULED'],
      );
    });
  });
});
