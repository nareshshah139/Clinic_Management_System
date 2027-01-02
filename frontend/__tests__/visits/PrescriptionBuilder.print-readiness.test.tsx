import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

import * as toastHook from '@/hooks/use-toast';

jest.setTimeout(15_000);

function ToastMessage() {
  const { toasts } = toastHook.useToast();
  return <output data-testid="toast-message">{String(toasts[0]?.description || '')}</output>;
}

jest.mock('@/lib/api', () => ({
  apiClient: {
    get: jest.fn().mockResolvedValue({}),
    updateVisit: jest.fn(),
    createPrescription: jest.fn().mockResolvedValue({ id: 'saved-rx' }),
    patch: jest.fn().mockResolvedValue({ id: 'saved-rx' }),
    updatePrescription: jest.fn().mockResolvedValue({ id: 'saved-rx' }),
    getClinicAssets: jest.fn().mockResolvedValue([]),
    getDoctorSignature: jest.fn().mockResolvedValue({ signature: null }),
    getPatientVisitHistory: jest.fn().mockResolvedValue({ visits: [] }),
    getPrinterProfiles: jest.fn().mockResolvedValue([]),
    getPrescriptionTemplates: jest.fn().mockResolvedValue({ templates: [] }),
    getPrescriptionPrintEvents: jest.fn().mockResolvedValue({ totals: {} }),
    recordPrescriptionPrintEvent: jest.fn().mockResolvedValue({}),
    autocompletePrescriptionField: jest.fn().mockResolvedValue([]),
    translateTexts: jest.fn().mockResolvedValue({ translations: [] }),
    previewDrugInteractions: jest.fn().mockResolvedValue({ interactions: [] }),
  },
}));

jest.mock('@/lib/pdf-export', () => ({
  renderPrescriptionPages: jest.fn().mockResolvedValue(new Blob(['pdf'])),
  waitForSignatureImages: jest.fn().mockResolvedValue(undefined),
}));

let paginationGate: Promise<void> | undefined;

jest.mock('pagedjs', () => ({
  Previewer: class {
    async preview(_html: string, _css: string[], host: HTMLElement) {
      const addPage = (label: string) => host.insertAdjacentHTML('beforeend',
        `<div class="pagedjs_page"><div class="pagedjs_pagebox"><div class="pagedjs_page_content">${label}</div></div></div>`);
      addPage('Amoxicillin page one');
      await paginationGate;
      addPage('Amoxicillin page two');
      return { pages: 2 };
    }
  },
}));

const rxDrug = (drugName: string) => ({ drugName, dosage: 1, dosageUnit: 'TABLET', frequency: 'ONCE_DAILY', dosePattern: '1-0-0', duration: 5, durationUnit: 'DAYS' });
const livePages = () => document.querySelectorAll('#pagedjs-container .pagedjs_page');
const printHostPages = () => document.querySelectorAll('#prescription-print-host .pagedjs_page');

let print: jest.SpyInstance;
let originalCreateObjectURL: typeof URL.createObjectURL;
let originalRevokeObjectURL: typeof URL.revokeObjectURL;
let originalRaf: typeof window.requestAnimationFrame;

import PrescriptionBuilder from '@/components/visits/PrescriptionBuilder';

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('rxDraft:print-readiness:visit', JSON.stringify({ items: [rxDrug('Amoxicillin')] }));
  jest.useFakeTimers();
  print = jest.spyOn(window, 'print').mockImplementation(() => {});
  originalCreateObjectURL = URL.createObjectURL;
  originalRevokeObjectURL = URL.revokeObjectURL;
  originalRaf = window.requestAnimationFrame;
  URL.createObjectURL = jest.fn(() => 'blob:paged-css') as typeof URL.createObjectURL;
  URL.revokeObjectURL = jest.fn() as typeof URL.revokeObjectURL;
  window.requestAnimationFrame = ((callback: FrameRequestCallback) => { callback(0); return 1; }) as typeof window.requestAnimationFrame;
  jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ top: 0, left: 0, bottom: 1000, right: 800, width: 800, height: 1000 } as DOMRect);
});

