import { HttpException } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { localDatabase } from '../../../shared/testing/local-database';
import { PatientsService } from '../patients.service';

const databaseTests = process.env.PATIENT_MERGE_TEST_DATABASE_URL ? describe : describe.skip;

databaseTests('Registering a patient who is already registered, on PostgreSQL', () => {
  let fixture: Awaited<ReturnType<typeof localDatabase>>;
  let prisma: PrismaClient;
  let patients: PatientsService;

  beforeAll(async () => {
    fixture = await localDatabase(process.env.PATIENT_MERGE_TEST_DATABASE_URL!);
    prisma = fixture.prisma;
    for (const id of ['branch', 'other-branch']) await prisma.branch.create({ data: { id, name: id, address: 'Synthetic' } });
    patients = new PatientsService(prisma as any, {} as any, {} as any);
  }, 120000);

  afterEach(async () => {
    await prisma.patient.deleteMany({});
  });

  afterAll(async () => {
    await fixture?.cleanup();
  });

  const register = (name: string, phone: string, branchId = 'branch') =>
    patients.create({ name, gender: 'FEMALE', phone } as any, branchId);
  const refusal = async (attempt: Promise<unknown>) => {
    const error = await attempt.then(() => null, (e: unknown) => e);
    expect(error).toBeInstanceOf(HttpException);
    return { status: (error as HttpException).getStatus(), body: (error as HttpException).getResponse() as any };
  };
  const rows = () => prisma.patient.count();

  it('refuses a second Usha P on the same phone and offers the first one', async () => {
    const first = await register('Usha P', '9154590788');

    const { status, body } = await refusal(register('Usha P', '9154590788'));

    expect(status).toBe(409);
    expect(body.message).toContain('already registered');
    expect(body.existingPatient).toMatchObject({ id: first.id, name: 'Usha P', phone: '9154590788' });
    expect(await rows()).toBe(1);
  });

  it('sees through case, spacing, punctuation and phone formatting', async () => {
    const first = await register('Usha P', '9154590788');

    for (const [name, phone] of [['  usha   p ', '9154590788'], ['USHA P.', '91545-90788'], ['Usha P', '91545 90788']]) {
      const { status, body } = await refusal(register(name, phone));
      expect([status, body.existingPatient.id]).toEqual([409, first.id]);
    }
    expect(await rows()).toBe(1);
  });

  it('matches a patient whose phone was saved with spaces before phones were stored as digits', async () => {
    const legacy = await prisma.patient.create({ data: { name: 'Usha P', gender: 'FEMALE', phone: '+91 91545 90788', branchId: 'branch' } });

    const { body } = await refusal(register('Usha P', '919154590788'));

    expect(body.existingPatient.id).toBe(legacy.id);
  });

  it('still registers a different person on a shared phone, in any script', async () => {
    await register('Usha P', '9154590788');
    await register('Meera P', '9154590788');
    await register('उषा', '9154590788');
    await register('सीता', '9154590788');
    await register('सुता', '9154590788');
    await register('Usha पाटिल', '9154590788');
    await register('Usha देशमुख', '9154590788');

    expect(await rows()).toBe(7);
  });

  it('keeps the branches apart and ignores an archived patient', async () => {
    await register('Usha P', '9154590788', 'other-branch');
    const archived = await register('Meera P', '9154590788');
    await prisma.patient.update({ where: { id: archived.id }, data: { isArchived: true } });

    await register('Usha P', '9154590788');
    await register('Meera P', '9154590788');

    expect(await rows()).toBe(4);
  });

  it('registers exactly one patient when the same person is submitted twice at once', async () => {
    const outcomes = await Promise.allSettled([register('Usha P', '9154590788'), register('Usha P', '9154590788')]);

    expect(outcomes.map((o) => o.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(await rows()).toBe(1);
  });
});
