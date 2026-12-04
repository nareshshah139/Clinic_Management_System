import { StrictMode } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import MedicalVisitForm from '@/components/visits/MedicalVisitForm';
import { apiClient } from '@/lib/api';

jest.mock('@/lib/api', () => ({ apiClient: { get: jest.fn(), getPatient: jest.fn(), getPatientVisitHistory: jest.fn(), getAllPatientVisitHistory: jest.fn(), getVisits: jest.fn(), updateVisit: jest.fn(), createVisit: jest.fn(), completeVisit: jest.fn() } }));
jest.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: jest.fn() }) }));
jest.mock('@/components/visits/VisitPhotos', () => function Photos() { return null; });
jest.mock('@/components/tours/DoctorTour', () => ({ DoctorTour: () => null }));
jest.mock('@/components/visits/PrescriptionBuilder', () => function Editor({ onClinicalDataChange, readOnly }: any) {
  const React = jest.requireActual('react');
  const [note, setNote] = React.useState(() => localStorage.getItem('editor-draft-note') ?? undefined);
  React.useEffect(() => { onClinicalDataChange({ history: { pastHistory: note } }); }, [note, onClinicalDataChange]);
  return <input aria-label="Clinical note" disabled={!!readOnly} value={note ?? ''} onChange={(event: any) => { localStorage.setItem('editor-draft-note', event.target.value); setNote(event.target.value); }} />;
});

const flush = async () => { await act(async () => { jest.advanceTimersByTime(100); await Promise.resolve(); }); };
const wait = async (ms: number) => { await act(async () => { jest.advanceTimersByTime(ms); await Promise.resolve(); }); };
const type = async (value: string) => { fireEvent.change(screen.getByLabelText('Clinical note'), { target: { value } }); await flush(); };
const hide = () => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
  document.dispatchEvent(new Event('visibilitychange'));
};
const closeTab = () => { window.dispatchEvent(new Event('pagehide')); };
const openNew = async (props: Record<string, unknown> = {}, strict = false) => {
  const form = <MedicalVisitForm patientId="p" doctorId="d" userRole="ADMIN" {...props} />;
  const view = render(strict ? <StrictMode>{form}</StrictMode> : form);
  await flush(); await flush();
  return view;
};
const note = (value: string) => expect.objectContaining({ history: { pastHistory: value } });
const status = () => screen.getByRole('status');
const conflict = () => screen.queryByText(/changed elsewhere/);
const created = { id: 'new-visit', version: 1, status: 'IN_PROGRESS' };

beforeEach(() => {
  jest.useFakeTimers(); jest.clearAllMocks(); localStorage.clear();
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
  (apiClient.get as jest.Mock).mockResolvedValue({ id: 'new-visit', patientId: 'p', version: 1, status: 'IN_PROGRESS', consultationType: 'IN_PERSON', complaints: [], history: {}, plan: {}, exam: {} });
  (apiClient.getPatient as jest.Mock).mockResolvedValue({ id: 'p', name: 'Synthetic Patient' });
  (apiClient.getPatientVisitHistory as jest.Mock).mockResolvedValue({ visits: [] });
  (apiClient.getAllPatientVisitHistory as jest.Mock).mockResolvedValue([]);
  (apiClient.getVisits as jest.Mock).mockResolvedValue({ visits: [] });
  (apiClient.createVisit as jest.Mock).mockResolvedValue(created);
  (apiClient.updateVisit as jest.Mock).mockResolvedValue({ id: 'new-visit', version: 2, status: 'IN_PROGRESS' });
});
afterEach(() => { jest.useRealTimers(); });

