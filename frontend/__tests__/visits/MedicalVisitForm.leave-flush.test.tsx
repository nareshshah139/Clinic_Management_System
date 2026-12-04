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
const type = async (value: string) => { fireEvent.change(screen.getByLabelText('Clinical note'), { target: { value } }); await flush(); };
const hide = () => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
  document.dispatchEvent(new Event('visibilitychange'));
};
const closeTab = () => { window.dispatchEvent(new Event('pagehide')); };
const open = async () => {
  render(<MedicalVisitForm patientId="p" doctorId="d" initialVisitId="v" userRole="ADMIN" />);
  await flush(); await flush();
};

beforeEach(() => {
  jest.useFakeTimers(); jest.clearAllMocks(); localStorage.clear();
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
  (apiClient.get as jest.Mock).mockResolvedValue({ id: 'v', patientId: 'p', version: 3, status: 'IN_PROGRESS', consultationType: 'IN_PERSON', complaints: [], history: {}, plan: {}, exam: {} });
  (apiClient.getPatient as jest.Mock).mockResolvedValue({ id: 'p', name: 'Synthetic Patient' });
  (apiClient.getPatientVisitHistory as jest.Mock).mockResolvedValue({ visits: [] });
  (apiClient.getAllPatientVisitHistory as jest.Mock).mockResolvedValue([]);
  (apiClient.getVisits as jest.Mock).mockResolvedValue({ visits: [] });
  (apiClient.updateVisit as jest.Mock).mockResolvedValue({ id: 'v', version: 4, status: 'IN_PROGRESS' });
  (apiClient.createVisit as jest.Mock).mockResolvedValue({ id: 'new-visit', version: 1, status: 'IN_PROGRESS' });
});
afterEach(() => { jest.useRealTimers(); });

const pending = (note: string) => [
  'v',
  expect.objectContaining({ version: 3, history: { pastHistory: note } }),
  expect.objectContaining({ keepalive: true, idempotencyKey: expect.any(String) }),
];

it('sends an edit made seconds before the tab closes, without waiting for autosave', async () => {
  await open();
  await type('Eczema as a child');
  expect(apiClient.updateVisit).not.toHaveBeenCalled();
  closeTab();
  expect(apiClient.updateVisit).toHaveBeenCalledTimes(1);
  expect(apiClient.updateVisit).toHaveBeenCalledWith(...pending('Eczema as a child'));
});

it('sends the pending edit when the page is hidden, then keeps autosaving on the new version', async () => {
  await open();
  await type('Eczema as a child');
  hide();
  expect(apiClient.updateVisit).toHaveBeenCalledTimes(1);
  expect(apiClient.updateVisit).toHaveBeenCalledWith(...pending('Eczema as a child'));
  await flush();
  expect(screen.getByRole('status')).toHaveTextContent(/^Saved/);
  await type('Eczema as a child, resolved');
  await act(async () => { jest.advanceTimersByTime(8000); });
  expect(apiClient.updateVisit).toHaveBeenCalledTimes(2);
  expect(apiClient.updateVisit).toHaveBeenLastCalledWith('v', expect.objectContaining({ version: 4 }), expect.anything());
});

it('sends once when the tab close hides and then unloads the page', async () => {
  await open();
  await type('Eczema as a child');
  hide();
  closeTab();
  expect(apiClient.updateVisit).toHaveBeenCalledTimes(1);
});

it('does not send a second save while autosave is already in flight', async () => {
  let finish: (visit: unknown) => void = () => {};
  (apiClient.updateVisit as jest.Mock).mockReturnValue(new Promise((resolve) => { finish = resolve; }));
  await open();
  await type('Eczema as a child');
  await act(async () => { jest.advanceTimersByTime(8000); });
  expect(apiClient.updateVisit).toHaveBeenCalledTimes(1);
  closeTab();
  expect(apiClient.updateVisit).toHaveBeenCalledTimes(1);
  await act(async () => { finish({ id: 'v', version: 4, status: 'IN_PROGRESS' }); });
});

it('sends nothing when the page is hidden before any edit', async () => {
  await open();
  hide();
  closeTab();
  expect(apiClient.updateVisit).not.toHaveBeenCalled();
});

it('sends nothing when autosave already saved the last edit', async () => {
  await open();
  await type('Eczema as a child');
  await act(async () => { jest.advanceTimersByTime(8000); });
  expect(apiClient.updateVisit).toHaveBeenCalledTimes(1);
  hide();
  closeTab();
  expect(apiClient.updateVisit).toHaveBeenCalledTimes(1);
});

