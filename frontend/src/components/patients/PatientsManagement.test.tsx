import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import PatientsManagement from './PatientsManagement';
import { apiClient } from '@/lib/api';
import { DashboardUserProvider } from '@/components/layout/dashboard-user-context';

const push = jest.fn();
const mockSearchParams = { current: new URLSearchParams() };
jest.mock('next/navigation', () => ({
  useRouter: () => ({ push }),
  useSearchParams: () => mockSearchParams.current,
}));
const mockToast = jest.fn();
jest.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: mockToast }) }));
jest.mock('@/lib/api', () => ({ apiClient: { getPatients: jest.fn(), getUsers: jest.fn().mockResolvedValue({ users: [] }), getRooms: jest.fn().mockResolvedValue([]), createPatient: jest.fn(), getPatient: jest.fn().mockResolvedValue(null), updatePatient: jest.fn().mockResolvedValue({}), unlinkPortalUser: jest.fn() } }));

const PATIENTS = [
  { id: 'p-ananya', patientCode: 'ES93U', name: 'Ananya Reddy', gender: 'FEMALE', age: 28, phone: '9848010000', abhaId: '12345678901234', referralSource: 'Instagram', consultationType: 'OFFLINE', lastVisitAt: '2026-11-10T06:00:00.000Z', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
  { id: 'p-karthik', patientCode: null, name: 'Karthik N', gender: 'MALE', age: 30, phone: '9848010959', lastVisitAt: null, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
];

const renderAs = (role: string, permissions: string[] | null = null) => {
  const user = { id: 'staff-1', role, permissions } as never;
  return render(
    <DashboardUserProvider value={{ user, loading: false, refresh: async () => undefined, logout: async () => undefined }}>
      <PatientsManagement />
    </DashboardUserProvider>,
  );
};

const rowOf = (name: string) => screen.getByRole('link', { name }).closest('tr') as HTMLElement;

describe('PatientsManagement table', () => {
  beforeEach(() => {
    push.mockReset();
    mockSearchParams.current = new URLSearchParams();
    (apiClient.getPatients as jest.Mock).mockClear();
    (apiClient.getPatients as jest.Mock).mockResolvedValue({ data: PATIENTS, meta: { page: 1, limit: 20, total: 2, totalPages: 1 } });
  });

  it('shows the desk columns and keeps ABHA, referral and consultation off the table', async () => {
    render(<PatientsManagement />);
    await screen.findByRole('link', { name: 'Ananya Reddy' });

    expect(screen.getAllByRole('columnheader').map((th) => th.textContent?.trim())).toEqual(['Patient ▲', 'Phone', 'Age · Sex', 'Last visit', 'Actions']);
    expect(within(rowOf('Ananya Reddy')).getAllByRole('cell').map((td) => td.textContent?.trim())).toEqual(['Ananya ReddyES93U', '9848010000', '28 · Female', '10 Nov 2026', 'Start Visit']);
    expect(within(rowOf('Karthik N')).getAllByRole('cell').map((td) => td.textContent?.trim())).toEqual(['Karthik NNo patient code', '9848010959', '30 · Male', 'No visits yet', 'Start Visit']);
    expect(screen.queryByText('12345678901234')).not.toBeInTheDocument();
    expect(screen.queryByText('Instagram')).not.toBeInTheDocument();
    expect(screen.queryByText(/^ID:/)).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Patients' })).not.toBeInTheDocument();
  });

  it('renders Start Visit and a named actions menu in every row', async () => {
    render(<PatientsManagement />);
    await screen.findByRole('link', { name: 'Ananya Reddy' });

    for (const patient of PATIENTS) {
      const row = rowOf(patient.name);
      expect(within(row).getByRole('button', { name: 'Start Visit' })).toBeInTheDocument();
      expect(within(row).getByRole('button', { name: `More actions for ${patient.name}` })).toBeInTheDocument();
    }

    await userEvent.click(screen.getByRole('button', { name: 'More actions for Ananya Reddy' }));
    expect((await screen.findAllByRole('menuitem')).map((item) => item.textContent?.trim())).toEqual(['View', 'Edit', 'Book appointment', 'Copy code', 'WhatsApp reminder', 'Link portal', 'Archive']);
    expect(push).not.toHaveBeenCalled();
  });

  it('opens the patient from the name link or anywhere on the row, and Start Visit opens a visit', async () => {
    render(<PatientsManagement />);
    const link = await screen.findByRole('link', { name: 'Ananya Reddy' });
    expect(link).toHaveAttribute('href', '/dashboard/patients/p-ananya');

    fireEvent.click(within(rowOf('Ananya Reddy')).getByText('9848010000'));
    expect(push).toHaveBeenLastCalledWith('/dashboard/patients/p-ananya');

    push.mockReset();
    fireEvent.click(within(rowOf('Karthik N')).getByRole('button', { name: 'Start Visit' }));
    expect(push.mock.calls).toEqual([['/dashboard/visits?patientId=p-karthik&autoStart=true']]);
  });

  it('starts New Patient with no gender, marks required fields, and will not create until gender is chosen', async () => {
    render(<PatientsManagement />);
    await screen.findByRole('link', { name: 'Ananya Reddy' });

    await userEvent.click(screen.getByRole('button', { name: 'New Patient' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('combobox', { name: 'Gender' })).toHaveTextContent('Select gender');
    expect(['First Name', 'Phone'].map((label) => within(dialog).getByRole('textbox', { name: label }).hasAttribute('required'))).toEqual([true, true]);
    expect(within(dialog).getByText(/are required\./)).toHaveTextContent('Fields marked * are required.');

    await userEvent.type(within(dialog).getByRole('textbox', { name: 'First Name' }), 'Meera');
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Phone' }), '9848012345');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create' }));
    const gender = within(dialog).getByRole('combobox', { name: 'Gender' });
    expect(gender).toHaveAttribute('aria-invalid', 'true');
    expect(gender).toHaveAccessibleDescription("Choose the patient's gender.");
    expect(gender).toHaveFocus();
    expect(within(dialog).getByRole('textbox', { name: 'Phone' })).not.toHaveAttribute('aria-invalid');
    expect(apiClient.createPatient).not.toHaveBeenCalled();
  });

  it('shows a save error from the server beside Create and moves focus to it', async () => {
    (apiClient.createPatient as jest.Mock).mockRejectedValueOnce(new Error('Phone number already registered'));
    render(<PatientsManagement />);
    await screen.findByRole('link', { name: 'Ananya Reddy' });

    await userEvent.click(screen.getByRole('button', { name: 'New Patient' }));
    const dialog = screen.getByRole('dialog');
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'First Name' }), 'Meera');
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Phone' }), '9848010000');
    Element.prototype.hasPointerCapture = () => false;
    Element.prototype.scrollIntoView = () => undefined;
    fireEvent.keyDown(within(dialog).getByRole('combobox', { name: 'Gender' }), { key: 'ArrowDown' });
    fireEvent.click(await screen.findByRole('option', { name: 'Female' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create' }));

    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent('Phone number already registered');
    expect(alert).toHaveFocus();
    expect(alert.parentElement).toBe(within(dialog).getByRole('button', { name: 'Create' }).parentElement);
  });

  it('exports the columns the table shows plus the patient code', async () => {
    let exported: Blob | undefined;
    const createObjectURL = jest.fn((blob: Blob) => { exported = blob; return 'blob:patients'; });
    Object.assign(URL, { createObjectURL, revokeObjectURL: jest.fn() });
    const click = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    renderAs('ADMIN');
    await screen.findByRole('link', { name: 'Ananya Reddy' });

    await userEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
    await waitFor(() => expect(exported).toBeDefined());
    const text = await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.readAsText(exported as Blob);
    });
    expect(text.split('\n')).toEqual([
      'Patient code,Name,Phone,Age,Sex,Last visit,Portal linked',
      'ES93U,Ananya Reddy,9848010000,28,Female,10 Nov 2026,No',
      ',Karthik N,9848010959,30,Male,,No',
    ]);
    click.mockRestore();
  });

  it('neutralises a spreadsheet formula typed into a patient name or phone', async () => {
    let exported: Blob | undefined;
    Object.assign(URL, { createObjectURL: jest.fn((blob: Blob) => { exported = blob; return 'blob:patients'; }), revokeObjectURL: jest.fn() });
    const click = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const hostile = [{ ...PATIENTS[1], name: '=HYPERLINK("http://evil.test","x")', phone: '+9848010959' }];
    (apiClient.getPatients as jest.Mock).mockResolvedValue({ data: hostile, meta: { page: 1, limit: 20, total: 1, totalPages: 1 } });
    renderAs('OWNER');
    await userEvent.click(await screen.findByRole('button', { name: 'Export CSV' }));
    await waitFor(() => expect(exported).toBeDefined());
    const text = await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.readAsText(exported as Blob);
    });
    expect(text.split('\n')[1]).toBe(`,"'=HYPERLINK(""http://evil.test"",""x"")","'+9848010959",30,Male,,No`);
    click.mockRestore();
  });

  describe('patient export permission', () => {
    it.each(['OWNER', 'ADMIN', 'MANAGER', 'DOCTOR'])('offers Export CSV to %s', async (role) => {
      renderAs(role);
      await screen.findByRole('link', { name: 'Ananya Reddy' });
      expect(screen.getByRole('button', { name: 'Export CSV' })).toBeInTheDocument();
    });

    it.each(['RECEPTION', 'NURSE', 'PHARMACIST', 'ACCOUNTANT'])('hides Export CSV from %s while the list still loads', async (role) => {
      renderAs(role);
      await screen.findByRole('link', { name: 'Ananya Reddy' });
      expect(screen.queryByRole('button', { name: 'Export CSV' })).not.toBeInTheDocument();
      expect(apiClient.getPatients as jest.Mock).not.toHaveBeenCalledWith(expect.objectContaining({ export: 'true' }));
    });

    it('offers Export CSV to a receptionist who was granted patients:export', async () => {
      renderAs('RECEPTION', ['patients:export']);
      await screen.findByRole('link', { name: 'Ananya Reddy' });
      expect(screen.getByRole('button', { name: 'Export CSV' })).toBeInTheDocument();
    });

    it('explains a refused export instead of showing a raw error', async () => {
      const refused = Object.assign(new Error('Forbidden resource'), { status: 403 });
      (apiClient.getPatients as jest.Mock).mockImplementation(async (params: Record<string, unknown>) => {
        if (params?.export === 'true') throw refused;
        return { data: PATIENTS, meta: { page: 1, limit: 20, total: 2, totalPages: 1 } };
      });
      mockToast.mockClear();
      const logged = jest.spyOn(console, 'error').mockImplementation(() => {});
      renderAs('MANAGER');
      await userEvent.click(await screen.findByRole('button', { name: 'Export CSV' }));

      await waitFor(() => expect(mockToast).toHaveBeenCalled());
      logged.mockRestore();
      expect(mockToast).toHaveBeenLastCalledWith(expect.objectContaining({
        title: 'Export failed',
        description: 'Your account is not allowed to export patients. Ask an admin to grant Patient export.',
      }));
      expect(screen.getByRole('button', { name: 'Export CSV' })).toBeEnabled();
    });
  });

  describe('portal unlink and paging', () => {
    const LINKED = { ...PATIENTS[0], portalUserId: 'u-1' };

    beforeEach(() => {
      mockToast.mockClear();
      (apiClient.unlinkPortalUser as jest.Mock).mockClear();
      Element.prototype.hasPointerCapture = () => false;
      Element.prototype.scrollIntoView = () => undefined;
    });

    it('asks in a dialog before unlinking and only unlinks on confirm', async () => {
      (apiClient.getPatients as jest.Mock).mockResolvedValue({ data: [LINKED], meta: { page: 1, limit: 20, total: 1, totalPages: 1 } });
      (apiClient.unlinkPortalUser as jest.Mock).mockResolvedValue({});
      render(<PatientsManagement />);
      await screen.findByRole('link', { name: 'Ananya Reddy' });

      await userEvent.click(screen.getByRole('button', { name: 'More actions for Ananya Reddy' }));
      await userEvent.click(await screen.findByRole('menuitem', { name: /Unlink portal/ }));
      const dialog = await screen.findByRole('alertdialog');
      expect(dialog).toHaveTextContent('Remove portal access for Ananya Reddy?');
      expect(apiClient.unlinkPortalUser).not.toHaveBeenCalled();

      await userEvent.click(within(dialog).getByRole('button', { name: 'Unlink' }));
      await waitFor(() => expect(apiClient.unlinkPortalUser).toHaveBeenCalledWith('p-ananya'));
      expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Portal user unlinked' }));
    });

    it('does not unlink when the dialog is cancelled', async () => {
      (apiClient.getPatients as jest.Mock).mockResolvedValue({ data: [LINKED], meta: { page: 1, limit: 20, total: 1, totalPages: 1 } });
      render(<PatientsManagement />);
      await screen.findByRole('link', { name: 'Ananya Reddy' });

      await userEvent.click(screen.getByRole('button', { name: 'More actions for Ananya Reddy' }));
      await userEvent.click(await screen.findByRole('menuitem', { name: /Unlink portal/ }));
      const dialog = await screen.findByRole('alertdialog');
      await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
      expect(apiClient.unlinkPortalUser).not.toHaveBeenCalled();
    });

    it.each([
      ['Filter by consultation type', 'Online'],
      ['Patients per page', '50 / page'],
    ])('returns to page 1 when %s changes', async (label, option) => {
      (apiClient.getPatients as jest.Mock).mockResolvedValue({ data: PATIENTS, meta: { page: 1, limit: 20, total: 90, totalPages: 5 } });
      render(<PatientsManagement />);
      await screen.findByRole('link', { name: 'Ananya Reddy' });

      await userEvent.click(screen.getByRole('button', { name: '3' }));
      await waitFor(() => expect((apiClient.getPatients as jest.Mock).mock.calls.at(-1)[0].page).toBe(3));

      fireEvent.keyDown(screen.getByRole('combobox', { name: label }), { key: 'ArrowDown' });
      fireEvent.click(await screen.findByRole('option', { name: option }));
      await waitFor(() => expect((apiClient.getPatients as jest.Mock).mock.calls.at(-1)[0].page).toBe(1));
    });
  });

  it('asks the server to sort when a header is clicked and returns to page 1', async () => {
    const calls = () => (apiClient.getPatients as jest.Mock).mock.calls.map(([params]) => params);
    (apiClient.getPatients as jest.Mock).mockResolvedValue({ data: PATIENTS, meta: { page: 1, limit: 20, total: 60, totalPages: 3 } });
    render(<PatientsManagement />);
    await screen.findByRole('link', { name: 'Ananya Reddy' });
    expect(calls()[0]).toMatchObject({ page: 1, sortBy: 'name', sortOrder: 'asc' });

    await userEvent.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() => expect(calls().at(-1)).toMatchObject({ page: 2, sortBy: 'name', sortOrder: 'asc' }));

    await userEvent.click(screen.getByRole('button', { name: /^Patient/ }));
    await waitFor(() => expect(calls().at(-1)).toMatchObject({ page: 1, sortBy: 'name', sortOrder: 'desc' }));

    await userEvent.click(screen.getByRole('button', { name: /^Last visit/ }));
    await waitFor(() => expect(calls().at(-1)).toMatchObject({ page: 1, sortBy: 'lastVisit', sortOrder: 'asc' }));
  });

  it('shows rows in the order the server returned them', async () => {
    (apiClient.getPatients as jest.Mock).mockResolvedValue({ data: [PATIENTS[1], PATIENTS[0]], meta: { page: 1, limit: 20, total: 2, totalPages: 1 } });
    render(<PatientsManagement />);
    await screen.findByRole('link', { name: 'Ananya Reddy' });
    expect(screen.getAllByRole('link').filter((a) => a.getAttribute('href')?.startsWith('/dashboard/patients/')).map((a) => a.textContent)).toEqual(['Karthik N', 'Ananya Reddy']);
  });

  it('applies a search from the URL that arrives after mount', async () => {
    const { rerender } = render(<PatientsManagement />);
    await screen.findByRole('link', { name: 'Ananya Reddy' });
    mockSearchParams.current = new URLSearchParams('search=Karthik');
    rerender(<PatientsManagement />);
    await waitFor(() => expect((apiClient.getPatients as jest.Mock).mock.calls.at(-1)[0]).toMatchObject({ search: 'Karthik', page: 1 }));
  });
});

