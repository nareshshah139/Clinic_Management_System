import { BadRequestException } from '@nestjs/common';
import { PrismaClient, User } from '@prisma/client';
import { randomBytes, randomUUID } from 'crypto';
import { execFileSync } from 'child_process';
import { resolve } from 'path';
import { decryptToken } from '../../../shared/crypto/token-cipher';
import { PrismaService } from '../../../shared/database/prisma.service';
import { AppointmentsService } from '../../appointments/appointments.service';
import { UsersService } from '../users.service';

const TOKEN = 'EAAG-synthetic-whatsapp-token';

const databaseTests = process.env.TOKEN_ENCRYPTION_TEST_DATABASE_URL ? describe : describe.skip;
databaseTests('Doctor WhatsApp token at rest against PostgreSQL', () => {
  const schema = `whatsapp_token_${randomUUID().replaceAll('-', '')}`;
  const savedKey = process.env.TOKEN_ENCRYPTION_KEY;
  let admin: PrismaClient;
  let db: PrismaClient;
  let created = false;
  let branchId: string;
  let doctor: User;
  let users: UsersService;
  let appointments: AppointmentsService;
  let sendWhatsApp: jest.Mock;

  const actor = () => ({ id: doctor.id, branchId, role: 'DOCTOR' });
  const rawMetadata = async () => (await db.user.findUniqueOrThrow({ where: { id: doctor.id } })).metadata;
  const setMetadata = (metadata: object | null) =>
    db.user.update({ where: { id: doctor.id }, data: { metadata: metadata && JSON.stringify(metadata) } });
  const notify = async () => {
    const patient = await db.patient.create({ data: { branchId, name: 'SYNTHETIC Patient', phone: '9999999999', gender: 'FEMALE' } });
    const appointment = await db.appointment.create({
      data: { branchId, patientId: patient.id, doctorId: doctor.id, date: new Date('2099-03-02'), slot: '09:00-09:30' },
      include: {
        patient: { select: { id: true, name: true, phone: true, email: true } },
        doctor: { select: { id: true, firstName: true, lastName: true, email: true } },
      },
    });
    await appointments.notifyBooked(appointment, branchId);
  };

  beforeAll(async () => {
    process.env.TOKEN_ENCRYPTION_KEY = randomBytes(32).toString('base64');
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
    branchId = (await db.branch.create({ data: { name: 'SYNTHETIC Branch', address: 'Test' } })).id;
    doctor = await db.user.create({
      data: { branchId, firstName: 'Doctor', lastName: 'Synthetic', email: `${randomUUID()}@example.invalid`, password: 'NO_LOGIN', role: 'DOCTOR' },
    });
    users = new UsersService(db as PrismaService, {} as any);
    sendWhatsApp = jest.fn(async () => undefined);
    appointments = new AppointmentsService(db as PrismaService, { sendEmail: jest.fn(async () => undefined), sendWhatsApp } as any);
  }, 120000);

  afterAll(async () => {
    await db?.$disconnect();
    if (created) await admin.$executeRawUnsafe(`DROP SCHEMA "${schema}" CASCADE`);
    await admin?.$disconnect();
    if (savedKey === undefined) delete process.env.TOKEN_ENCRYPTION_KEY;
    else process.env.TOKEN_ENCRYPTION_KEY = savedKey;
  });

  beforeEach(async () => {
    sendWhatsApp.mockClear();
    await db.appointment.deleteMany({});
    await setMetadata(null);
  });

  it('stores the token encrypted, never returns it, and the appointment confirmation still sends with the decrypted token', async () => {
    const response = await users.updateProfile(
      doctor.id,
      { metadata: { whatsappAccessToken: TOKEN, whatsappPhoneNumberId: '1234567890', whatsappAutoConfirmAppointments: true, textSize: 'LARGE' } } as any,
      actor(),
    );

    expect(JSON.stringify(response)).not.toContain(TOKEN);
    expect(JSON.stringify(response)).not.toContain('enc:v1:');
    expect(response.metadata).toMatchObject({ whatsappPhoneNumberId: '1234567890', textSize: 'LARGE' });
    const stored = JSON.parse((await rawMetadata())!);
    expect(stored.whatsappAccessToken).toMatch(/^enc:v1:/);
    expect(JSON.stringify(stored)).not.toContain(TOKEN);
    expect(decryptToken(stored.whatsappAccessToken)).toBe(TOKEN);
    expect(stored).toMatchObject({ whatsappPhoneNumberId: '1234567890', whatsappAutoConfirmAppointments: true, textSize: 'LARGE' });

    await notify();
    expect(sendWhatsApp).toHaveBeenCalledTimes(1);
    expect(sendWhatsApp.mock.calls[0][0]).toMatchObject({ overrideToken: TOKEN, overridePhoneId: '1234567890', toPhoneE164: '+9999999999' });
  });

  it('keeps the encrypted token when a later save touches other settings', async () => {
    await users.updateProfile(doctor.id, { metadata: { whatsappAccessToken: TOKEN, whatsappAutoConfirmAppointments: true } } as any, actor());
    const before = JSON.parse((await rawMetadata())!).whatsappAccessToken;

    await users.updateProfile(doctor.id, { metadata: { textSize: 'NORMAL' } } as any, actor());
    expect(JSON.parse((await rawMetadata())!).whatsappAccessToken).toBe(before);
    await notify();
    expect(sendWhatsApp.mock.calls[0][0].overrideToken).toBe(TOKEN);
  });

  it('replaces the token with a new encrypted one and removes it when sent as null', async () => {
    await users.updateProfile(doctor.id, { metadata: { whatsappAccessToken: TOKEN } } as any, actor());
    await users.updateProfile(doctor.id, { metadata: { whatsappAccessToken: 'EAAG-second-token' } } as any, actor());
    expect(decryptToken(JSON.parse((await rawMetadata())!).whatsappAccessToken)).toBe('EAAG-second-token');

    await users.updateProfile(doctor.id, { metadata: { whatsappAccessToken: null } } as any, actor());
    expect(JSON.parse((await rawMetadata())!)).not.toHaveProperty('whatsappAccessToken');
  });

  it('encrypts the token when a user is created with one', async () => {
    const created = await users.createUser(
      { firstName: 'New', lastName: 'Doctor', email: `${randomUUID()}@example.invalid`, password: 'Password1!', role: 'DOCTOR', metadata: { whatsappAccessToken: TOKEN } } as any,
      branchId,
      { role: 'OWNER' },
    );
    expect(JSON.stringify(created)).not.toContain(TOKEN);
    const row = await db.user.findUniqueOrThrow({ where: { id: created.id } });
    expect(row.metadata).not.toContain(TOKEN);
    expect(decryptToken(JSON.parse(row.metadata!).whatsappAccessToken)).toBe(TOKEN);
  });

  it('refuses to save a token without an encryption key and writes nothing', async () => {
    await setMetadata({ textSize: 'LARGE' });
    const key = process.env.TOKEN_ENCRYPTION_KEY;
    delete process.env.TOKEN_ENCRYPTION_KEY;
    try {
      const attempt = users.updateProfile(doctor.id, { metadata: { whatsappAccessToken: TOKEN } } as any, actor());
      await expect(attempt).rejects.toBeInstanceOf(BadRequestException);
      await expect(attempt).rejects.toThrow(/TOKEN_ENCRYPTION_KEY/);
      expect(JSON.parse((await rawMetadata())!)).toEqual({ textSize: 'LARGE' });
      await expect(users.updateProfile(doctor.id, { metadata: { textSize: 'NORMAL' } } as any, actor())).resolves.toBeDefined();
    } finally {
      process.env.TOKEN_ENCRYPTION_KEY = key;
    }
  });

  it('still sends with a legacy plaintext token and encrypts it on the next settings save', async () => {
    await setMetadata({ whatsappAccessToken: TOKEN, whatsappAutoConfirmAppointments: true });
    await notify();
    expect(sendWhatsApp.mock.calls[0][0].overrideToken).toBe(TOKEN);

    await users.updateProfile(doctor.id, { metadata: { textSize: 'LARGE' } } as any, actor());
    const stored = JSON.parse((await rawMetadata())!);
    expect(stored.whatsappAccessToken).toMatch(/^enc:v1:/);
    expect(await rawMetadata()).not.toContain(TOKEN);

    sendWhatsApp.mockClear();
    await notify();
    expect(sendWhatsApp.mock.calls[0][0].overrideToken).toBe(TOKEN);
  });

  it('skips the doctor WhatsApp confirmation instead of using another sender when the stored token cannot be decrypted', async () => {
    await users.updateProfile(doctor.id, { metadata: { whatsappAccessToken: TOKEN, whatsappAutoConfirmAppointments: true } } as any, actor());
    const key = process.env.TOKEN_ENCRYPTION_KEY;
    process.env.TOKEN_ENCRYPTION_KEY = randomBytes(32).toString('base64');
    try {
      await expect(notify()).resolves.toBeUndefined();
      expect(sendWhatsApp).not.toHaveBeenCalled();
    } finally {
      process.env.TOKEN_ENCRYPTION_KEY = key;
    }
  });
});
