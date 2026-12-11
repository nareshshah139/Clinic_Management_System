import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import PrescriptionBuilder from '@/components/visits/PrescriptionBuilder';
import { apiClient } from '@/lib/api';

let mockDeferredDiagnosis: string | undefined;
jest.mock('react', () => ({
  ...jest.requireActual('react'),
  useDeferredValue: (value: string) => mockDeferredDiagnosis ?? value,
}));
jest.mock('@/lib/api', () => ({
  apiClient: {
    get: jest.fn().mockResolvedValue([]),
    getPatient: jest.fn().mockResolvedValue({}),
    getClinicAssets: jest.fn().mockResolvedValue([]),
    getPrinterProfiles: jest.fn().mockResolvedValue([]),
    getAllPatientVisitHistory: jest.fn().mockResolvedValue([]),
    getPatientVisitHistory: jest.fn().mockResolvedValue({ visits: [] }),
    getPrescriptionTemplates: jest.fn().mockResolvedValue({ templates: [] }),
    getPrescriptionPrintEvents: jest.fn().mockResolvedValue({ totals: {} }),
    autocompletePrescriptionField: jest.fn().mockResolvedValue([]),
    createQuickPrescription: jest.fn().mockResolvedValue({ id: 'rx-new' }),
  },
}));
jest.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: jest.fn() }) }));

beforeEach(() => {
  jest.useFakeTimers();
  localStorage.clear();
  jest.mocked(apiClient.createQuickPrescription).mockClear();
});
afterEach(() => {
  mockDeferredDiagnosis = undefined;
  jest.mocked(apiClient.getAllPatientVisitHistory).mockResolvedValue([]);
  jest.useRealTimers();
});

const syncPrescription = React.createRef<(visitId: string) => Promise<void>>();

async function typeDiagnosisWithHistory(sourceDiagnosis: string, lines?: Array<Record<string, unknown>>) {
  const records = (lines ? [lines] : [7, 14].map((duration) => [{ drugName: 'Synthetic', duration, durationUnit: 'DAYS' }]))
    .map((items, index) => ({ id: `rx-${index}`, doctorId: 'doctor', diagnosis: sourceDiagnosis, items }));
  (apiClient.get as jest.Mock).mockImplementation(async (url) => (url === '/prescriptions/doctor/doctor' ? records : []));
  render(<PrescriptionBuilder patientId="learned-plan" visitId={null} doctorId="doctor" standalone syncPrescriptionRef={syncPrescription} />);
  await act(async () => { jest.advanceTimersByTime(1000); });
  fireEvent.change(screen.getByRole('textbox', { name: 'Diagnosis' }), { target: { value: 'Acne vulgaris' } });
  await screen.findByRole('button', { name: 'Reapply learned plan' });
}

describe('learned plan card', () => {
  it('says the source diagnosis matches exactly', async () => {
    await typeDiagnosisWithHistory('Acne vulgaris');
    expect(screen.getByText('Exact diagnosis match')).toBeInTheDocument();
    expect(screen.queryByText('Partial diagnosis match')).not.toBeInTheDocument();
  });

  it('says the source diagnosis only partly matches', async () => {
    await typeDiagnosisWithHistory('Acne vulgaris; Psoriasis');
    expect(screen.getByText('Partial diagnosis match')).toBeInTheDocument();
    expect(screen.queryByText('Exact diagnosis match')).not.toBeInTheDocument();
  });
});

