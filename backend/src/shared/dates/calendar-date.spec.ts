import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { IsCalendarDate, isCalendarDate } from './calendar-date';

class Sample {
  @IsCalendarDate()
  day: string;
}

describe('isCalendarDate', () => {
  it.each([
    '2026-04-30',
    '2024-02-29',
    '2000-02-29',
    '2026-12-31',
    '2026-01-01',
  ])('accepts the real day %s', (value) =>
    expect(isCalendarDate(value)).toBe(true),
  );

  it.each([
    '2026-04-31',
    '2026-02-29',
    '2026-02-30',
    '2100-02-29',
    '2026-13-01',
    '2026-00-10',
    '2026-01-00',
    '2026-1-5',
    '26-01-05',
    '2026/01/05',
    '2026-01-05T00:00:00.000Z',
    ' 2026-01-05',
    '',
  ])('rejects %p', (value) => expect(isCalendarDate(value)).toBe(false));

  it.each([undefined, null, 20260105, new Date('2026-01-05')])(
    'rejects the non-string %p',
    (value) => expect(isCalendarDate(value)).toBe(false),
  );
});

describe('IsCalendarDate', () => {
  it('names the field and the expected format when the day does not exist', async () => {
    const errors = await validate(
      plainToInstance(Sample, { day: '2026-04-31' }),
    );
    expect(errors[0].constraints).toEqual({
      isCalendarDate:
        'day must be a real calendar date in YYYY-MM-DD format, for example 2026-04-30',
    });
  });

  it('passes a real day', async () => {
    expect(
      await validate(plainToInstance(Sample, { day: '2024-02-29' })),
    ).toEqual([]);
  });
});
