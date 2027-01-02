import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import VisitsPage from '@/app/dashboard/visits/page';
import { useEffect, useState, type ReactNode } from 'react';
import { DashboardUserProvider } from '@/components/layout/dashboard-user-context';
import type { User } from '@/lib/types';
import { apiClient } from '@/lib/api';
const navigation = jest.requireMock('next/navigation');

// Mock the API client
jest.mock('@/lib/api', () => ({
  apiClient: {
    getPatients: jest.fn(),
    getPatient: jest.fn().mockResolvedValue({ id: 'patient-1', name: 'Synthetic Patient' }),
    getUser: jest.fn().mockResolvedValue({ id: 'doctor-1', firstName: 'Synthetic', lastName: 'Doctor' }),
    get: jest.fn(),
    getAppointment: jest.fn(),
    createVisit: jest.fn(),
    completeVisit: jest.fn(),
    getOpenVisit: jest.fn().mockResolvedValue({ visit: null }),
  },
}));

// Mock the MedicalVisitForm component to avoid complex rendering
jest.mock('@/components/visits/MedicalVisitForm', () => {
  return function MockMedicalVisitForm({ patientId, doctorId, identity, doctorControl, initialVisitId, appointmentId }: { patientId: string; doctorId: string; identity?: React.ReactNode; doctorControl?: React.ReactNode; initialVisitId?: string; appointmentId?: string }) {
    return (
      <div>
        <div data-testid="medical-visit-form">
          Medical Visit Form - Patient: {patientId}, Doctor: {doctorId}, Visit: {initialVisitId ?? 'new'}, Appointment: {appointmentId ?? 'none'}
        </div>
        {identity}
        {doctorControl}
      </div>
    );
  };
});
function LayoutSession({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<{ user: User | null; loading: boolean }>({ user: null, loading: true });
  useEffect(() => {
    apiClient.get<User>('/auth/me').then((user) => setSession({ user, loading: false }), () => setSession({ user: null, loading: false }));
  }, []);
  return <DashboardUserProvider value={{ ...session, refresh: async () => {}, logout: async () => {} }}>{children}</DashboardUserProvider>;
}

describe('VisitsPage', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('offers doctors from every page of the branch user list', async () => {
    const scrollIntoView = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = jest.fn();
    jest.mocked(apiClient.getPatients).mockResolvedValue({ data: [{ id: 'patient-123', name: 'Patient' }] });
    jest.mocked(apiClient.get).mockImplementation(async (path: string, params?: any) => {
      if (path === '/auth/me') return { role: 'DOCTOR' } as any;
      if (params?.page === 2) return { users: [{ id: 'doctor-2', firstName: 'Second', lastName: 'Doctor' }], pagination: { totalPages: 2 } } as any;
      return { users: [{ id: 'doctor-1', firstName: 'First', lastName: 'Doctor' }], pagination: { totalPages: 2 } } as any;
    });

    render(<VisitsPage />, { wrapper: LayoutSession });
    await waitFor(() => expect(apiClient.get).toHaveBeenCalledWith('/users', { role: 'DOCTOR', page: 2, limit: 100 }));
    fireEvent.click(await screen.findByRole('combobox', { name: 'Doctor' }));
    expect(await screen.findByText('Dr. Second Doctor')).toBeInTheDocument();
    HTMLElement.prototype.scrollIntoView = scrollIntoView;
  });

  it('turns browser suggestions off on the patient search', async () => {
    jest.mocked(apiClient.getPatients).mockResolvedValue({ data: [{ id: 'patient-123', name: 'Patient' }] } as any);
    jest.mocked(apiClient.get).mockImplementation(async (path: string) => {
      if (path === '/auth/me') return { id: 'doctor-1', role: 'DOCTOR' } as any;
      return { users: [{ id: 'doctor-1', firstName: 'First', lastName: 'Doctor' }], pagination: { totalPages: 1 } } as any;
    });
    render(<VisitsPage />, { wrapper: LayoutSession });
    expect(await screen.findByRole('combobox', { name: 'Patient' })).toHaveAttribute('autocomplete', 'off');
  });

  describe('attributed doctor', () => {
    const doctors = [
      { id: 'doctor-1', firstName: 'First', lastName: 'Doctor' },
      { id: 'doctor-2', firstName: 'Second', lastName: 'Doctor' },
    ];
    const signInAs = (me: { id: string; role: string }) => {
      jest.mocked(apiClient.getPatients).mockResolvedValue({ data: [{ id: 'patient-123', name: 'Patient' }] } as any);
      jest.mocked(apiClient.get).mockImplementation(async (path: string) => {
        if (path === '/auth/me') return me as any;
        return { users: doctors, pagination: { totalPages: 1 } } as any;
      });
    };

    it('defaults to the signed-in doctor, not the first doctor in the list', async () => {
      signInAs({ id: 'doctor-2', role: 'DOCTOR' });
      render(<VisitsPage />, { wrapper: LayoutSession });
      const picker = await screen.findByRole('combobox', { name: 'Doctor' });
      await waitFor(() => expect(picker).toHaveTextContent('Dr. Second Doctor'));
      expect(picker).not.toHaveTextContent('Dr. First Doctor');
    });

    it('leaves the doctor unset for an admin and asks for a choice', async () => {
      signInAs({ id: 'admin-1', role: 'ADMIN' });
      render(<VisitsPage />, { wrapper: LayoutSession });
      const picker = await screen.findByRole('combobox', { name: 'Doctor' });
      await waitFor(() => expect(apiClient.get).toHaveBeenCalledWith('/auth/me'));
      expect(picker).toHaveTextContent('Choose a doctor...');
    });
  });

  describe('opening a colleague\'s appointment', () => {
    const doctors = [
      { id: 'doctor-1', firstName: 'Shravya', lastName: 'Rao' },
      { id: 'doctor-2', firstName: 'Praneeta', lastName: 'Jain' },
    ];
    const open = (me: { id: string; role: string }, order: 'me-first' | 'appointment-first') => {
      jest.mocked(apiClient.getPatients).mockResolvedValue({ data: [{ id: 'patient-123', name: 'Patient' }] } as any);
      let releaseMe: () => void = () => {};
      const meGate = new Promise<void>((resolve) => { releaseMe = resolve; });
      jest.mocked(apiClient.get).mockImplementation(async (path: string) => {
        if (path === '/auth/me') {
          if (order === 'appointment-first') await meGate;
          return me as any;
        }
        return { users: doctors, pagination: { totalPages: 1 } } as any;
      });
      jest.mocked(apiClient.getAppointment).mockImplementation(async () => {
        if (order === 'me-first') await new Promise((r) => setTimeout(r, 50));
        else releaseMe();
        return { id: 'appt-1', doctorId: 'doctor-2' } as any;
      });
      return jest.spyOn(navigation, 'useSearchParams').mockReturnValue(
        new URLSearchParams('patientId=patient-123&appointmentId=appt-1&autoStart=true') as any,
      );
    };

    it.each(['me-first', 'appointment-first'] as const)(
      'gives a doctor on a colleague\'s appointment the booked doctor, locked, with a note (%s)',
      async (order) => {
        const spy = open({ id: 'doctor-1', role: 'DOCTOR' }, order);
        render(<VisitsPage />, { wrapper: LayoutSession });
        await waitFor(() => expect(apiClient.getAppointment).toHaveBeenCalled());
        const picker = await screen.findByRole('combobox', { name: 'Attending doctor' });
        await waitFor(() => expect(picker).toHaveTextContent('Dr. Praneeta Jain'));
        expect(picker).toBeDisabled();
        expect(
          await screen.findByText(
            "Booked with Dr. Praneeta Jain. Change the appointment's doctor to see this patient yourself.",
          ),
        ).toBeInTheDocument();
        expect(screen.getByTestId('medical-visit-form')).toHaveTextContent('Doctor: doctor-2');
        spy.mockRestore();
      },
    );

    it('never shows the signed-in doctor while the appointment is still loading', async () => {
      const spy = open({ id: 'doctor-1', role: 'DOCTOR' }, 'me-first');
      render(<VisitsPage />, { wrapper: LayoutSession });
      await waitFor(() => expect(apiClient.getAppointment).toHaveBeenCalled());
      expect(screen.queryByTestId('medical-visit-form')).not.toBeInTheDocument();
      await screen.findByTestId('medical-visit-form');
      expect(screen.getByTestId('medical-visit-form')).not.toHaveTextContent('Doctor: doctor-1');
      spy.mockRestore();
    });

    it('locks the doctor and shows no note when the doctor opens their own appointment', async () => {
      const spy = open({ id: 'doctor-2', role: 'DOCTOR' }, 'me-first');
      render(<VisitsPage />, { wrapper: LayoutSession });
      const picker = await screen.findByRole('combobox', { name: 'Attending doctor' });
      await waitFor(() => expect(picker).toHaveTextContent('Dr. Praneeta Jain'));
      expect(picker).toBeDisabled();
      expect(screen.queryByText(/Booked with/)).not.toBeInTheDocument();
      spy.mockRestore();
    });

    it('drops the appointment when a different patient is chosen, so the doctor defaults again', async () => {
      const spy = open({ id: 'doctor-1', role: 'DOCTOR' }, 'me-first');
      render(<VisitsPage />, { wrapper: LayoutSession });
      await screen.findByTestId('medical-visit-form');
      jest.mocked(apiClient.getPatients).mockResolvedValue({
        data: [
          { id: 'patient-123', name: 'Patient' },
          { id: 'patient-456', name: 'Rahul Kumar' },
        ],
      } as any);
      fireEvent.click(screen.getByRole('button', { name: /Back to Setup/ }));
      fireEvent.focus(await screen.findByPlaceholderText('Search name, phone, or email'));
      fireEvent.click(await screen.findByRole('option', { name: /Rahul Kumar/ }));
      const setupPicker = screen.getByRole('combobox', { name: 'Doctor' });
      await waitFor(() => expect(setupPicker).toHaveTextContent('Dr. Shravya Rao'));
      expect(setupPicker).toBeEnabled();
      fireEvent.click(await screen.findByRole('button', { name: 'Start Visit Documentation' }));
      await waitFor(() =>
        expect(screen.getByTestId('medical-visit-form')).toHaveTextContent('Patient: patient-456, Doctor: doctor-1'),
      );
      const picker = screen.getByRole('combobox', { name: 'Attending doctor' });
      expect(picker).toBeEnabled();
      expect(screen.queryByText(/Booked with/)).not.toBeInTheDocument();
      spy.mockRestore();
    });

    it('selects the appointment doctor for a receptionist without a note', async () => {
      const spy = open({ id: 'rec-1', role: 'RECEPTIONIST' }, 'me-first');
      render(<VisitsPage />, { wrapper: LayoutSession });
      const picker = await screen.findByRole('combobox', { name: 'Attending doctor' });
      await waitFor(() => expect(picker).toHaveTextContent('Dr. Praneeta Jain'));
      expect(screen.queryByText(/Booked with/)).not.toBeInTheDocument();
      spy.mockRestore();
    });
  });

  describe('starting documentation for a patient who already has an open visit', () => {
    const DOCTOR = 'cdoctor0000000000000000001';
    const doctors = [{ id: DOCTOR, firstName: 'Praneeta', lastName: 'Jain' }];
    const openVisit = { id: 'visit-open', patientId: 'patient-123', doctorId: DOCTOR, appointmentId: null, createdAt: '2026-11-26T12:22:14.000Z', updatedAt: '2026-11-26T12:30:00.000Z' };
    const signInAs = (me: { id: string; role: string }, query = '') => {
      jest.mocked(apiClient.getPatients).mockResolvedValue({ data: [{ id: 'patient-123', name: 'Shabana Begum' }] } as any);
      jest.mocked(apiClient.get).mockImplementation(async (path: string) => {
        if (path === '/auth/me') return me as any;
        return { users: doctors, pagination: { totalPages: 1 } } as any;
      });
      return jest.spyOn(navigation, 'useSearchParams').mockReturnValue(new URLSearchParams(query) as any);
    };
    const pickPatient = async () => {
      fireEvent.focus(await screen.findByPlaceholderText('Search name, phone, or email'));
      fireEvent.click(await screen.findByRole('option', { name: /Shabana Begum/ }));
    };
    const form = () => screen.findByTestId('medical-visit-form');
    afterEach(() => {
      jest.mocked(apiClient.getOpenVisit).mockResolvedValue({ visit: null });
    });

    it('opens the visit that is already open instead of a blank one, and says so', async () => {
      const spy = signInAs({ id: DOCTOR, role: 'DOCTOR' });
      jest.mocked(apiClient.getOpenVisit).mockResolvedValue({ visit: openVisit });
      render(<VisitsPage />, { wrapper: LayoutSession });
      await pickPatient();
      fireEvent.click(await screen.findByRole('button', { name: 'Start Visit Documentation' }));
      expect(await form()).toHaveTextContent(`Patient: patient-123, Doctor: ${DOCTOR}, Visit: visit-open`);
      expect(apiClient.getOpenVisit).toHaveBeenCalledWith('patient-123', DOCTOR);
      expect(screen.getByRole('status')).toHaveTextContent('Resumed the visit started at 05:52 pm');
      expect(screen.getByRole('combobox', { name: 'Attending doctor' })).toBeDisabled();
      spy.mockRestore();
    });

    it('opens a blank form only when the doctor asks for a separate visit', async () => {
      const spy = signInAs({ id: DOCTOR, role: 'DOCTOR' });
      jest.mocked(apiClient.getOpenVisit).mockResolvedValue({ visit: openVisit });
      render(<VisitsPage />, { wrapper: LayoutSession });
      await pickPatient();
      fireEvent.click(await screen.findByRole('button', { name: 'Start Visit Documentation' }));
      await form();
      fireEvent.click(screen.getByRole('button', { name: 'Start a separate visit' }));
      await waitFor(() => expect(screen.getByTestId('medical-visit-form')).toHaveTextContent('Visit: new, Appointment: none'));
      expect(screen.queryByText(/Resumed the visit/)).not.toBeInTheDocument();
      spy.mockRestore();
    });

    it('opens a blank visit with no notice when nothing is open', async () => {
      const spy = signInAs({ id: DOCTOR, role: 'DOCTOR' });
      render(<VisitsPage />, { wrapper: LayoutSession });
      await pickPatient();
      fireEvent.click(await screen.findByRole('button', { name: 'Start Visit Documentation' }));
      expect(await form()).toHaveTextContent('Visit: new');
      expect(screen.queryByText(/Resumed the visit/)).not.toBeInTheDocument();
      spy.mockRestore();
    });

    it('checks once when Start Visit Documentation is pressed twice', async () => {
      const spy = signInAs({ id: DOCTOR, role: 'DOCTOR' });
      jest.mocked(apiClient.getOpenVisit).mockResolvedValue({ visit: openVisit });
      render(<VisitsPage />, { wrapper: LayoutSession });
      await pickPatient();
      const start = await screen.findByRole('button', { name: 'Start Visit Documentation' });
      fireEvent.click(start);
      fireEvent.click(start);
      expect(await form()).toHaveTextContent('Visit: visit-open');
      expect(apiClient.getOpenVisit).toHaveBeenCalledTimes(1);
      spy.mockRestore();
    });

    it("resumes from the patient record's Start new visit link", async () => {
      const spy = signInAs({ id: DOCTOR, role: 'DOCTOR' }, 'patientId=patient-123&autoStart=true');
      jest.mocked(apiClient.getOpenVisit).mockResolvedValue({ visit: openVisit });
      render(<VisitsPage />, { wrapper: LayoutSession });
      expect(await form()).toHaveTextContent('Visit: visit-open');
      expect(screen.getByRole('status')).toHaveTextContent('Resumed the visit started at 05:52 pm');
      spy.mockRestore();
    });

    it("resumes the chosen doctor's visit for an admin", async () => {
      const spy = signInAs({ id: 'admin-1', role: 'ADMIN' }, `patientId=patient-123&doctorId=${DOCTOR}&autoStart=true`);
      jest.mocked(apiClient.getOpenVisit).mockResolvedValue({ visit: openVisit });
      render(<VisitsPage />, { wrapper: LayoutSession });
      expect(await form()).toHaveTextContent(`Doctor: ${DOCTOR}, Visit: visit-open`);
      expect(apiClient.getOpenVisit).toHaveBeenCalledWith('patient-123', DOCTOR);
      spy.mockRestore();
    });

    it('stays on the setup screen and says so when the check fails, rather than opening a blank visit', async () => {
      const spy = signInAs({ id: DOCTOR, role: 'DOCTOR' });
      jest.mocked(apiClient.getOpenVisit).mockRejectedValue(new Error('Network down'));
      render(<VisitsPage />, { wrapper: LayoutSession });
      await pickPatient();
      fireEvent.click(await screen.findByRole('button', { name: 'Start Visit Documentation' }));
      expect(await screen.findByText(/Could not check for an open visit/)).toBeInTheDocument();
      expect(screen.queryByTestId('medical-visit-form')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Start Visit Documentation' })).toBeEnabled();
      spy.mockRestore();
    });

    it.each([
      ['an appointment link', 'patientId=patient-123&appointmentId=appt-1&autoStart=true', 'Visit: new, Appointment: appt-1'],
      ['a visit link', 'patientId=patient-123&visitId=visit-other', 'Visit: visit-other, Appointment: none'],
    ])('opens what %s names, not the resumed walk-in, when followed for the same patient and doctor', async (_name, query, expected) => {
      const spy = signInAs({ id: DOCTOR, role: 'DOCTOR' }, 'patientId=patient-123&autoStart=true');
      jest.mocked(apiClient.getOpenVisit).mockResolvedValue({ visit: openVisit });
      jest.mocked(apiClient.getAppointment).mockResolvedValue({ id: 'appt-1', patientId: 'patient-123', doctorId: DOCTOR } as any);
      const inner = jest.mocked(apiClient.get).getMockImplementation()!;
      jest.mocked(apiClient.get).mockImplementation(async (path: string, params?: any) => {
        if (path === '/visits/visit-other') return { id: 'visit-other', patient: { id: 'patient-123' }, doctor: { id: DOCTOR } } as any;
        return inner(path, params);
      });
      const view = render(<VisitsPage />, { wrapper: LayoutSession });
      expect(await form()).toHaveTextContent('Visit: visit-open');
      spy.mockReturnValue(new URLSearchParams(query) as any);
      view.rerender(<VisitsPage />);
      await waitFor(() => expect(screen.getByTestId('medical-visit-form')).toHaveTextContent(expected));
      expect(screen.queryByText(/Resumed the visit/)).not.toBeInTheDocument();
      spy.mockRestore();
    });

    it.each([
      ['an appointment', 'patientId=patient-123&appointmentId=appt-1&autoStart=true'],
      ['a visit link', 'visitId=visit-open&patientId=patient-123'],
    ])('does not look for another visit when opened from %s', async (_name, query) => {
      const spy = signInAs({ id: DOCTOR, role: 'DOCTOR' }, query);
      jest.mocked(apiClient.getAppointment).mockResolvedValue({ id: 'appt-1', patientId: 'patient-123', doctorId: DOCTOR } as any);
      jest.mocked(apiClient.get).mockImplementation(async (path: string) => {
        if (path === '/auth/me') return { id: DOCTOR, role: 'DOCTOR' } as any;
        if (path === '/visits/visit-open') return { id: 'visit-open', patient: { id: 'patient-123' }, doctor: { id: DOCTOR } } as any;
        return { users: doctors, pagination: { totalPages: 1 } } as any;
      });
      render(<VisitsPage />, { wrapper: LayoutSession });
      await form();
      expect(apiClient.getOpenVisit).not.toHaveBeenCalled();
      spy.mockRestore();
    });
  });

  it('does not open a visit for an admin who arrives without a doctor', async () => {
    jest.mocked(apiClient.getPatients).mockResolvedValue({ data: [{ id: 'patient-123', name: 'Patient' }] } as any);
    jest.mocked(apiClient.get).mockImplementation(async (path: string) => {
      if (path === '/auth/me') return { id: 'admin-1', role: 'ADMIN' } as any;
      return { users: [{ id: 'doctor-1', firstName: 'First', lastName: 'Doctor' }], pagination: { totalPages: 1 } } as any;
    });
    const spy = jest.spyOn(navigation, 'useSearchParams').mockReturnValue(
      new URLSearchParams('patientId=patient-123&autoStart=true') as any,
    );
    render(<VisitsPage />, { wrapper: LayoutSession });
    await waitFor(() => expect(apiClient.get).toHaveBeenCalledWith('/auth/me'));
    expect(await screen.findByText('Ready to Start')).toBeInTheDocument();
    expect(screen.getByText('Please select a doctor to start the visit.')).toBeInTheDocument();
    expect(screen.queryByTestId('medical-visit-form')).not.toBeInTheDocument();
    spy.mockRestore();
  });

  it('renders loading state initially', () => {
    const mockGetPatients = jest.mocked(apiClient.getPatients);
    const mockGet = jest.mocked(apiClient.get);
    
    // Mock API calls to return pending promises
    mockGetPatients.mockImplementation(() => new Promise(() => {}));
    mockGet.mockImplementation(() => new Promise(() => {}));

    render(<VisitsPage />, { wrapper: LayoutSession });
    
    expect(screen.getByText('Loading visit form…')).toBeInTheDocument();
  });

  it('shows setup when patient and doctor IDs are loaded', async () => {
    const mockGetPatients = jest.mocked(apiClient.getPatients);
    const mockGet = jest.mocked(apiClient.get);
    
    // Mock successful API responses
    mockGetPatients.mockResolvedValue({
      data: [{ id: 'patient-123', name: 'John Doe' }],
    });
    
    mockGet.mockResolvedValue({
      users: [{ id: 'doctor-123', name: 'Dr. Smith', role: 'DOCTOR' }],
    });

    render(<VisitsPage />, { wrapper: LayoutSession });
    
    await waitFor(() => {
      expect(screen.getByPlaceholderText('Search name, phone, or email')).toBeInTheDocument();
    });
    
    expect(screen.getByPlaceholderText('Search name, phone, or email')).toBeInTheDocument();
    expect(screen.queryByTestId('medical-visit-form')).not.toBeInTheDocument();
  });

  it('shows empty-state when no patients are found', async () => {
    const mockGetPatients = jest.mocked(apiClient.getPatients);
    const mockGet = jest.mocked(apiClient.get);
    
    // Mock API responses with no data
    mockGetPatients.mockResolvedValue({ data: [] });
    mockGet.mockResolvedValue({ users: [] });

    render(<VisitsPage />, { wrapper: LayoutSession });
    
    await waitFor(() => {
      expect(screen.getByText('No patients or doctors found. Please add at least one to create a visit.')).toBeInTheDocument();
    });
    
    expect(screen.queryByTestId('medical-visit-form')).not.toBeInTheDocument();
  });

  it('shows empty-state when no doctors are found', async () => {
    const mockGetPatients = jest.mocked(apiClient.getPatients);
    const mockGet = jest.mocked(apiClient.get);
    
    // Mock API responses
    mockGetPatients.mockResolvedValue({
      data: [{ id: 'patient-123', name: 'John Doe' }],
    });
    mockGet.mockResolvedValue({ users: [] });

    render(<VisitsPage />, { wrapper: LayoutSession });
    
    await waitFor(() => {
      expect(screen.getByText('No patients or doctors found. Please add at least one to create a visit.')).toBeInTheDocument();
    });
    
    expect(screen.queryByTestId('medical-visit-form')).not.toBeInTheDocument();
  });

  it('handles API errors gracefully with empty-state', async () => {
    const mockGetPatients = jest.mocked(apiClient.getPatients);
    const mockGet = jest.mocked(apiClient.get);
    
    // Mock API errors
    mockGetPatients.mockRejectedValue(new Error('Failed to fetch patients'));
    mockGet.mockRejectedValue(new Error('Failed to fetch users'));

    render(<VisitsPage />, { wrapper: LayoutSession });
    
    await waitFor(() => {
      expect(screen.getByText('No patients or doctors found. Please add at least one to create a visit.')).toBeInTheDocument();
    });
    
    expect(screen.queryByTestId('medical-visit-form')).not.toBeInTheDocument();
  });

  it('calls correct API endpoints with proper parameters', async () => {
    const mockGetPatients = jest.mocked(apiClient.getPatients);
    const mockGet = jest.mocked(apiClient.get);
    
    mockGetPatients.mockResolvedValue({
      data: [{ id: 'patient-123', name: 'John Doe' }],
    });
    
    mockGet.mockResolvedValue({
      users: [{ id: 'doctor-123', name: 'Dr. Smith', role: 'DOCTOR' }],
    });

    render(<VisitsPage />, { wrapper: LayoutSession });
    
    await waitFor(() => {
      expect(mockGetPatients).toHaveBeenCalledWith({ page: 1, limit: 1 });
      expect(mockGet).toHaveBeenCalledWith('/users', { role: 'DOCTOR', page: 1, limit: 100 });
    });
  });

  it('does not automatically open the first available patient', async () => {
    const mockGetPatients = jest.mocked(apiClient.getPatients);
    const mockGet = jest.mocked(apiClient.get);
    
    // Mock multiple patients and doctors
    mockGetPatients.mockResolvedValue({
      data: [
        { id: 'patient-123', name: 'John Doe' },
        { id: 'patient-456', name: 'Jane Smith' },
      ],
    });
    
    mockGet.mockResolvedValue({
      users: [
        { id: 'doctor-123', name: 'Dr. Smith', role: 'DOCTOR' },
        { id: 'doctor-456', name: 'Dr. Johnson', role: 'DOCTOR' },
      ],
    });

    render(<VisitsPage />, { wrapper: LayoutSession });
    
    await waitFor(() => {
      expect(screen.getByPlaceholderText('Search name, phone, or email')).toBeInTheDocument();
      expect(screen.queryByTestId('medical-visit-form')).not.toBeInTheDocument();
    });
  });

  it('handles missing patient ID in response', async () => {
    const mockGetPatients = jest.mocked(apiClient.getPatients);
    const mockGet = jest.mocked(apiClient.get);
    
    // Mock response with patient but no ID
    mockGetPatients.mockResolvedValue({
      data: [{ name: 'John Doe' }], // Missing id
    });
    
    mockGet.mockResolvedValue({
      users: [{ id: 'doctor-123', name: 'Dr. Smith', role: 'DOCTOR' }],
    });

    render(<VisitsPage />, { wrapper: LayoutSession });
    
    await waitFor(() => {
      expect(screen.getByText('No patients or doctors found. Please add at least one to create a visit.')).toBeInTheDocument();
    });
    
    expect(screen.queryByTestId('medical-visit-form')).not.toBeInTheDocument();
  });

  it('handles missing doctor ID in response', async () => {
    const mockGetPatients = jest.mocked(apiClient.getPatients);
    const mockGet = jest.mocked(apiClient.get);
    
    mockGetPatients.mockResolvedValue({
      data: [{ id: 'patient-123', name: 'John Doe' }],
    });
    
    // Mock response with doctor but no ID
    mockGet.mockResolvedValue({
      users: [{ name: 'Dr. Smith', role: 'DOCTOR' }], // Missing id
    });

    render(<VisitsPage />, { wrapper: LayoutSession });
    
    await waitFor(() => {
      expect(screen.getByText('No patients or doctors found. Please add at least one to create a visit.')).toBeInTheDocument();
    });
    
    expect(screen.queryByTestId('medical-visit-form')).not.toBeInTheDocument();
  });
});
