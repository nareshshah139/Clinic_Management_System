import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import { execFileSync } from 'child_process';
import { resolve } from 'path';
import { AppointmentsService } from '../appointments.service';
import { procedureRoomIds } from '../procedure-room';

const databaseTests = process.env.APPOINTMENT_TOKEN_TEST_DATABASE_URL ? describe : describe.skip;
databaseTests('Room branch ownership on PostgreSQL', () => {
  const schema = `appointment_room_branch_${randomUUID().replaceAll('-', '')}`;
  let admin: PrismaClient;
  let db: PrismaClient;
  let service: AppointmentsService;
  let created = false;

  beforeAll(async () => {
    const url = new URL(process.env.APPOINTMENT_TOKEN_TEST_DATABASE_URL!);
    if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) throw new Error('Tests require local PostgreSQL');
    url.searchParams.set('schema', 'public');
    admin = new PrismaClient({ datasourceUrl: url.toString() });
    await admin.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
    created = true;
    url.searchParams.set('schema', schema);
    execFileSync(process.execPath, [require.resolve('prisma/build/index.js'), 'db', 'push', '--skip-generate', '--schema', resolve('prisma/schema.prisma')],
      { stdio: 'pipe', env: { ...process.env, DATABASE_URL: url.toString() } });
    db = new PrismaClient({ datasourceUrl: url.toString() });
    for (const id of ['branch-a', 'branch-b']) {
      await db.branch.create({ data: { id, name: id, address: 'Synthetic' } });
      await db.user.create({ data: { id: `doctor-${id}`, firstName: id, lastName: 'Synthetic', email: `${id}@example.test`, password: 'x', role: 'DOCTOR', branchId: id } });
      await db.patient.create({ data: { id: `patient-${id}`, name: 'Synthetic Patient', gender: 'F', phone: '9000000000', branchId: id } });
      await db.room.create({ data: { id: `room-${id}`, name: `Room ${id}`, type: 'CONSULTATION', branchId: id } });
    }
    await db.room.create({ data: { id: 'room-a-inactive', name: 'Closed', type: 'CONSULTATION', branchId: 'branch-a', isActive: false } });
    service = new AppointmentsService(db as any);
  }, 120000);

  afterAll(async () => {
    await db?.$disconnect();
    if (created) await admin.$executeRawUnsafe(`DROP SCHEMA "${schema}" CASCADE`);
    await admin?.$disconnect();
  });

  const book = (slot: string, date = '2099-05-04') =>
    service.create({ patientId: 'patient-branch-a', doctorId: 'doctor-branch-a', date, slot } as any, 'branch-a');
  const roomOf = async (id: string) => (await db.appointment.findUniqueOrThrow({ where: { id } })).roomId;

  it('refuses to reschedule into a room of another branch and leaves the appointment untouched', async () => {
    const booking = await book('09:00-09:10');
    await expect(service.reschedule(booking.id, { date: '2099-05-05', slot: '09:00-09:10', roomId: 'room-branch-b' } as any, 'branch-a'))
      .rejects.toMatchObject({ status: 404, message: 'Room not found or inactive' });
    const row = await db.appointment.findUniqueOrThrow({ where: { id: booking.id } });
    expect(row.roomId).toBeNull();
    expect(row.date.toISOString().slice(0, 10)).toBe('2099-05-04');
  });

  it('refuses to reschedule into an inactive room', async () => {
    const booking = await book('09:10-09:20');
    await expect(service.reschedule(booking.id, { date: '2099-05-05', slot: '09:10-09:20', roomId: 'room-a-inactive' } as any, 'branch-a'))
      .rejects.toMatchObject({ status: 404 });
    expect(await roomOf(booking.id)).toBeNull();
  });

  it('reschedules into a room of its own branch', async () => {
    const booking = await book('09:20-09:30');
    const moved = await service.reschedule(booking.id, { date: '2099-05-05', slot: '09:20-09:30', roomId: 'room-branch-a' } as any, 'branch-a');
    expect(moved.roomId).toBe('room-branch-a');
  });

  it('refuses a foreign room on create, update and bookInTransaction', async () => {
    await expect(service.create({ patientId: 'patient-branch-a', doctorId: 'doctor-branch-a', date: '2099-05-06', slot: '10:00-10:10', roomId: 'room-branch-b' } as any, 'branch-a'))
      .rejects.toMatchObject({ status: 404, message: 'Room not found or inactive' });
    const booking = await book('10:10-10:20', '2099-05-06');
    await expect(service.update(booking.id, { roomId: 'room-branch-b' } as any, 'branch-a')).rejects.toMatchObject({ status: 404 });
    await expect(db.$transaction((tx) => service.bookInTransaction(tx, { patientId: 'patient-branch-a', doctorId: 'doctor-branch-a', date: '2099-05-06', slot: '10:20-10:30', roomId: 'room-branch-b' } as any, 'branch-a')))
      .rejects.toMatchObject({ status: 404 });
    expect(await roomOf(booking.id)).toBeNull();
    expect(await db.appointment.count({ where: { roomId: 'room-branch-b' } })).toBe(0);
  });

  it('keeps a booked room that was deactivated later when the caller sends it back unchanged', async () => {
    await db.room.create({ data: { id: 'room-a-closing', name: 'Closing', type: 'CONSULTATION', branchId: 'branch-a' } });
    const booking = await service.create({ patientId: 'patient-branch-a', doctorId: 'doctor-branch-a', date: '2099-05-07', slot: '11:00-11:10', roomId: 'room-a-closing' } as any, 'branch-a');
    await db.room.update({ where: { id: 'room-a-closing' }, data: { isActive: false } });

    const moved = await service.reschedule(booking.id, { date: '2099-05-07', slot: '11:10-11:20', roomId: 'room-a-closing' } as any, 'branch-a');
    expect(moved.roomId).toBe('room-a-closing');
    const confirmed = await service.update(booking.id, { status: 'CONFIRMED', roomId: 'room-a-closing' } as any, 'branch-a');
    expect(confirmed.status).toBe('CONFIRMED');
    expect(confirmed.roomId).toBe('room-a-closing');
    expect(await roomOf(booking.id)).toBe('room-a-closing');

    await expect(service.reschedule(booking.id, { date: '2099-05-07', slot: '11:20-11:30', roomId: 'room-a-inactive' } as any, 'branch-a'))
      .rejects.toMatchObject({ status: 404 });
    await expect(service.update(booking.id, { roomId: 'room-branch-b' } as any, 'branch-a')).rejects.toMatchObject({ status: 404 });
    expect(await roomOf(booking.id)).toBe('room-a-closing');
  });

  it('does not let an appointment keep a room of another branch through a move or an edit', async () => {
    const booking = await book('12:00-12:10', '2099-05-08');
    await db.appointment.update({ where: { id: booking.id }, data: { roomId: 'room-branch-b' } });

    await expect(service.reschedule(booking.id, { date: '2099-05-08', slot: '12:10-12:20', roomId: 'room-branch-b' } as any, 'branch-a'))
      .rejects.toMatchObject({ status: 404, message: 'Room not found or inactive' });
    await expect(service.reschedule(booking.id, { date: '2099-05-08', slot: '12:10-12:20' } as any, 'branch-a'))
      .rejects.toMatchObject({ status: 404 });
    await expect(service.update(booking.id, { roomId: 'room-branch-b' } as any, 'branch-a')).rejects.toMatchObject({ status: 404 });
    await expect(service.update(booking.id, { status: 'CONFIRMED' } as any, 'branch-a')).rejects.toMatchObject({ status: 404 });
    const row = await db.appointment.findUniqueOrThrow({ where: { id: booking.id } });
    expect([row.slot, row.status]).toEqual(['12:00-12:10', 'SCHEDULED']);

    const cleared = await service.update(booking.id, { roomId: null } as any, 'branch-a');
    expect(cleared.roomId).toBeNull();
    const moved = await service.reschedule(booking.id, { date: '2099-05-08', slot: '12:10-12:20' } as any, 'branch-a');
    expect(moved.slot).toBe('12:10-12:20');
  });

  it('never blocks cancelling, no-show or check-in on a foreign room, but refuses to bring it back into a calendar', async () => {
    const withForeignRoom = async (slot: string) => {
      const booking = await book(slot, '2099-05-09');
      await db.appointment.update({ where: { id: booking.id }, data: { roomId: 'room-branch-b' } });
      return booking.id;
    };
    const cancelled = await withForeignRoom('13:00-13:10');
    expect((await service.update(cancelled, { status: 'CANCELLED' } as any, 'branch-a')).status).toBe('CANCELLED');
    expect(await roomOf(cancelled)).toBe('room-branch-b');
    await expect(service.update(cancelled, { status: 'SCHEDULED' } as any, 'branch-a')).rejects.toMatchObject({ status: 404 });
    await expect(service.update(cancelled, { status: 'CONFIRMED' } as any, 'branch-a')).rejects.toMatchObject({ status: 404 });
    expect((await db.appointment.findUniqueOrThrow({ where: { id: cancelled } })).status).toBe('CANCELLED');

    const missed = await withForeignRoom('13:10-13:20');
    expect((await service.update(missed, { status: 'NO_SHOW' } as any, 'branch-a')).status).toBe('NO_SHOW');
    const checkedIn = await withForeignRoom('13:20-13:30');
    expect((await service.update(checkedIn, { status: 'CHECKED_IN' } as any, 'branch-a')).status).toBe('CHECKED_IN');
    const resent = await withForeignRoom('13:30-13:40');
    expect((await service.update(resent, { status: 'CANCELLED', roomId: 'room-branch-b' } as any, 'branch-a')).status).toBe('CANCELLED');
    const edited = await withForeignRoom('13:40-13:50');
    expect((await service.update(edited, { notes: 'called' } as any, 'branch-a')).notes).toBe('called');
  });

  it('never offers an inactive room as a new choice from firstFreeRoom or the procedure room list', async () => {
    const booking = await book('11:30-11:40', '2099-05-07');
    const row = await db.appointment.findUniqueOrThrow({ where: { id: booking.id } });
    await expect(db.$transaction((tx) => service.firstFreeRoom(tx, row, ['room-a-inactive'], 'branch-a'))).rejects.toMatchObject({ status: 404 });
    await db.room.create({ data: { id: 'room-a-proc-closed', name: 'Proc closed', type: 'PROCEDURE', branchId: 'branch-a', isActive: false } });
    await db.room.create({ data: { id: 'room-a-proc', name: 'Proc', type: 'PROCEDURE', branchId: 'branch-a' } });
    expect(await db.$transaction((tx) => procedureRoomIds(tx, 'branch-a'))).toEqual(['room-a-proc']);
  });

  it('never offers a foreign room from firstFreeRoom', async () => {
    const booking = await book('10:30-10:40', '2099-05-06');
    const row = await db.appointment.findUniqueOrThrow({ where: { id: booking.id } });
    await expect(db.$transaction((tx) => service.firstFreeRoom(tx, row, ['room-branch-b', 'room-branch-a'], 'branch-a'))).rejects.toMatchObject({ status: 404 });
  });
});
