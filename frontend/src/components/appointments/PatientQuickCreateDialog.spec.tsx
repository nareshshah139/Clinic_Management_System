import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import PatientQuickCreateDialog from './PatientQuickCreateDialog';

const createPatient = jest.fn();
const stableToast = jest.fn();
jest.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: stableToast }) }));
jest.mock('@/lib/api', () => ({
  apiClient: { createPatient: (...args: unknown[]) => createPatient(...args) },
}));
jest.mock('@/lib/analytics', () => ({ track: jest.fn() }));
jest.mock('@/components/voice/VoiceFillButton', () => ({ VoiceFillButton: () => null }));

const renderDialog = (initialName?: string) =>
  render(<PatientQuickCreateDialog open onOpenChange={jest.fn()} initialName={initialName} onPatientCreated={jest.fn()} />);

describe('PatientQuickCreateDialog', () => {
  beforeEach(() => {
    createPatient.mockReset();
    stableToast.mockReset();
  });

  it('puts a searched phone number in Phone and leaves First Name empty', () => {
    renderDialog('9876543210');
    expect(screen.getByLabelText('First Name *')).toHaveValue('');
    expect(screen.getByLabelText('Phone *')).toHaveValue('9876543210');
  });

  it('still splits a searched name into first and last name', () => {
    renderDialog('Asha Rao');
    expect(screen.getByLabelText('First Name *')).toHaveValue('Asha');
    expect(screen.getByLabelText('Last Name')).toHaveValue('Rao');
  });

  it('refuses to create a patient until a gender is chosen', async () => {
    const user = userEvent.setup();
    renderDialog('Asha Rao — 9876543210');

    await user.click(screen.getByRole('button', { name: 'Create Patient' }));

    expect(await screen.findByText('Gender is required')).toBeInTheDocument();
    expect(createPatient).not.toHaveBeenCalled();
  });

  it('selects the patient who is already registered instead of reporting a failure', async () => {
    Element.prototype.scrollIntoView = jest.fn();
    const existing = { id: 'p1', name: 'Usha P', gender: 'FEMALE', phone: '9154590788' };
    createPatient.mockRejectedValueOnce(Object.assign(new Error('Usha P (9154590788) is already registered.'), {
      status: 409,
      body: { message: 'Usha P (9154590788) is already registered.', existingPatient: existing },
    }));
    const onPatientCreated = jest.fn();
    const onOpenChange = jest.fn();
    render(<PatientQuickCreateDialog open onOpenChange={onOpenChange} initialName="Usha P — 9154590788" onPatientCreated={onPatientCreated} />);

    fireEvent.click(screen.getByRole('combobox', { name: /Gender/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'Female' }));
    await userEvent.setup().click(screen.getByRole('button', { name: 'Create Patient' }));

    await waitFor(() => expect(onPatientCreated).toHaveBeenCalledWith(expect.objectContaining({ id: 'p1', phone: '9154590788' })));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(stableToast).not.toHaveBeenCalledWith(expect.objectContaining({ variant: 'destructive' }));
  });

  it.each([
    'More than one patient matches these details. Search for the patient by name or phone and pick them from the list.',
    'This ABHA number is already registered to another patient. Check the number, or find the patient by search.',
  ])('selects nobody and shows the message when the 409 names no patient: %s', async (message) => {
    Element.prototype.scrollIntoView = jest.fn();
    createPatient.mockRejectedValueOnce(Object.assign(new Error(message), { status: 409, body: { message } }));
    const onPatientCreated = jest.fn();
    const onOpenChange = jest.fn();
    render(<PatientQuickCreateDialog open onOpenChange={onOpenChange} initialName="Usha P — 9154590788" onPatientCreated={onPatientCreated} />);

    fireEvent.click(screen.getByRole('combobox', { name: /Gender/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'Female' }));
    await userEvent.setup().click(screen.getByRole('button', { name: 'Create Patient' }));

    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(onPatientCreated).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(stableToast).toHaveBeenCalledWith(expect.objectContaining({ variant: 'destructive', description: message }));
  });
});
