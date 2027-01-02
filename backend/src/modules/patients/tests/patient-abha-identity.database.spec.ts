import { HttpException } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { localDatabase } from '../../../shared/testing/local-database';
import { PatientDeduplicationService } from '../patient-deduplication.service';
import { PatientsService } from '../patients.service';

const databaseTests = process.env.PATIENT_MERGE_TEST_DATABASE_URL ? describe : describe.skip;

const DIGITS = { S: '23456789012345', O: '34567890123456', O2: '45678901234567', P: '2345678901234', P2: '9876543210123' };
const GROUPINGS: Record<string, (digits: string) => string> = {
  plain: (d) => d,
  'XX-XXXX-XXXX-XXXX': (d) => `${d.slice(0, 2)}-${d.slice(2, 6)}-${d.slice(6, 10)}-${d.slice(10)}`,
  'XXXX-XXXX-XXXX-XX': (d) => `${d.slice(0, 4)}-${d.slice(4, 8)}-${d.slice(8, 12)}-${d.slice(12)}`,
  'XXXX XXXX XXXX XX': (d) => `${d.slice(0, 4)} ${d.slice(4, 8)} ${d.slice(8, 12)} ${d.slice(12)}`,
  'a leading non-breaking space': (d) => `\u00a0${d}`,
  'a trailing non-breaking space': (d) => `${d}\u00a0`,
  'a non-breaking space inside': (d) => `${d.slice(0, 7)}\u00a0${d.slice(7)}`,
};
const GROUPING_NAMES = Object.keys(GROUPINGS);
const KEYLESS_SUBMISSIONS: Record<string, string | undefined> = {
  absent: undefined,
  empty: '',
  'a 13-digit partial': DIGITS.P,
  'a 15-digit number': '234567890123456',
  'an ABHA address': 'usha@abdm',
  'an ABHA address with 14 digits': `${DIGITS.O}@abdm`,
};

type Expected = number | 'new' | 'nobody';
type Token = 'none' | 'partial' | 'partial2' | 'junk' | 'address' | 'S' | 'S2' | 'O' | 'O2';