describe('PatientsManagement referral source', () => {
  beforeAll(() => {
    Element.prototype.hasPointerCapture = () => false;
    Element.prototype.scrollIntoView = () => undefined;
  });
  beforeEach(() => {
    mockSearchParams.current = new URLSearchParams();
    (apiClient.createPatient as jest.Mock).mockReset().mockResolvedValue({ id: 'p-new' });
    (apiClient.updatePatient as jest.Mock).mockClear();
    (apiClient.getPatients as jest.Mock).mockReset().mockResolvedValue({ data: PATIENTS, meta: { page: 1, limit: 20, total: 2, totalPages: 1 } });
  });

  const choose = async (dialog: HTMLElement, field: string, option: string) => {
    fireEvent.keyDown(within(dialog).getByRole('combobox', { name: field }), { key: 'ArrowDown' });
    fireEvent.click(await screen.findByRole('option', { name: option }));
  };
  const source = 'How did the patient hear about us?';
  const doctorName = { name: "Referring doctor's name" };

  const startNewPatient = async () => {
    render(<PatientsManagement />);
    await screen.findByRole('link', { name: 'Ananya Reddy' });
    await userEvent.click(screen.getByRole('button', { name: 'New Patient' }));
    const dialog = screen.getByRole('dialog');
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'First Name' }), 'Meera');
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Phone' }), '9848012345');
    await choose(dialog, 'Gender', 'Female');
    return dialog;
  };
  const create = async (dialog: HTMLElement) => {
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(apiClient.createPatient).toHaveBeenCalledTimes(1));
    return (apiClient.createPatient as jest.Mock).mock.calls[0][0];
  };

  it('offers ChatGPT among the referral sources', async () => {
    const dialog = await startNewPatient();
    fireEvent.keyDown(within(dialog).getByRole('combobox', { name: source }), { key: 'ArrowDown' });
    expect((await screen.findAllByRole('option')).map((option) => option.textContent))
      .toEqual(['Instagram', 'Twitter', 'Google', 'ChatGPT', 'Doctor', 'Friends & Family', 'Other']);
  });

  it("asks for the referring doctor's name when Doctor is chosen and saves it with the new patient", async () => {
    const dialog = await startNewPatient();
    expect(within(dialog).queryByRole('textbox', doctorName)).not.toBeInTheDocument();
    await choose(dialog, source, 'Doctor');
    await userEvent.type(within(dialog).getByRole('textbox', doctorName), 'Dr. Anil Mehta');
    expect(await create(dialog)).toMatchObject({ referralSource: 'DOCTOR', referralDoctorName: 'Dr. Anil Mehta' });
  });

  it('drops the box and the typed name when the source changes away from Doctor', async () => {
    const dialog = await startNewPatient();
    await choose(dialog, source, 'Doctor');
    await userEvent.type(within(dialog).getByRole('textbox', doctorName), 'Dr. Anil Mehta');
    await choose(dialog, source, 'ChatGPT');
    expect(within(dialog).queryByRole('textbox', doctorName)).not.toBeInTheDocument();
    const payload = await create(dialog);
    expect(payload.referralSource).toBe('CHATGPT');
    expect(payload).not.toHaveProperty('referralDoctorName');
  });

  const editReferred = async (referralDoctorName?: string) => {
    const referred = { ...PATIENTS[0], referralSource: 'DOCTOR', referralDoctorName };
    (apiClient.getPatients as jest.Mock).mockResolvedValue({ data: [referred], meta: { page: 1, limit: 20, total: 1, totalPages: 1 } });
    render(<PatientsManagement />);
    await screen.findByRole('link', { name: 'Ananya Reddy' });
    await userEvent.click(screen.getByRole('button', { name: 'More actions for Ananya Reddy' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Edit' }));
    return screen.getByRole('dialog');
  };
  const save = async (dialog: HTMLElement) => {
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(apiClient.updatePatient).toHaveBeenCalledTimes(1));
    return (apiClient.updatePatient as jest.Mock).mock.calls[0][1];
  };

  it.each([undefined, 'Dr. Rao'])('leaves an untouched doctor name (%s) out of an edit, so it cannot overwrite a newer one', async (name) => {
    const dialog = await editReferred(name);
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Address' }), 'Synthetic road');
    const payload = await save(dialog);
    expect(payload).toMatchObject({ referralSource: 'DOCTOR', address: 'Synthetic road' });
    expect(payload).not.toHaveProperty('referralDoctorName');
  });

  it('sends an empty name when staff clear the saved one', async () => {
    const dialog = await editReferred('Dr. Rao');
    await userEvent.clear(within(dialog).getByRole('textbox', doctorName));
    expect(await save(dialog)).toMatchObject({ referralDoctorName: '' });
  });

  it("shows the saved doctor's name in Edit Patient and saves a correction", async () => {
    const referred = { ...PATIENTS[0], referralSource: 'DOCTOR', referralDoctorName: 'Dr. Rao' };
    (apiClient.getPatients as jest.Mock).mockResolvedValue({ data: [referred], meta: { page: 1, limit: 20, total: 1, totalPages: 1 } });
    render(<PatientsManagement />);
    await screen.findByRole('link', { name: 'Ananya Reddy' });
    await userEvent.click(screen.getByRole('button', { name: 'More actions for Ananya Reddy' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Edit' }));

    const input = within(screen.getByRole('dialog')).getByRole('textbox', doctorName);
    expect(input).toHaveValue('Dr. Rao');
    await userEvent.clear(input);
    await userEvent.type(input, 'Dr. Sen');
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save Changes' }));

    await waitFor(() => expect(apiClient.updatePatient).toHaveBeenCalledWith('p-ananya', expect.objectContaining({ referralSource: 'DOCTOR', referralDoctorName: 'Dr. Sen' })));
  });
});
