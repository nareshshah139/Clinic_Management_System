import { useState } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import PrescriptionBuilder from '@/components/visits/PrescriptionBuilder';

jest.mock('@/lib/api', () => ({ apiClient: {
  get: jest.fn().mockResolvedValue([]), getPatient: jest.fn().mockResolvedValue({}),
  getClinicAssets: jest.fn().mockResolvedValue([]), getPrinterProfiles: jest.fn().mockResolvedValue([]),
  getAllPatientVisitHistory: jest.fn().mockResolvedValue([]), getPatientVisitHistory: jest.fn().mockResolvedValue({ visits: [] }),
  getPrescriptionTemplates: jest.fn().mockResolvedValue({ templates: [] }),
  getPrescriptionPrintEvents: jest.fn().mockResolvedValue({ totals: {} }),
  autocompletePrescriptionField: jest.fn().mockResolvedValue([]),
} }));
jest.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: jest.fn() }) }));

const PASSED = 'This date has passed. Pick today or a later date.';

function Visit({ saved, readOnly }: { saved: string; readOnly?: boolean }) {
  const [reviewDate, setReviewDate] = useState(saved);
  return <PrescriptionBuilder patientId="review-date" visitId={null} doctorId="doctor" readOnly={readOnly} reviewDate={reviewDate} onChangeReviewDate={setReviewDate} />;
}
async function open(saved = '', readOnly = false) {
  render(<Visit saved={saved} readOnly={readOnly} />);
  await act(async () => { jest.advanceTimersByTime(1000); });
  return screen.getByLabelText('Review date') as HTMLInputElement;
}

beforeEach(() => {
  jest.useFakeTimers().setSystemTime(new Date('2026-12-30T01:30:00+05:30'));
  localStorage.clear();
});
afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });

describe('visit review date', () => {
  it('lets the picker offer the clinic day and later only', async () => {
    expect((await open()).min).toBe('2026-12-30');
  });

  it('says so when a typed date is before the clinic day, and not for today', async () => {
    const reviewDate = await open();

    fireEvent.change(reviewDate, { target: { value: '2026-12-29' } });
    expect(reviewDate).toHaveAccessibleDescription(PASSED);
    expect(reviewDate).toHaveAttribute('aria-invalid', 'true');

    fireEvent.change(reviewDate, { target: { value: '2026-12-30' } });
    expect(screen.queryByText(PASSED)).not.toBeInTheDocument();
    expect(reviewDate).toHaveAttribute('aria-invalid', 'false');
  });

  it('flags an old saved review date on a visit that can still be edited', async () => {
    expect(await open('2026-12-22')).toHaveAccessibleDescription(PASSED);
  });

  it('leaves a read-only completed visit alone', async () => {
    await open('2026-12-22', true);
    expect(screen.queryByText(PASSED)).not.toBeInTheDocument();
  });

  it('gives the field ISO days in a browser whose en-CA dates are slashed', async () => {
    const Format = Intl.DateTimeFormat;
    jest.spyOn(Intl, 'DateTimeFormat').mockImplementation(((locale?: string, options?: Intl.DateTimeFormatOptions) => new Format(locale === 'en-CA' ? 'en-US' : locale, options)) as never);
    const reviewDate = await open();
    expect(reviewDate.min).toBe('2026-12-30');
    fireEvent.click(within(reviewDate.parentElement!).getByRole('button', { name: '7d' }));
    expect(reviewDate.value).toBe('2027-01-06');
  });

  it('counts the quick buttons from the clinic day', async () => {
    const reviewDate = await open();
    fireEvent.click(within(reviewDate.parentElement!).getByRole('button', { name: '7d' }));
    expect(reviewDate.value).toBe('2027-01-06');
  });
});