databaseTests('One rule for what an ABHA ID says about who a patient is, on PostgreSQL', () => {
  let fixture: Awaited<ReturnType<typeof localDatabase>>;
  let prisma: PrismaClient;
  let patients: PatientsService;
  let doctorId: string;

  const NAME = 'Usha P';
  const mergeJob = () => Object.assign(new PatientDeduplicationService(prisma as any), { advisoryLockKey: 8042603 });
  const PHONE = '9154590788';

  beforeAll(async () => {
    fixture = await localDatabase(process.env.PATIENT_MERGE_TEST_DATABASE_URL!);
    prisma = fixture.prisma;
    for (const id of ['branch', 'other-branch']) await prisma.branch.create({ data: { id, name: id, address: 'Synthetic' } });
    doctorId = (await prisma.user.create({
      data: { email: 'abha-rule@example.invalid', password: 'no-login', firstName: 'Synthetic', lastName: 'Doctor', role: 'DOCTOR', branchId: 'branch' },
    })).id;
    patients = new PatientsService(prisma as any, {} as any, {} as any);
  }, 120000);

  afterEach(async () => {
    jest.restoreAllMocks();
    await prisma.visit.deleteMany({});
    await prisma.patient.deleteMany({});
  });

  afterAll(async () => {
    await fixture?.cleanup();
  });

  const rawOf = (token: Token, grouping: string): string | null => {
    switch (token) {
      case 'none': return null;
      case 'partial': return DIGITS.P;
      case 'partial2': return DIGITS.P2;
      case 'junk': return 'usha@abdm';
      case 'address': return `${DIGITS.O}@abdm`;
      case 'S': return GROUPINGS[grouping](DIGITS.S);
      case 'S2': return GROUPINGS[GROUPING_NAMES[(GROUPING_NAMES.indexOf(grouping) + 1) % GROUPING_NAMES.length]](DIGITS.S);
      case 'O': return GROUPINGS[grouping](DIGITS.O);
      case 'O2': return DIGITS.O2;
    }
  };

  const seed = (tokens: Token[], grouping: string, overrides: Record<string, unknown> = {}) =>
    Promise.all(
      tokens.map((token, age) =>
        prisma.patient.create({
          data: { name: NAME, gender: 'FEMALE', phone: PHONE, branchId: 'branch', abhaId: rawOf(token, grouping), createdAt: new Date(Date.UTC(2026, 0, 1 + age)), ...overrides } as any,
        }),
      ),
    );

  const register = (abhaId: string | undefined, overrides: Record<string, unknown> = {}) =>
    patients.create({ name: NAME, gender: 'FEMALE', phone: PHONE, abhaId, ...overrides } as any, 'branch');

  const attempt = async (abhaId: string | undefined, overrides: Record<string, unknown> = {}) => {
    const outcome = await register(abhaId, overrides).then(
      (created) => ({ created }),
      (error: unknown) => ({ error }),
    );
    if ('created' in outcome) return { status: 201, id: outcome.created.id };
    expect(outcome.error).toBeInstanceOf(HttpException);
    const error = outcome.error as HttpException;
    return { status: error.getStatus(), id: (error.getResponse() as any).existingPatient?.id as string | undefined };
  };

  describe('registering', () => {
    const withUsableKey: Array<[Token[], Expected]> = [
      [[], 'new'],
      [['none'], 0],
      [['partial'], 0],
      [['junk'], 0],
      [['S'], 0],
      [['O'], 'new'],
      [['O', 'O2'], 'new'],
      [['partial', 'S'], 1],
      [['S', 'partial'], 0],
      [['none', 'S'], 1],
      [['S', 'none'], 0],
      [['partial', 'O'], 0],
      [['O', 'partial'], 1],
      [['O', 'S'], 1],
      [['S', 'O'], 0],
      [['O', 'none'], 1],
      [['none', 'O'], 0],
      [['partial', 'none'], 0],
      [['none', 'partial'], 0],
      [['O', 'partial', 'S'], 2],
      [['S', 'O', 'none'], 0],
      [['address'], 0],
      [['address', 'S'], 1],
      [['S', 'address'], 0],
      [['S', 'S2'], 0],
      [['O', 'S', 'S2'], 1],
    ];
    const withoutUsableKey: Array<[Token[], Expected]> = [
      [[], 'new'],
      [['none'], 0],
      [['partial'], 0],
      [['address'], 0],
      [['S'], 0],
      [['O'], 0],
      [['S', 'S2'], 0],
      [['S', 'none'], 0],
      [['none', 'S'], 0],
      [['partial', 'S'], 0],
      [['S', 'partial'], 0],
      [['S', 'address'], 0],
      [['S', 'O'], 'nobody'],
      [['O', 'S'], 'nobody'],
      [['O', 'S', 'none'], 'nobody'],
      [['none', 'O', 'S'], 'nobody'],
      [['S', 'S2', 'O'], 'nobody'],
    ];
    const label = (tokens: Token[]) => `[${tokens.join(', ') || 'nobody'}]`;
    const check = async (tokens: Token[], grouping: string, submitted: string | undefined, expected: Expected) => {
      const existing = await seed(tokens, grouping);
      const result = await attempt(submitted);
      if (expected === 'new') expect({ status: result.status, isExisting: existing.some((p) => p.id === result.id) }).toEqual({ status: 201, isExisting: false });
      else if (expected === 'nobody') expect(result).toEqual({ status: 409, id: undefined });
      else expect(result).toEqual({ status: 409, id: existing[expected].id });
      expect(await prisma.patient.count()).toBe(existing.length + (expected === 'new' ? 1 : 0));
    };

    describe.each(GROUPING_NAMES)('a submitted ABHA ID written %s', (grouping) => {
      it.each(withUsableKey)('with %j already on file, oldest first, gives %s', (tokens, expected) =>
        check(tokens, grouping, GROUPINGS[grouping](DIGITS.S), expected));
    });

    describe.each(Object.entries(KEYLESS_SUBMISSIONS))('a submission with %s as its ABHA ID', (_name, submitted) => {
      it.each(withoutUsableKey)('with %j already on file, oldest first, gives %s', (tokens, expected) =>
        check(tokens, 'plain', submitted, expected));
    });

    describe.each(GROUPING_NAMES)('the same number on file written %s', (stored) => {
      it.each(GROUPING_NAMES)('is the same number as one submitted written %s', async (submitted) => {
        const [existing] = await seed(['S'], stored);
        expect(await attempt(GROUPINGS[submitted](DIGITS.S))).toEqual({ status: 409, id: existing.id });
      });
    });

    describe('a phone number saved in another format', () => {
      it.each([
        ['91545 90788', '9154590788', 'the record'],
        ['91545-90788', '9154590788', 'the record'],
        ['(91545) 90788', '9154590788', 'the record'],
        ['+91 91545 90788', '+919154590788', 'the record'],
        ['91545 90788', '+9154590788', 'the record'],
        ['+91 91545 90788', '9154590788', 'a new patient'],
        ['91545 90789', '9154590788', 'a new patient'],
      ])('on file as %j, submitted as %j, gives %s', async (stored, submitted, expected) => {
        const [existing] = await seed(['none'], 'plain', { phone: stored });

        const result = await attempt(undefined, { phone: submitted });

        expect(result).toEqual(expected === 'the record' ? { status: 409, id: existing.id } : { status: 201, id: expect.not.stringMatching(existing.id) });
        expect(await prisma.patient.count()).toBe(expected === 'the record' ? 1 : 2);
      });

      it.each([
        ['O', 'a new patient'],
        ['S', 'the record'],
        ['partial', 'the record'],
        ['none', 'the record'],
      ] as Array<[Token, string]>)('with ABHA %s on file and S submitted, gives %s', async (token, expected) => {
        const [existing] = await seed([token], 'XX-XXXX-XXXX-XXXX', { phone: '91545 90788' });

        const result = await attempt(DIGITS.S);

        expect(result.status).toBe(expected === 'the record' ? 409 : 201);
        expect(result.id === existing.id).toBe(expected === 'the record');
      });
    });

    const refusal = async () => {
      const error = await register(DIGITS.S).then(() => null, (e: unknown) => e);
      expect(error).toBeInstanceOf(HttpException);
      return { status: (error as HttpException).getStatus(), body: (error as HttpException).getResponse() as any };
    };
    const ANOTHER_PATIENT = 'This ABHA number is already registered to another patient. Check the number, or find the patient by search.';

    describe('a number held by one active patient', () => {
      it.each([
        ['the name', { name: NAME, phone: '9123456789' }],
        ['the phone', { name: 'Meera Nair', phone: PHONE }],
        ['both', { name: NAME, phone: PHONE }],
        ['the name in another case and spacing', { name: ' usha   p', phone: '9123456789' }],
        ['the name apart from a full stop at its end', { name: 'Usha P.', phone: '9123456789' }],
      ])('offers the holder when it matches on %s', async (_what, holder) => {
        const [held] = await seed(['S'], 'XX-XXXX-XXXX-XXXX', holder);

        expect(await attempt(DIGITS.S)).toEqual({ status: 409, id: held.id });
      });

      it('offers nobody when the holder matches neither the name nor the phone', async () => {
        await seed(['S'], 'XX-XXXX-XXXX-XXXX', { name: 'Meera Nair', phone: '9123456789' });

        const { status, body } = await refusal();

        expect(status).toBe(409);
        expect(body).not.toHaveProperty('existingPatient');
        expect(body).toMatchObject({ code: 'PATIENT_ABHA_TAKEN', message: ANOTHER_PATIENT });
        expect(await prisma.patient.count()).toBe(1);
      });

      it('offers nobody for such a holder even when an older record matches the name and phone', async () => {
        await seed(['none'], 'plain');
        await prisma.patient.create({
          data: { name: 'Meera Nair', gender: 'FEMALE', phone: '9123456789', branchId: 'branch', abhaId: GROUPINGS['XXXX-XXXX-XXXX-XX'](DIGITS.S) },
        });

        const { status, body } = await refusal();

        expect([status, body.existingPatient, body.code, body.message]).toEqual([409, undefined, 'PATIENT_ABHA_TAKEN', ANOTHER_PATIENT]);
      });
    });

    describe('a number held by several active patients, written two ways', () => {
      const usha = { name: NAME, phone: PHONE };
      const meera = { name: 'Meera Nair', phone: '9123456789' };
      const asha = { name: 'Asha Rao', phone: '9000000001' };
      const meeraAtPhone = () => ({ name: 'Meera Nair', phone: PHONE });
      const hold = (people: Array<{ name: string; phone: string }>) =>
        Promise.all(
          people.map((person, age) =>
            prisma.patient.create({
              data: { ...person, gender: 'FEMALE', branchId: 'branch', abhaId: GROUPINGS[GROUPING_NAMES[age % GROUPING_NAMES.length]](DIGITS.S), createdAt: new Date(Date.UTC(2026, 0, 1 + age)) },
            }),
          ),
        );

      it.each([
        ['the newer one matches the name and phone', [meera, usha], 1],
        ['the older one matches the name and phone', [usha, meera], 0],
        ['one of three matches the name and phone', [meera, usha, asha], 1],
        ['both match, which makes them the same person twice', [usha, usha], 0],
      ] as Array<[string, Array<{ name: string; phone: string }>, number]>)('chooses the oldest of those that settle it when %s', async (_why, people, expected) => {
        const held = await hold(people);

        expect(await attempt(DIGITS.S)).toEqual({ status: 409, id: held[expected].id });
      });

      it.each([
        ['one has the name and the other the phone', [{ name: NAME, phone: '9123456789' }, { name: 'Meera Nair', phone: PHONE }]],
        ['two have the name and none both', [{ name: NAME, phone: '9123456789' }, { name: NAME, phone: '9000000001' }]],
        ['only one has the phone', [meeraAtPhone(), asha]],
        ['only one has the name', [{ name: NAME, phone: '9123456789' }, asha]],
        ['neither matches and they are different people', [meera, asha]],
        ['none match and they are three different people', [meera, asha, { name: 'Kavya Rao', phone: '9000000002' }]],
        ['none match and they are the same person twice', [meera, meera]],
      ] as Array<[string, Array<{ name: string; phone: string }>]>)('offers nobody and names another patient when %s', async (_why, people) => {
        await hold(people);

        const { status, body } = await refusal();

        expect([status, body.existingPatient, body.code, body.message]).toEqual([409, undefined, 'PATIENT_ABHA_TAKEN', ANOTHER_PATIENT]);
        expect(await prisma.patient.count()).toBe(people.length);
      });
    });

    it('asks staff to pick when records with the same name and phone carry different numbers and none was typed', async () => {
      await seed(['S', 'O'], 'plain');

      const error = await register(undefined).then(() => null, (e: unknown) => e);

      expect((error as HttpException).getStatus()).toBe(409);
      expect((error as HttpException).getResponse()).toEqual({ code: 'PATIENT_AMBIGUOUS_MATCH', message: expect.stringContaining('pick') });
    });

    it('does not take a stored ABHA address with the same 14 digits for a holder of the number', async () => {
      await seed(['address'], 'plain', { name: 'Meera Nair', phone: '9123456789' });

      expect((await attempt(DIGITS.O)).status).toBe(201);
    });

    it('ignores an archived holder and a holder in another branch', async () => {
      await seed(['S'], 'XX-XXXX-XXXX-XXXX', { name: 'Meera Nair', phone: '9123456789', isArchived: true });
      await seed(['S'], 'XXXX-XXXX-XXXX-XX', { name: 'Asha Rao', phone: '9000000001', branchId: 'other-branch' });

      expect((await attempt(DIGITS.S)).status).toBe(201);
    });

    it('registers one patient when two people are submitted at once with the same number', async () => {
      const outcomes = await Promise.allSettled([
        register(GROUPINGS.plain(DIGITS.S), { name: 'Meera Nair', phone: '9123456789' }),
        register(GROUPINGS['XX-XXXX-XXXX-XXXX'](DIGITS.S), { name: 'Asha Rao', phone: '9000000001' }),
      ]);

      expect(outcomes.map((o) => o.status).sort()).toEqual(['fulfilled', 'rejected']);
      expect(await prisma.patient.count()).toBe(1);
    });

    it.each([
      ['a leading non-breaking space', '\u00a023456789012345'],
      ['a trailing non-breaking space', '23456789012345\u00a0'],
      ['an ideographic space inside', '2345678\u30009012345'],
    ])('finds the holder of a number saved with %s', async (_what, stored) => {
      await seed(['none'], 'plain', { name: 'Meera Nair', phone: '9123456789', abhaId: stored });

      expect(await attempt('23456789012345')).toEqual({ status: 409, id: undefined });
      expect(await prisma.patient.count()).toBe(1);
    });

    describe('the reported cases', () => {
      it('keeps a complete number written 4-4-4-2 as a different person from another complete number', async () => {
        const [existing] = await seed(['S'], 'plain');

        const result = await attempt('1234-5678-9012-34');

        expect(result.status).toBe(201);
        expect(result.id).not.toBe(existing.id);
      });

      it('answers with the record holding the submitted number, not an older record with a partial one', async () => {
        const [, newer] = await seed(['partial', 'O'], 'plain');

        expect(await attempt(DIGITS.O)).toEqual({ status: 409, id: newer.id });
      });
    });
  });

  describe('merging', () => {
    const logWarnings = (service: PatientDeduplicationService) => jest.spyOn((service as any).logger, 'warn').mockImplementation(() => undefined);
    const rows: Array<{ records: Token[]; keeps: Token | 'skipped'; releasedOn?: number }> = [
      { records: ['none', 'none'], keeps: 'none' },
      { records: ['partial', 'none'], keeps: 'partial' },
      { records: ['none', 'partial'], keeps: 'none' },
      { records: ['partial', 'partial2'], keeps: 'partial' },
      { records: ['S', 'none'], keeps: 'S' },
      { records: ['none', 'S'], keeps: 'S', releasedOn: 1 },
      { records: ['partial', 'S'], keeps: 'S', releasedOn: 1 },
      { records: ['S', 'partial'], keeps: 'S' },
      { records: ['S', 'S2'], keeps: 'S' },
      { records: ['S', 'partial', 'none'], keeps: 'S' },
      { records: ['partial', 'none', 'S'], keeps: 'S', releasedOn: 2 },
      { records: ['none', 'S', 'S2'], keeps: 'S', releasedOn: 1 },
      { records: ['S', 'O'], keeps: 'skipped' },
      { records: ['O', 'S'], keeps: 'skipped' },
      { records: ['S', 'none', 'O'], keeps: 'skipped' },
      { records: ['partial', 'S', 'O'], keeps: 'skipped' },
      { records: ['S', 'address'], keeps: 'S' },
      { records: ['address', 'S'], keeps: 'S', releasedOn: 1 },
      { records: ['address', 'none'], keeps: 'address' },
      { records: ['none', 'address'], keeps: 'none' },
      { records: ['O', 'address'], keeps: 'O' },
    ];

    describe.each(GROUPING_NAMES)('with the number written %s', (grouping) => {
      it.each(rows)('the records $records give $keeps', async ({ records, keeps, releasedOn }) => {
        const people = await seed(records, grouping);
        for (const person of people) await prisma.visit.create({ data: { patientId: person.id, doctorId, complaints: '[]' } });
        const service = mergeJob();
        const warned = logWarnings(service);

        const summary = await service.runDuplicatePatientMergeJob();

        const after = await Promise.all(people.map((p) => prisma.patient.findUniqueOrThrow({ where: { id: p.id } })));
        const visitCounts = await Promise.all(people.map((p) => prisma.visit.count({ where: { patientId: p.id } })));
        if (keeps === 'skipped') {
          expect(summary).toMatchObject({ duplicateGroupsFound: 1, duplicateGroupsMerged: 0 });
          expect(after.map((p) => p.isArchived)).toEqual(records.map(() => false));
          expect(after.map((p) => p.abhaId)).toEqual(records.map((token) => rawOf(token, grouping)));
          expect(visitCounts).toEqual(records.map(() => 1));
          expect(warned).toHaveBeenCalledWith(expect.stringContaining('different ABHA IDs'));
        } else {
          expect(summary).toMatchObject({ duplicateGroupsMerged: 1, patientsArchived: records.length - 1 });
          expect(after.map((p) => p.isArchived)).toEqual(records.map((_, i) => i > 0));
          expect(after[0].abhaId).toBe(rawOf(keeps, grouping));
          if (releasedOn !== undefined) expect(after[releasedOn].abhaId).toBeNull();
          expect(visitCounts).toEqual(records.map((_, i) => (i === 0 ? records.length : 0)));
          expect(warned).not.toHaveBeenCalled();
        }
      });
    });

    describe('the reported cases', () => {
      it('keeps apart a complete number and the same-looking one written 4-4-4-2 when they differ', async () => {
        const [first, second] = await Promise.all([
          prisma.patient.create({ data: { name: NAME, gender: 'FEMALE', phone: PHONE, branchId: 'branch', abhaId: '23456789012345', createdAt: new Date(Date.UTC(2026, 0, 1)) } }),
          prisma.patient.create({ data: { name: NAME, gender: 'FEMALE', phone: PHONE, branchId: 'branch', abhaId: '1234-5678-9012-34', createdAt: new Date(Date.UTC(2026, 0, 2)) } }),
        ]);

        const summary = await mergeJob().runDuplicatePatientMergeJob();

        expect(summary).toMatchObject({ duplicateGroupsMerged: 0 });
        expect((await prisma.patient.findMany({ where: { id: { in: [first.id, second.id] } } })).map((p) => p.isArchived)).toEqual([false, false]);
      });

      it('keeps two people apart when one number was saved with a leading non-breaking space', async () => {
        const [first, second] = await Promise.all([
          prisma.patient.create({ data: { name: NAME, gender: 'FEMALE', phone: PHONE, branchId: 'branch', abhaId: '\u00a023456789012345', createdAt: new Date(Date.UTC(2026, 0, 1)) } }),
          prisma.patient.create({ data: { name: NAME, gender: 'FEMALE', phone: PHONE, branchId: 'branch', abhaId: '34567890123456', createdAt: new Date(Date.UTC(2026, 0, 2)) } }),
        ]);
        for (const person of [first, second]) await prisma.visit.create({ data: { patientId: person.id, doctorId, complaints: '[]' } });

        const summary = await mergeJob().runDuplicatePatientMergeJob();

        expect(summary).toMatchObject({ duplicateGroupsFound: 1, duplicateGroupsMerged: 0 });
        expect((await prisma.patient.findMany({ where: { id: { in: [first.id, second.id] } } })).map((p) => p.isArchived)).toEqual([false, false]);
        expect(await Promise.all([first, second].map((p) => prisma.visit.count({ where: { patientId: p.id } })))).toEqual([1, 1]);
      });

      it('moves a complete number to the kept record exactly as stored, even when another duplicate holds it trimmed', async () => {
        const stored = ['2345678901234', '23456789012345 ', '23456789012345'];
        const people = await Promise.all(
          stored.map((abhaId, age) => prisma.patient.create({ data: { name: NAME, gender: 'FEMALE', phone: PHONE, branchId: 'branch', abhaId, createdAt: new Date(Date.UTC(2026, 0, 1 + age)) } })),
        );
        for (const person of people) await prisma.visit.create({ data: { patientId: person.id, doctorId, complaints: '[]' } });

        const summary = await mergeJob().runDuplicatePatientMergeJob();

        expect(summary).toMatchObject({ duplicateGroupsMerged: 1, patientsArchived: 2 });
        expect((await prisma.patient.findUniqueOrThrow({ where: { id: people[0].id } })).abhaId).toBe('23456789012345 ');
        expect(await Promise.all(people.map((p) => prisma.visit.count({ where: { patientId: p.id } })))).toEqual([3, 0, 0]);
      });

      it('leaves the complete number on the kept record when the older record had a partial one', async () => {
        const [older, newer] = await Promise.all([
          prisma.patient.create({ data: { name: NAME, gender: 'FEMALE', phone: PHONE, branchId: 'branch', abhaId: '1234567890123', createdAt: new Date(Date.UTC(2026, 0, 1)) } }),
          prisma.patient.create({ data: { name: NAME, gender: 'FEMALE', phone: PHONE, branchId: 'branch', abhaId: '12345678901234', createdAt: new Date(Date.UTC(2026, 1, 1)) } }),
        ]);

        await mergeJob().runDuplicatePatientMergeJob();

        expect((await prisma.patient.findUniqueOrThrow({ where: { id: older.id } })).abhaId).toBe('12345678901234');
        expect((await prisma.patient.findUniqueOrThrow({ where: { id: newer.id } })).abhaId).toBeNull();
      });
    });
  });
});