afterEach(() => {
  paginationGate = undefined;
  window.dispatchEvent(new Event('afterprint'));
  jest.clearAllTimers();
  jest.useRealTimers();
  jest.restoreAllMocks();
  URL.createObjectURL = originalCreateObjectURL;
  URL.revokeObjectURL = originalRevokeObjectURL;
  window.requestAnimationFrame = originalRaf;
});

async function openSettledPreview(onBeforeExport: () => Promise<string>) {
  render(<><PrescriptionBuilder patientId="print-readiness" visitId="visit" doctorId="doctor" onBeforeExport={onBeforeExport} /><ToastMessage /></>);
  await screen.findByDisplayValue('Amoxicillin');
  fireEvent.click(await screen.findByText('Print Preview'));
  await act(async () => { jest.advanceTimersByTime(400); });
  await waitFor(() => {
    expect(livePages()).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Print' })).toBeEnabled();
  });
}

function holdPagination() {
  let release!: () => void;
  paginationGate = new Promise<void>(resolve => { release = resolve; });
  return () => act(async () => { release(); });
}

describe('browser print after the visit save', () => {
  it('prints every page when nothing changes while the visit saves', async () => {
    let confirmVisit!: (id: string) => void;
    await openSettledPreview(() => new Promise<string>(resolve => { confirmVisit = resolve; }));

    fireEvent.click(screen.getByRole('button', { name: 'Print' }));
    await act(async () => { confirmVisit('visit'); });

    await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
    expect(printHostPages()).toHaveLength(2);
  });

  it('does not print a partial page set when pagination restarts while the visit saves, and prints the complete set on retry', async () => {
    let confirmVisit!: (id: string) => void;
    await openSettledPreview(() => new Promise<string>(resolve => { confirmVisit = resolve; }));
    const releasePagination = holdPagination();

    fireEvent.click(screen.getByRole('button', { name: 'Print' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Space-optimized layout' }));
    await act(async () => { jest.advanceTimersByTime(200); });
    expect(screen.getByText('Processing pagination...')).toBeInTheDocument();
    expect(livePages()).toHaveLength(1);

    await act(async () => { confirmVisit('visit'); });
    await act(async () => { jest.advanceTimersByTime(100); });

    expect(print).not.toHaveBeenCalled();
    expect(document.getElementById('prescription-print-host')).toBeNull();
    expect(screen.getByTestId('toast-message')).toHaveTextContent(/print again/i);

    await releasePagination();
    await waitFor(() => expect(livePages()).toHaveLength(2));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Print' })).toBeEnabled());

    fireEvent.click(screen.getByRole('button', { name: 'Print' }));
    await act(async () => { confirmVisit('visit'); });
    await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
    expect(printHostPages()).toHaveLength(2);
  });

  it('does not print pages made for the previous layout when the layout changes just before the save returns', async () => {
    let confirmVisit!: (id: string) => void;
    await openSettledPreview(() => new Promise<string>(resolve => { confirmVisit = resolve; }));

    fireEvent.click(screen.getByRole('button', { name: 'Print' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Space-optimized layout' }));
    await act(async () => { confirmVisit('visit'); });

    expect(print).not.toHaveBeenCalled();
    expect(document.getElementById('prescription-print-host')).toBeNull();
  });
});

describe('PDF download after the visit save', () => {
  it('does not render a PDF from a partial page set when pagination restarts while the visit saves', async () => {
    const { renderPrescriptionPages } = jest.requireMock('@/lib/pdf-export') as { renderPrescriptionPages: jest.Mock };
    renderPrescriptionPages.mockClear();
    let confirmVisit!: (id: string) => void;
    await openSettledPreview(() => new Promise<string>(resolve => { confirmVisit = resolve; }));
    holdPagination();

    fireEvent.click(screen.getByRole('button', { name: 'Download PDF' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Space-optimized layout' }));
    await act(async () => { jest.advanceTimersByTime(200); });
    expect(livePages()).toHaveLength(1);

    await act(async () => { confirmVisit('visit'); });
    await act(async () => { jest.advanceTimersByTime(100); });

    expect(renderPrescriptionPages).not.toHaveBeenCalled();
    expect(screen.getByTestId('toast-message')).toHaveTextContent(/could not generate pdf/i);
  });
});
