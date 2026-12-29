import { BadRequestException } from '@nestjs/common';
import { VisitsService } from '../visits.service';

const NOW = new Date('2026-12-30T01:30:00+05:30');
const YESTERDAY = '2026-12-29';
const TODAY = '2026-12-30';
const LATER = '2027-01-13';
const LAST_WEEK = '2026-12-22';
const REFUSAL = new BadRequestException('Review Date cannot be before today. Pick today or a later date.');

function clinic(savedReviewDate?: string) {
  let visit: any = savedReviewDate === undefined ? null : {
    id: 'v', version: 1, status: 'IN_PROGRESS', consultationType: 'IN_PERSON', appointmentId: null,
    followUp: new Date(savedReviewDate), plan: JSON.stringify({ followUpDate: savedReviewDate }), createdAt: new Date('2026-12-20T05:00:00.000Z'),
  };
  const db: any = {
    $queryRaw: jest.fn().mockResolvedValue([{ id: 'p' }]),
    $transaction: jest.fn(async (run) => run(db)),
    patient: { findFirst: jest.fn().mockResolvedValue({ id: 'p' }), updateMany: jest.fn() },
    user: { findFirst: jest.fn().mockResolvedValue({ id: 'd' }) },
    visit: {
      findFirst: jest.fn(async () => visit),
      create: jest.fn(async ({ data }) => (visit = { ...data, id: 'v', version: 0, status: 'IN_PROGRESS', createdAt: NOW })),
      update: jest.fn(async ({ data: { version, ...data } }) => (visit = { ...visit, ...data, version: visit.version + 1 })),
    },
  };
  const service = new VisitsService(db);
  return {
    start: (followUpDate: string) => service.create({ patientId: 'p', doctorId: 'd', complaints: [], treatmentPlan: { followUpDate } } as any, 'branch'),
    save: (followUpDate: string | null) => service.update('v', { treatmentPlan: { followUpDate } } as any, 'branch'),
    complete: (followUpDate: string) => service.complete('v', { followUpDate } as any, 'branch'),
    reviewDate: () => visit?.followUp?.toISOString().slice(0, 10) ?? null,
    status: () => visit?.status ?? null,
  };
}

beforeEach(() => jest.useFakeTimers().setSystemTime(NOW));
afterEach(() => jest.useRealTimers());

describe('a review date before the clinic day', () => {
  it('cannot start a visit', async () => {
    const visit = clinic();
    await expect(visit.start(YESTERDAY)).rejects.toThrow(REFUSAL);
    expect(visit.status()).toBeNull();
  });

  it('cannot be saved onto a visit', async () => {
    const visit = clinic(LATER);
    await expect(visit.save(YESTERDAY)).rejects.toThrow(REFUSAL);
    expect(visit.reviewDate()).toBe(LATER);
  });

  it('cannot be set while completing a visit', async () => {
    const visit = clinic(LATER);
    await expect(visit.complete(YESTERDAY)).rejects.toThrow(REFUSAL);
    expect([visit.status(), visit.reviewDate()]).toEqual(['IN_PROGRESS', LATER]);
  });

  it('is judged by the clinic day when sent as a timestamp', async () => {
    await expect(clinic(LATER).save('2026-12-29T18:00:00.000Z')).rejects.toThrow(REFUSAL);
    const visit = clinic(LATER);
    await visit.save('2026-12-29T19:00:00.000Z');
    expect(visit.reviewDate()).toBe(YESTERDAY);
  });

  it('cannot replace an older review date', async () => {
    const visit = clinic(LAST_WEEK);
    await expect(visit.save(YESTERDAY)).rejects.toThrow(REFUSAL);
    expect(visit.reviewDate()).toBe(LAST_WEEK);
  });
});

describe('a review date the clinic allows', () => {
  it.each([TODAY, LATER])('accepts %s when starting, saving and completing', async (day) => {
    const started = clinic();
    await started.start(day);
    expect(started.reviewDate()).toBe(day);
    const saved = clinic(LAST_WEEK);
    await saved.save(day);
    expect(saved.reviewDate()).toBe(day);
    const completed = clinic(LAST_WEEK);
    await completed.complete(day);
    expect([completed.status(), completed.reviewDate()]).toEqual(['COMPLETED', day]);
  });

  it('keeps an old visit saveable and completable when its saved past date is sent again', async () => {
    const visit = clinic(LAST_WEEK);
    await visit.save(LAST_WEEK);
    await visit.complete(LAST_WEEK);
    expect([visit.status(), visit.reviewDate()]).toEqual(['COMPLETED', LAST_WEEK]);
  });

  it('can be cleared', async () => {
    const visit = clinic(LAST_WEEK);
    await visit.save(null);
    expect(visit.reviewDate()).toBeNull();
  });
});