describe('the first edit on a visit that was never saved', () => {
  it('creates the visit when autosave runs, then keeps saving on the new id', async () => {
    await openNew();
    await type('Eczema as a child');
    expect(apiClient.createVisit).not.toHaveBeenCalled();
    await wait(8000);
    expect(apiClient.createVisit).toHaveBeenCalledTimes(1);
    expect(apiClient.createVisit).toHaveBeenCalledWith(note('Eczema as a child'), expect.objectContaining({ idempotencyKey: expect.any(String) }));
    expect(apiClient.updateVisit).not.toHaveBeenCalled();
    expect(status()).toHaveTextContent(/^Saved/);
    await type('Eczema as a child, resolved');
    await wait(8000);
    expect(apiClient.createVisit).toHaveBeenCalledTimes(1);
    expect(apiClient.updateVisit).toHaveBeenCalledTimes(1);
    expect(apiClient.updateVisit).toHaveBeenCalledWith('new-visit', expect.objectContaining({ version: 1, history: { pastHistory: 'Eczema as a child, resolved' } }), expect.anything());
  });

  it('creates one visit however many edits come before the autosave delay', async () => {
    await openNew();
    for (const value of ['E', 'Ec', 'Ecz', 'Ecze', 'Eczem', 'Eczema']) { await type(value); await wait(1000); }
    expect(apiClient.createVisit).not.toHaveBeenCalled();
    await wait(8000);
    expect(apiClient.createVisit).toHaveBeenCalledTimes(1);
    expect(apiClient.createVisit).toHaveBeenCalledWith(note('Eczema'), expect.anything());
  });

  it('creates one visit when the form mounts twice, as the dev server does', async () => {
    await openNew({}, true);
    await type('Eczema as a child');
    await wait(8000);
    closeTab();
    expect(apiClient.createVisit).toHaveBeenCalledTimes(1);
    expect(status()).toHaveTextContent(/^Saved/);
  });

  it('sends a keepalive create when the tab closes inside the autosave delay', async () => {
    await openNew();
    await type('Eczema as a child');
    closeTab();
    expect(apiClient.createVisit).toHaveBeenCalledTimes(1);
    expect(apiClient.createVisit).toHaveBeenCalledWith(note('Eczema as a child'), expect.objectContaining({ keepalive: true, idempotencyKey: expect.any(String) }));
  });

  it('creates once when the tab close hides and then unloads the page', async () => {
    await openNew();
    await type('Eczema as a child');
    hide();
    closeTab();
    expect(apiClient.createVisit).toHaveBeenCalledTimes(1);
    await flush();
    expect(status()).toHaveTextContent(/^Saved/);
  });

  it('does not create again when the page is hidden during the create, and saves the later edit on the new id', async () => {
    let finish: (visit: unknown) => void = () => {};
    (apiClient.createVisit as jest.Mock).mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    await openNew();
    await type('Eczema');
    await wait(8000);
    await type('Eczema as a child');
    hide();
    closeTab();
    expect(apiClient.createVisit).toHaveBeenCalledTimes(1);
    await act(async () => { finish(created); });
    await flush();
    expect(apiClient.createVisit).toHaveBeenCalledTimes(1);
    expect(apiClient.updateVisit).toHaveBeenCalledTimes(1);
    expect(apiClient.updateVisit).toHaveBeenCalledWith('new-visit', expect.objectContaining({ version: 1, history: { pastHistory: 'Eczema as a child' } }), expect.anything());
    expect(status()).toHaveTextContent(/^Saved/);
  });

  it('lets Save Draft wait for the create, then saves what was typed meanwhile to the new visit', async () => {
    let finish: (visit: unknown) => void = () => {};
    (apiClient.createVisit as jest.Mock).mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    await openNew();
    await type('Eczema');
    await wait(8000);
    await type('Eczema as a child');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save Draft' })); });
    expect(apiClient.createVisit).toHaveBeenCalledTimes(1);
    await act(async () => { finish(created); });
    await flush(); await flush();
    expect(apiClient.createVisit).toHaveBeenCalledTimes(1);
    expect(apiClient.updateVisit).toHaveBeenCalledTimes(1);
    expect(apiClient.updateVisit).toHaveBeenCalledWith('new-visit', expect.objectContaining({ version: 1, history: { pastHistory: 'Eczema as a child' } }), expect.anything());
    expect(status()).toHaveTextContent(/^Saved/);
  });

  it('lets Save Draft create the visit when autosave has not run', async () => {
    await openNew();
    await type('Eczema as a child');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save Draft' })); });
    await wait(60000);
    expect(apiClient.createVisit).toHaveBeenCalledTimes(1);
    expect(apiClient.updateVisit).not.toHaveBeenCalled();
    expect(status()).toHaveTextContent(/^Saved/);
  });

  it('tries the create again after a failure, with the same request', async () => {
    (apiClient.createVisit as jest.Mock).mockRejectedValueOnce(Object.assign(new Error('Synthetic outage'), { status: 503 }));
    await openNew();
    await type('Eczema as a child');
    await wait(8000);
    expect(apiClient.createVisit).toHaveBeenCalledTimes(1);
    expect(status()).toHaveTextContent('Save failed');
    await wait(15000);
    expect(apiClient.createVisit).toHaveBeenCalledTimes(2);
    const [[, first], [, second]] = (apiClient.createVisit as jest.Mock).mock.calls;
    expect(second.idempotencyKey).toBe(first.idempotencyKey);
    expect(status()).toHaveTextContent(/^Saved/);
  });

  it('adopts the visit the appointment already has when the create is refused, and keeps the typed text', async () => {
    let refused = false;
    (apiClient.createVisit as jest.Mock).mockImplementation(async () => { refused = true; throw Object.assign(new Error('Visit already exists for this appointment'), { status: 409 }); });
    (apiClient.getVisits as jest.Mock).mockImplementation(async () => ({ visits: refused ? [{ id: 'new-visit', patientId: 'p', appointmentId: 'a' }] : [] }));
    await openNew({ appointmentId: 'a' });
    await type('Eczema as a child');
    await wait(8000);
    expect(apiClient.createVisit).toHaveBeenCalledTimes(1);
    expect(apiClient.get).toHaveBeenCalledWith('/visits/new-visit');
    expect(conflict()).toBeInTheDocument();
    await wait(60000);
    expect(apiClient.createVisit).toHaveBeenCalledTimes(1);
    expect(apiClient.updateVisit).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Clinical note')).toHaveValue('Eczema as a child');
  });
});