it('leaves a new visit with no id to the explicit save', async () => {
  render(<MedicalVisitForm patientId="p" doctorId="d" userRole="ADMIN" />);
  await flush(); await flush();
  await type('Eczema as a child');
  hide();
  closeTab();
  expect(apiClient.updateVisit).not.toHaveBeenCalled();
  expect(apiClient.createVisit).not.toHaveBeenCalled();
});

it('leaves an edit too large for a closing request to the normal autosave', async () => {
  await open();
  await type('x'.repeat(70000));
  closeTab();
  expect(apiClient.updateVisit).not.toHaveBeenCalled();
  await act(async () => { jest.advanceTimersByTime(8000); });
  expect(apiClient.updateVisit).toHaveBeenCalledTimes(1);
  expect(apiClient.updateVisit).toHaveBeenCalledWith('v', expect.anything(), expect.not.objectContaining({ keepalive: true }));
});

describe('reopening in the same browser after the page died mid-save', () => {
  const server = (version: number, history: Record<string, unknown> = {}) =>
    (apiClient.get as jest.Mock).mockResolvedValue({ id: 'v', patientId: 'p', version, status: 'IN_PROGRESS', consultationType: 'IN_PERSON', complaints: [], history, plan: {}, exam: {} });
  const closeWithoutAnswer = async (note: string) => {
    (apiClient.updateVisit as jest.Mock).mockReturnValueOnce(new Promise(() => {}));
    const view = render(<MedicalVisitForm patientId="p" doctorId="d" initialVisitId="v" userRole="ADMIN" />);
    await flush(); await flush();
    await type(note);
    closeTab();
    const [, body, options] = (apiClient.updateVisit as jest.Mock).mock.calls[0];
    view.unmount();
    (apiClient.updateVisit as jest.Mock).mockClear();
    return { body, key: options.idempotencyKey as string };
  };
  const reopen = async () => {
    render(<MedicalVisitForm patientId="p" doctorId="d" initialVisitId="v" userRole="ADMIN" />);
    await flush(); await flush();
  };
  const conflict = () => screen.queryByText(/changed elsewhere/);

  it('accepts the server version its own close save produced and shows the edit as saved', async () => {
    const { body, key } = await closeWithoutAnswer('Eczema as a child');
    server(4, { pastHistory: 'Eczema as a child' });
    (apiClient.updateVisit as jest.Mock).mockResolvedValue({ id: 'v', version: 4, status: 'IN_PROGRESS' });
    await reopen();
    expect(conflict()).not.toBeInTheDocument();
    expect(apiClient.updateVisit).toHaveBeenCalledTimes(1);
    expect(apiClient.updateVisit).toHaveBeenCalledWith('v', body, { idempotencyKey: key });
    expect(screen.getByRole('status')).toHaveTextContent(/^Saved/);
    expect(screen.getByLabelText('Clinical note')).toHaveValue('Eczema as a child');
    await type('Eczema as a child, resolved');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save Draft' })); });
    expect(apiClient.updateVisit).toHaveBeenLastCalledWith('v', expect.objectContaining({ version: 4, history: { pastHistory: 'Eczema as a child, resolved' } }), expect.anything());
    expect(conflict()).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(/^Saved/);
  });

  it('accepts its own close save when the form mounts twice, as the dev server does', async () => {
    const { body, key } = await closeWithoutAnswer('Eczema as a child');
    server(4, { pastHistory: 'Eczema as a child' });
    (apiClient.updateVisit as jest.Mock).mockResolvedValue({ id: 'v', version: 4, status: 'IN_PROGRESS' });
    render(<StrictMode><MedicalVisitForm patientId="p" doctorId="d" initialVisitId="v" userRole="ADMIN" /></StrictMode>);
    await flush(); await flush();
    expect(conflict()).not.toBeInTheDocument();
    expect(apiClient.updateVisit).toHaveBeenCalledWith('v', body, { idempotencyKey: key });
    expect(screen.getByLabelText('Clinical note')).toHaveValue('Eczema as a child');
    await type('Eczema as a child, resolved');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save Draft' })); });
    expect(apiClient.updateVisit).toHaveBeenLastCalledWith('v', expect.objectContaining({ version: 4 }), expect.anything());
    expect(conflict()).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(/^Saved/);
  });

  it('keeps an edit typed while the close save was in flight as unsaved on the new version', async () => {
    (apiClient.updateVisit as jest.Mock).mockReturnValueOnce(new Promise(() => {}));
    const view = render(<MedicalVisitForm patientId="p" doctorId="d" initialVisitId="v" userRole="ADMIN" />);
    await flush(); await flush();
    await type('Eczema');
    closeTab();
    await type('Eczema as a child');
    view.unmount();
    (apiClient.updateVisit as jest.Mock).mockClear();
    server(4, { pastHistory: 'Eczema' });
    (apiClient.updateVisit as jest.Mock).mockResolvedValue({ id: 'v', version: 4, status: 'IN_PROGRESS' });
    await reopen();
    expect(conflict()).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Unsaved changes');
    expect(screen.getByLabelText('Clinical note')).toHaveValue('Eczema as a child');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save Draft' })); });
    expect(apiClient.updateVisit).toHaveBeenLastCalledWith('v', expect.objectContaining({ version: 4, history: { pastHistory: 'Eczema as a child' } }), expect.anything());
    expect(conflict()).not.toBeInTheDocument();
  });

  it('restores the edit as unsaved when the close save never reached the server', async () => {
    await closeWithoutAnswer('Eczema as a child');
    server(3);
    await reopen();
    expect(conflict()).not.toBeInTheDocument();
    expect(apiClient.updateVisit).not.toHaveBeenCalled();
    expect(screen.getByRole('status')).toHaveTextContent('Unsaved changes');
    expect(screen.getByLabelText('Clinical note')).toHaveValue('Eczema as a child');
  });

  it('still reports a conflict when someone else saved and the close save never landed', async () => {
    await closeWithoutAnswer('Eczema as a child');
    server(4, { pastHistory: 'Written elsewhere' });
    (apiClient.updateVisit as jest.Mock).mockRejectedValue(Object.assign(new Error('Visit changed; reload before saving'), { status: 409 }));
    await reopen();
    expect(conflict()).toBeInTheDocument();
    expect(screen.getByLabelText('Clinical note')).toHaveValue('Eczema as a child');
  });

  it('still reports a conflict when someone saved after the close save landed', async () => {
    await closeWithoutAnswer('Eczema as a child');
    server(5, { pastHistory: 'Written elsewhere' });
    (apiClient.updateVisit as jest.Mock).mockResolvedValue({ id: 'v', version: 4, status: 'IN_PROGRESS' });
    await reopen();
    expect(conflict()).toBeInTheDocument();
  });

  it('restores the draft as unsaved when the receipt cannot be fetched', async () => {
    await closeWithoutAnswer('Eczema as a child');
    server(4);
    (apiClient.updateVisit as jest.Mock).mockRejectedValue(Object.assign(new Error('Unable to reach the server'), {}));
    await reopen();
    expect(conflict()).not.toBeInTheDocument();
    expect(screen.getByLabelText('Clinical note')).toBeEnabled();
    expect(screen.getByRole('status')).toHaveTextContent('Unsaved changes');
    expect(screen.getByLabelText('Clinical note')).toHaveValue('Eczema as a child');
  });

  describe('while the receipt is still being fetched', () => {
    let answer: (value: unknown) => void;
    const deferReceipt = () => (apiClient.updateVisit as jest.Mock).mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    const typedAfterClose = async () => {
      (apiClient.updateVisit as jest.Mock).mockReturnValueOnce(new Promise(() => {}));
      const view = render(<MedicalVisitForm patientId="p" doctorId="d" initialVisitId="v" userRole="ADMIN" />);
      await flush(); await flush();
      await type('Eczema');
      closeTab();
      await type('Eczema as a child');
      view.unmount();
      (apiClient.updateVisit as jest.Mock).mockClear();
      server(4, { pastHistory: 'Eczema' });
    };

    it('holds editing and shows nothing as saved until the receipt answers', async () => {
      await closeWithoutAnswer('Eczema');
      server(4, { pastHistory: 'Eczema' });
      deferReceipt();
      await reopen();
      expect(screen.queryByLabelText('Clinical note')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Save Draft' })).not.toBeInTheDocument();
      expect(screen.getByRole('status')).toHaveTextContent('Restoring your last changes…');
      expect(screen.getByRole('status')).not.toHaveTextContent(/Saved/);
      await act(async () => { answer({ id: 'v', version: 4, status: 'IN_PROGRESS' }); });
      await flush();
      expect(screen.getByLabelText('Clinical note')).toBeEnabled();
      expect(screen.getByLabelText('Clinical note')).toHaveValue('Eczema');
      expect(screen.getByRole('status')).toHaveTextContent(/^Saved/);
      expect(conflict()).not.toBeInTheDocument();
    });

    it('lifts the hold once the receipt answers, when the form mounts twice', async () => {
      await closeWithoutAnswer('Eczema');
      server(4, { pastHistory: 'Eczema' });
      deferReceipt();
      render(<StrictMode><MedicalVisitForm patientId="p" doctorId="d" initialVisitId="v" userRole="ADMIN" /></StrictMode>);
      await flush(); await flush();
      expect(screen.getByRole('status')).toHaveTextContent('Restoring your last changes…');
      await act(async () => { answer({ id: 'v', version: 4, status: 'IN_PROGRESS' }); });
      await flush();
      expect(screen.queryByText('Restoring your last changes…')).not.toBeInTheDocument();
      expect(screen.getByLabelText('Clinical note')).toHaveValue('Eczema');
      expect(screen.getByRole('status')).not.toHaveTextContent('Save failed');
      expect(conflict()).not.toBeInTheDocument();
    });

    it('sends no save until the receipt answers, then saves on the acknowledged version', async () => {
      await typedAfterClose();
      deferReceipt();
      await reopen();
      await act(async () => { fireEvent.keyDown(document, { key: 's', ctrlKey: true }); });
      closeTab();
      await act(async () => { jest.advanceTimersByTime(7000); });
      expect(apiClient.updateVisit).toHaveBeenCalledTimes(1);
      await act(async () => { answer({ id: 'v', version: 4, status: 'IN_PROGRESS' }); });
      await flush(); await flush();
      expect(apiClient.updateVisit).toHaveBeenCalledTimes(2);
      expect(apiClient.updateVisit).toHaveBeenLastCalledWith('v', expect.objectContaining({ version: 4, history: { pastHistory: 'Eczema as a child' } }), expect.anything());
      expect(conflict()).not.toBeInTheDocument();
      expect(screen.getByRole('status')).toHaveTextContent(/^Saved/);
    });

    it('keeps the edit as unsaved and autosaves it on the acknowledged version', async () => {
      await typedAfterClose();
      deferReceipt();
      await reopen();
      expect(screen.getByRole('status')).not.toHaveTextContent(/Saved/);
      await act(async () => { answer({ id: 'v', version: 4, status: 'IN_PROGRESS' }); });
      await flush();
      expect(screen.getByRole('status')).toHaveTextContent('Unsaved changes');
      await act(async () => { jest.advanceTimersByTime(8000); });
      expect(apiClient.updateVisit).toHaveBeenLastCalledWith('v', expect.objectContaining({ version: 4, history: { pastHistory: 'Eczema as a child' } }), expect.anything());
      expect(conflict()).not.toBeInTheDocument();
    });

    it('gives the form back as unsaved when the receipt does not answer in time, and ignores a late answer', async () => {
      await closeWithoutAnswer('Eczema as a child');
      server(4, { pastHistory: 'Eczema as a child' });
      deferReceipt();
      await reopen();
      expect(screen.queryByLabelText('Clinical note')).not.toBeInTheDocument();
      await act(async () => { jest.advanceTimersByTime(8000); });
      expect(screen.getByLabelText('Clinical note')).toBeEnabled();
      expect(screen.getByLabelText('Clinical note')).toHaveValue('Eczema as a child');
      expect(screen.getByRole('status')).toHaveTextContent('Unsaved changes');
      expect(conflict()).not.toBeInTheDocument();
      await type('Eczema as a child, resolved');
      await act(async () => { answer({ id: 'v', version: 4, status: 'IN_PROGRESS' }); });
      await flush();
      expect(screen.getByRole('status')).toHaveTextContent('Unsaved changes');
      expect(screen.getByLabelText('Clinical note')).toHaveValue('Eczema as a child, resolved');
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save Draft' })); });
      expect(apiClient.updateVisit).toHaveBeenLastCalledWith('v', expect.objectContaining({ history: { pastHistory: 'Eczema as a child, resolved' } }), expect.anything());
    });

    it('keeps the receipt in the draft after giving up, so a later reopen can still use it', async () => {
      const { body, key } = await closeWithoutAnswer('Eczema as a child');
      server(4, { pastHistory: 'Eczema as a child' });
      (apiClient.updateVisit as jest.Mock).mockRejectedValueOnce(Object.assign(new Error('Unable to reach the server'), {}));
      const view = render(<MedicalVisitForm patientId="p" doctorId="d" initialVisitId="v" userRole="ADMIN" />);
      await flush(); await flush();
      await type('Eczema as a child, and more');
      view.unmount();
      (apiClient.updateVisit as jest.Mock).mockClear();
      (apiClient.updateVisit as jest.Mock).mockResolvedValue({ id: 'v', version: 4, status: 'IN_PROGRESS' });
      await reopen();
      expect(apiClient.updateVisit).toHaveBeenCalledWith('v', body, { idempotencyKey: key });
      expect(conflict()).not.toBeInTheDocument();
      expect(screen.getByRole('status')).toHaveTextContent('Unsaved changes');
      expect(screen.getByLabelText('Clinical note')).toHaveValue('Eczema as a child, and more');
    });
  });
});
