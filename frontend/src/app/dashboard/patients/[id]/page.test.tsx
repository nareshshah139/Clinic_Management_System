import React from 'react';
import { render, screen } from '@testing-library/react';
import PatientDetailsPage from './page';
import { apiClient } from '@/lib/api';

jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn() }), useParams: () => ({ id: 'p1' }) }));
jest.mock('@/lib/api', () => ({ apiClient: { getPatient: jest.fn(), getPatientNextAppointment: jest.fn().mockResolvedValue({ appointment: null }) } }));
jest.mock('@/components/visits/usePatientHistory', () => ({ usePatientHistory: () => ({ entries: [], loading: false, error: null, refresh: jest.fn() }) }));
jest.mock('@/components/patients/PatientProgressTracker', () => ({ __esModule: true, default: () => null }));

it.each([
  [{ referralSource: 'DOCTOR', referralDoctorName: 'Dr. Anil Mehta' }, 'Referral: Doctor · Dr. Anil Mehta'],
  [{ referralSource: 'DOCTOR', referralDoctorName: null }, 'Referral: Doctor'],
  [{ referralSource: 'CHATGPT' }, 'Referral: ChatGPT'],
  [{ referralSource: 'FRIENDS_FAMILY' }, 'Referral: Friends & Family'],
])('shows how the patient heard about the clinic: %j', async (referral, shown) => {
  (apiClient.getPatient as jest.Mock).mockResolvedValue({ id: 'p1', name: 'Meera Synthetic', phone: '9848012345', ...referral });
  render(<PatientDetailsPage />);
  expect(await screen.findByText(shown)).toBeInTheDocument();
});