describe('a new visit nobody edited', () => {
  it.each([false, true])('is never created, strict mode %s', async (strict) => {
    await openNew({}, strict);
    await wait(60000);
    hide();
    closeTab();
    expect(apiClient.createVisit).not.toHaveBeenCalled();
    expect(apiClient.updateVisit).not.toHaveBeenCalled();
  });

  it('is never created when an appointment prefills the form', async () => {
    await openNew({ appointmentId: 'a', appointmentData: { patient: { id: 'p', name: 'Synthetic Patient' } } });
    await wait(60000);
    closeTab();
    expect(apiClient.createVisit).not.toHaveBeenCalled();
  });
});

describe('reopening in the same browser after the tab closed before the create returned', () => {
  it('restores the typed text as unsaved, and the next edit creates the visit', async () => {
    (apiClient.createVisit as jest.Mock).mockReturnValueOnce(new Promise(() => {}));
    const view = await openNew();
    await type('Eczema as a child');
    closeTab();
    expect(apiClient.createVisit).toHaveBeenCalledTimes(1);
    view.unmount();
    (apiClient.createVisit as jest.Mock).mockClear();
    await openNew();
    expect(screen.getByLabelText('Clinical note')).toHaveValue('Eczema as a child');
    expect(status()).toHaveTextContent('Unsaved changes');
    expect(conflict()).not.toBeInTheDocument();
    await type('Eczema as a child, resolved');
    await wait(8000);
    expect(apiClient.createVisit).toHaveBeenCalledTimes(1);
    expect(apiClient.createVisit).toHaveBeenCalledWith(note('Eczema as a child, resolved'), expect.anything());
  });
});
