import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import { execFileSync } from 'child_process';
import { resolve } from 'path';
import { diagnosticValidationPipe } from '../../../shared/logging/http-observability';
import { CreatePatientDto } from '../dto/create-patient.dto';
import { UpdatePatientDto } from '../dto/update-patient.dto';
import { PatientDeduplicationService } from '../patient-deduplication.service';
import { PatientsService } from '../patients.service';

const databaseTests = process.env.PATIENT_REFERRAL_TEST_DATABASE_URL ? describe : describe.skip;
databaseTests('Patient referral source on PostgreSQL', () => {
  const schema = `patient_referral_${randomUUID().replaceAll('-', '')}`;
  const pipe = diagnosticValidationPipe();
  let admin: PrismaClient;
  let db: PrismaClient;
  let patients: PatientsService;
  let created = false;
  let phones = 9000000000;

  const body = (metatype: new () => object, value: object) => pipe.transform(value, { type: 'body', metatype });
  const register = async (name: string, fields: object) =>
    patients.create(await body(CreatePatientDto, { name, gender: 'FEMALE', phone: String(++phones), ...fields }), 'branch');
  const edit = async (id: string, fields: object) => patients.update(id, await body(UpdatePatientDto, fields), 'branch');

  beforeAll(async () => {
    const url = new URL(process.env.PATIENT_REFERRAL_TEST_DATABASE_URL!);
    if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) throw new Error('Tests require local PostgreSQL');
    url.searchParams.set('schema', 'public');
    admin = new PrismaClient({ datasourceUrl: url.toString() });
    await admin.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
    created = true;
    url.searchParams.set('schema', schema);
    execFileSync(process.execPath, [require.resolve('prisma/build/index.js'), 'db', 'push', '--skip-generate', '--schema', resolve('prisma/schema.prisma')],
      { stdio: 'pipe', env: { ...process.env, DATABASE_URL: url.toString() } });
    db = new PrismaClient({ datasourceUrl: url.toString() });
    await db.branch.create({ data: { id: 'branch', name: 'branch', address: 'Synthetic' } });
    patients = new PatientsService(db as any, {} as any, {} as any);
  }, 120000);

  afterAll(async () => {
    await db?.$disconnect();
    if (created) await admin.$executeRawUnsafe(`DROP SCHEMA "${schema}" CASCADE`);
    await admin?.$disconnect();
  });

  it('keeps the typed doctor name with a Doctor referral and returns it in the profile and the list', async () => {
    const { id } = await register('Referred By Doctor', { referralSource: 'DOCTOR', referralDoctorName: '  Dr. Anil Mehta ' });
    const expected = { referralSource: 'DOCTOR', referralDoctorName: 'Dr. Anil Mehta' };
    expect(await patients.findOne(id, 'branch')).toMatchObject(expected);
    const list = await patients.findAll({ page: 1, limit: 10, search: 'Referred By Doctor' }, 'branch');
    expect(list.data).toEqual([expect.objectContaining(expected)]);
  });

  it('stores no doctor name for any other source', async () => {
    expect(await register('Asked ChatGPT', { referralSource: 'CHATGPT', referralDoctorName: 'Dr. Anil Mehta' }))
      .toMatchObject({ referralSource: 'CHATGPT', referralDoctorName: null });
    expect(await register('Told Nothing', { referralDoctorName: 'Dr. Anil Mehta' }))
      .toMatchObject({ referralSource: null, referralDoctorName: null });
  });

  it('keeps the name through unrelated edits, saves a new one, and drops it when the source changes', async () => {
    const { id } = await register('Edited Later', { referralSource: 'DOCTOR', referralDoctorName: 'Dr. Rao' });
    expect(await edit(id, { address: 'Synthetic road' })).toMatchObject({ referralDoctorName: 'Dr. Rao' });
    expect(await edit(id, { referralDoctorName: 'Dr. Sen' })).toMatchObject({ referralSource: 'DOCTOR', referralDoctorName: 'Dr. Sen' });
    expect(await edit(id, { referralDoctorName: '   ' })).toMatchObject({ referralDoctorName: null });
    await edit(id, { referralDoctorName: 'Dr. Sen' });
    expect(await edit(id, { referralSource: 'GOOGLE' })).toMatchObject({ referralSource: 'GOOGLE', referralDoctorName: null });
    expect(await edit(id, { referralDoctorName: 'Dr. Sen' })).toMatchObject({ referralDoctorName: null });
  });

  it('refuses a doctor name longer than 120 characters', async () => {
    await expect(register('Long Name', { referralSource: 'DOCTOR', referralDoctorName: 'x'.repeat(121) })).rejects.toMatchObject({ status: 400 });
  });

  it('merging duplicates carries the doctor name only onto a record referred by a doctor', async () => {
    const duplicates = async (name: string, kept: object, duplicate: object) => {
      const row = { name, gender: 'FEMALE', phone: String(++phones), branchId: 'branch' };
      const first = await db.patient.create({ data: { ...row, ...kept, createdAt: new Date('2026-01-01') } });
      await db.patient.create({ data: { ...row, ...duplicate, createdAt: new Date('2026-02-01') } });
      return first.id;
    };
    const byDoctor = { referralSource: 'DOCTOR', referralDoctorName: 'Dr. Iyer' };
    const unset = await duplicates('Unset Source', {}, byDoctor);
    const unnamed = await duplicates('Unnamed Doctor', { referralSource: 'DOCTOR' }, byDoctor);
    const other = await duplicates('Other Source', { referralSource: 'GOOGLE' }, byDoctor);

    await new PatientDeduplicationService(db as any).runDuplicatePatientMergeJob();

    expect(await patients.findOne(unset, 'branch')).toMatchObject(byDoctor);
    expect(await patients.findOne(unnamed, 'branch')).toMatchObject(byDoctor);
    expect(await patients.findOne(other, 'branch')).toMatchObject({ referralSource: 'GOOGLE', referralDoctorName: null });
  });
});