describe('automatic treatment autofill', () => {
  it('fills the medicine when the diagnosis matches exactly', async () => {
    await typeDiagnosisWithHistory('Acne vulgaris');
    expect(screen.getByDisplayValue('Synthetic')).toBeInTheDocument();
  });

  it('leaves the treatment empty for a partial diagnosis match until the clinician applies it', async () => {
    await typeDiagnosisWithHistory('Acne vulgaris; Psoriasis');
    expect(screen.queryByDisplayValue('Synthetic')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Reapply learned plan' }));
    expect(screen.getByDisplayValue('Synthetic')).toBeInTheDocument();
  });
});

describe('reapplying a learned plan', () => {
  it('does nothing while the diagnosis is still settling, then works once it has settled', async () => {
    await typeDiagnosisWithHistory('Acne vulgaris');
    fireEvent.click(await screen.findByRole('button', { name: 'Undo autofill' }));
    expect(screen.queryByDisplayValue('Synthetic')).not.toBeInTheDocument();

    mockDeferredDiagnosis = 'Acne vulgaris';
    fireEvent.change(screen.getByRole('textbox', { name: 'Diagnosis' }), { target: { value: 'Acne' } });
    fireEvent.click(screen.getByRole('button', { name: 'Reapply learned plan' }));
    expect(screen.queryByDisplayValue('Synthetic')).not.toBeInTheDocument();

    mockDeferredDiagnosis = undefined;
    fireEvent.change(screen.getByRole('textbox', { name: 'Diagnosis' }), { target: { value: 'Acne vulgaris' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Reapply learned plan' }));
    expect(screen.getByDisplayValue('Synthetic')).toBeInTheDocument();
  });
});

describe('frequency of a medicine copied from an earlier prescription', () => {
  it('is read from a dose pattern it understands and left blank for one it does not', async () => {
    await typeDiagnosisWithHistory('Acne vulgaris', [
      { drugName: 'Readable', dosePattern: '1-0-1', duration: 5, durationUnit: 'DAYS' },
      { drugName: 'Unreadable', dosePattern: '1.5-0-1', duration: 5, durationUnit: 'DAYS' },
      { drugName: 'Bare', duration: 5, durationUnit: 'DAYS' },
    ]);
    await act(async () => { await syncPrescription.current?.('visit-1'); });

    const saved = jest.mocked(apiClient.createQuickPrescription).mock.calls[0][0] as { items: Array<{ drugName: string; frequency: string }> };
    expect(saved.items.map((item) => [item.drugName, item.frequency])).toEqual([
      ['Readable', 'TWICE_DAILY'],
      ['Unreadable', ''],
      ['Bare', 'ONCE_DAILY'],
    ]);
  });
});

describe('learned plan after the attending doctor changes', () => {
  const prescription = (doctorId: string, drugName: string) => ({
    id: `rx-${doctorId}`,
    doctorId,
    diagnosis: 'Acne vulgaris',
    items: [{ drugName, duration: 7, durationUnit: 'DAYS' }],
  });

  it('never presents the previous doctor’s prescriptions as the new doctor’s while theirs are loading', async () => {
    let loadSecondDoctor!: (rows: unknown[]) => void;
    (apiClient.get as jest.Mock).mockImplementation(async (url) => {
      if (url === '/prescriptions/doctor/doctor-one') return [prescription('doctor-one', 'First')];
      if (url === '/prescriptions/doctor/doctor-two') return new Promise((resolve) => { loadSecondDoctor = resolve; });
      return [];
    });
    const { rerender } = render(<PrescriptionBuilder patientId="learned-plan" visitId={null} doctorId="doctor-one" standalone />);
    await act(async () => { jest.advanceTimersByTime(1000); });
    rerender(<PrescriptionBuilder patientId="learned-plan" visitId={null} doctorId="doctor-two" standalone />);
    await act(async () => { jest.advanceTimersByTime(1000); });

    fireEvent.change(screen.getByRole('textbox', { name: 'Diagnosis' }), { target: { value: 'Acne vulgaris' } });
    await act(async () => { jest.advanceTimersByTime(1000); });
    expect(screen.queryByDisplayValue('First')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reapply learned plan' })).not.toBeInTheDocument();

    await act(async () => { loadSecondDoctor([prescription('doctor-two', 'Second')]); });
    expect(await screen.findByDisplayValue('Second')).toBeInTheDocument();
  });
});

describe('learned plan after the patient changes', () => {
  const visit = (drugName: string) => ({
    id: `visit-${drugName}`,
    createdAt: '2026-01-01T00:00:00Z',
    diagnosis: 'Acne vulgaris',
    prescriptionItems: [{ drugName, duration: 7, durationUnit: 'DAYS' }],
  });

  it('never offers the previous patient’s treatment while the next patient’s history is loading', async () => {
    let loadSecondPatient!: (rows: unknown[]) => void;
    (apiClient.get as jest.Mock).mockResolvedValue([]);
    jest.mocked(apiClient.getAllPatientVisitHistory).mockImplementation(async (patientId: string) => {
      if (patientId === 'patient-one') return [visit('First')];
      return new Promise((resolve) => { loadSecondPatient = resolve; });
    });
    const { rerender } = render(<PrescriptionBuilder patientId="patient-one" visitId={null} doctorId="doctor" standalone />);
    await act(async () => { jest.advanceTimersByTime(1000); });
    rerender(<PrescriptionBuilder patientId="patient-two" visitId={null} doctorId="doctor" standalone />);
    await act(async () => { jest.advanceTimersByTime(1000); });

    fireEvent.change(screen.getByRole('textbox', { name: 'Diagnosis' }), { target: { value: 'Acne vulgaris' } });
    await act(async () => { jest.advanceTimersByTime(1000); });
    expect(screen.queryByDisplayValue('First')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reapply learned plan' })).not.toBeInTheDocument();

    await act(async () => { loadSecondPatient([visit('Second')]); });
    expect(await screen.findByDisplayValue('Second')).toBeInTheDocument();
  });
});
