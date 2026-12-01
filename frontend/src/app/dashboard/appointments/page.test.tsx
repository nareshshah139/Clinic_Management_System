import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import AppointmentsPage from './page';
import { DashboardUserProvider } from '@/components/layout/dashboard-user-context';
import type { User } from '@/lib/types';
import { getISTDateString } from '@/lib/utils';
import { UserRole } from '@cms/shared-types';

jest.mock('@/lib/api', () => ({
  apiClient: {
    getUsers: jest.fn().mockResolvedValue({
      users: [
        { id: 'd-praneeta', firstName: 'Praneeta', lastName: 'Jain', role: 'DOCTOR' },
        { id: 'd-shravya', firstName: 'Shravya', lastName: 'Dermatologist', role: 'DOCTOR' },
      ],
    }),
  },
}));
jest.mock('@/components/appointments/AppointmentsCalendar', () => ({
  __esModule: true,
  default: ({ controlledDoctorId, controlledDate }: { controlledDoctorId?: string; controlledDate?: string }) => (
    <><p>Calendar for {controlledDoctorId || 'nobody'}</p><p>Day {controlledDate}</p></>
  ),
}));
let mockQuery = '';
jest.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(mockQuery) }));

function renderAs(user: Partial<User>) {
  render(
    <DashboardUserProvider value={{ user: user as User, loading: false, refresh: jest.fn(), logout: jest.fn() }}>
      <AppointmentsPage />
    </DashboardUserProvider>,
  );
}

describe('Appointments page default doctor', () => {
  beforeEach(() => {
    localStorage.clear();
    mockQuery = '';
  });

  it('opens a signed-in doctor on their own calendar, even over a stored choice', async () => {
    localStorage.setItem('appointments.doctorId', 'd-praneeta');
    renderAs({ id: 'd-shravya', role: UserRole.DOCTOR });
    expect(await screen.findByText('Calendar for d-shravya')).toBeInTheDocument();
  });

  it('opens reception on the stored doctor', async () => {
    localStorage.setItem('appointments.doctorId', 'd-shravya');
    renderAs({ id: 'r-1', role: UserRole.RECEPTION });
    expect(await screen.findByText('Calendar for d-shravya')).toBeInTheDocument();
  });

  it('falls back to the first listed doctor when nothing is stored', async () => {
    renderAs({ id: 'r-1', role: UserRole.RECEPTION });
    expect(await screen.findByText('Calendar for d-praneeta')).toBeInTheDocument();
  });

  it('opens on the day and doctor a dashboard link names, over the signed-in doctor', async () => {
    mockQuery = 'date=2026-11-21&doctorId=d-praneeta';
    renderAs({ id: 'd-shravya', role: UserRole.DOCTOR });
    expect(await screen.findByText('Calendar for d-praneeta')).toBeInTheDocument();
    expect(screen.getByText('Day 2026-11-21')).toBeInTheDocument();
  });

  it.each(['21/11/2026', '2027-02-29', '0000-01-01'])('opens today when a link contains invalid date %s', async (date) => {
    mockQuery = `date=${date}&doctorId=d-shravya`;
    renderAs({ id: 'r-1', role: UserRole.RECEPTION });
    expect(await screen.findByText('Calendar for d-shravya')).toBeInTheDocument();
    expect(screen.getByText(`Day ${getISTDateString()}`)).toBeInTheDocument();
  });
});

describe('Appointments page views', () => {
  beforeEach(() => {
    localStorage.clear();
    mockQuery = '';
  });

  it('has no Slots tab', async () => {
    renderAs({ id: 'r-1', role: UserRole.RECEPTION });
    await screen.findByText('Calendar for d-praneeta');
    expect(screen.queryByRole('tab', { name: 'Slots' })).toBeNull();
    expect(screen.queryByRole('tablist')).toBeNull();
  });

  it('opens an old ?tab=slots link on the calendar', async () => {
    mockQuery = 'tab=slots';
    renderAs({ id: 'r-1', role: UserRole.RECEPTION });
    expect(await screen.findByText('Calendar for d-praneeta')).toBeInTheDocument();
  });
});

describe('Appointments page header', () => {
  it('keeps the calendar legend closed until opened', async () => {
    renderAs({ id: 'r-1', role: UserRole.RECEPTION });
    await screen.findByText('Calendar for d-praneeta');
    const legend = screen.getByRole('button', { name: 'Legend' });
    expect(screen.queryByText('Booking In Progress')).toBeNull();

    await userEvent.click(legend);
    expect(await screen.findByText('Booking In Progress')).toBeInTheDocument();
    expect(screen.getByText(/press/)).toHaveTextContent('Open a scheduled patient and press Confirm to move them to Confirmed at the same time.');
  });
});
