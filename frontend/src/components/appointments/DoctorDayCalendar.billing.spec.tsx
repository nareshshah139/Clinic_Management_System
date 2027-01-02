import React from 'react';
import { clinicToday } from '@/components/pharmacy/pharmacy-report-model';
import { addDays } from '@/lib/date-ranges';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import DoctorDayCalendar from './DoctorDayCalendar';
import { apiClient } from '@/lib/api';

const stableToast = jest.fn();
jest.mock('@/hooks/use-toast', () => ({
  useToast: () => ({ toast: stableToast }),
}));

jest.mock('@/lib/api', () => ({
  apiClient: {
    getDoctorSchedule: jest.fn(),
    getInvoiceById: jest.fn(),
    createInvoice: jest.fn(),
    processPayment: jest.fn(),
    deleteAppointment: jest.fn(),
    rescheduleAppointment: jest.fn(),
  },
}));

const api = apiClient as unknown as Record<string, jest.Mock>;
const ALL = { read: true, createBill: true, takePayment: true, editFees: false };
const bill = (state: string, total: number, received: number, attention: boolean, invoices = state === 'NOT_BILLED' ? [] : [{ id: 'cinv1', invoiceNo: 'INV-1', total, received, due: total - received }]) =>
  ({ state, total, received, due: total - received, attention, invoices });
const row = (id: string, slot: string, name: string, extra: object) => ({
  id, slot, status: 'CONFIRMED', calendar: 'CONFIRMED', visitType: 'OPD', patient: { id: `p-${id}`, name, gender: 'F', dob: null, age: 34 }, ...extra,
});

function renderDay(appointments: object[], billingAccess = ALL) {
  api.getDoctorSchedule.mockResolvedValue({ appointments, billingAccess });
  render(<DoctorDayCalendar doctorId="doc-1" date="2099-01-01" />);
}

const confirmed = () => within(screen.getByRole('region', { name: 'Confirmed' }));

describe('DoctorDayCalendar billing on each row', () => {
  beforeEach(() => {
    jest.resetAllMocks();
    jest.mocked(window.matchMedia).mockImplementation((query: string) => ({ matches: false, media: query, addEventListener: jest.fn(), removeEventListener: jest.fn() }) as unknown as MediaQueryList);
    (global.IntersectionObserver as unknown as jest.Mock).mockImplementation(() => ({ observe: () => {}, unobserve: () => {}, disconnect: () => {} }));
  });

  it('shows amount and state with the bill type, and marks unpaid rows in words', async () => {
    renderDay([
      row('a1', '09:00-09:15', 'Meera Shah', { billType: 'FIRST_CONSULTATION', billing: bill('PAID', 500, 500, false) }),
      row('a2', '09:15-09:30', 'Ravi Kumar', { billType: 'REVIEW', billing: bill('DUE', 500, 300, true) }),
      row('a3', '09:30-09:45', 'Lakshmi Devi', { billType: 'PROCEDURE', visitType: 'PROCEDURE', notes: 'Chemical peel', billing: bill('NOT_BILLED', 0, 0, false) }),
      row('a4', '09:45-10:00', 'Suresh Babu', { status: 'COMPLETED', billType: 'REVIEW', billing: bill('NOT_BILLED', 0, 0, true) }),
      row('a5', '10:00-10:15', 'Priya Nair', {
        billType: 'REVIEW',
        billing: { state: 'DUE', total: 1700, received: 1500, due: 200, attention: true, invoices: [{ id: 'x', invoiceNo: 'INV-2', total: 500, received: 500, due: 0 }, { id: 'y', invoiceNo: 'INV-3', total: 1200, received: 1000, due: 200 }] },
      }),
    ]);

    const paid = await screen.findByRole('button', { name: 'First consultation bill: ₹500, paid' });
    expect(within(paid).getByText('₹500 · Paid')).toBeInTheDocument();
    expect(paid).not.toHaveAttribute('data-attention');

    const due = screen.getByRole('button', { name: 'Review bill: ₹500, ₹200 due' });
    expect(Array.from(due.querySelectorAll('span')).map((n) => n.textContent)).toEqual(['₹!', '₹200 due', '₹500 · ₹200 due']);
    expect(due).toHaveAttribute('data-attention', 'true');

    expect(screen.queryByRole('button', { name: 'Procedure bill: not billed yet' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Review bill: not billed yet, visit finished' })).toHaveAttribute('data-attention', 'true');

    const two = screen.getByRole('button', { name: 'Review bill: ₹1,700 in 2 bills, ₹200 due' });
    expect(Array.from(two.querySelectorAll('span')).map((n) => n.textContent)).toEqual(['₹!', '₹200 due', '₹1,700 · ₹200 due · 2 bills']);

    const types = Array.from(document.querySelectorAll('[data-bill-type]')).map((n) => [n.getAttribute('title'), ...Array.from(n.children).map((c) => c.textContent)]);
    expect(types).toEqual([
      ['First consultation', 'First', 'First consultation'],
      ['Review', 'Review', 'Review'],
      ['Procedure', 'Procedure', 'Procedure'],
      ['Review', 'Review', 'Review'],
      ['Review', 'Review', 'Review'],
    ]);
    expect(confirmed().getByRole('button', { name: 'Meera Shah, 09:00-09:15, Confirmed' })).toHaveTextContent('34y');
  });

  it('keeps the time range, full name and a named status on every row', async () => {
    renderDay([
      row('a1', '09:00-09:15', 'Venkata Subramanian', { tokenNumber: 5, billType: 'FIRST_CONSULTATION', billing: bill('DUE', 1700, 0, true) }),
      row('a2', '09:15-09:30', 'Priya Nair', { status: 'IN_PROGRESS', billType: 'REVIEW', billing: bill('PAID', 500, 500, false) }),
    ]);
    const first = await screen.findByRole('button', { name: 'Token 5, Venkata Subramanian, 09:00-09:15, Confirmed' });
    expect(first).toHaveAttribute('title', 'Token 5, Venkata Subramanian, 09:00-09:15, Confirmed');
    expect(first.querySelector('[data-appointment-time]')).toHaveTextContent('09:00-09:15');
    expect(first.querySelector('[data-patient-name]')).toHaveTextContent('Venkata Subramanian');
    expect(first.querySelector('[data-bill-type]')).toHaveAttribute('title', 'First consultation');
    expect(first.querySelector('[data-appointment-status]')).toHaveAttribute('title', 'Confirmed');
    expect(first.querySelector('[data-appointment-status]')).toHaveTextContent('Confirmed');
    const second = screen.getByRole('button', { name: 'Priya Nair, 09:15-09:30, In consultation' });
    expect(second.querySelector('[data-appointment-status]')).toHaveAttribute('title', 'In consultation');
    expect(second.querySelector('[data-appointment-time]')).toHaveTextContent('09:15-09:30');
  });

  it('records a payment from the row and shows Paid after the schedule reloads', async () => {
    renderDay([row('a2', '09:15-09:30', 'Ravi Kumar', { billType: 'REVIEW', billing: bill('DUE', 500, 300, true) })]);
    api.getInvoiceById.mockResolvedValue({
      id: 'cinv1', invoiceNo: 'INV-1', total: 500, received: 300, balance: 200,
      items: [{ id: 'i1', name: 'Review consultation', qty: 1, total: 500 }],
      payments: [{ id: 'pay1', amount: 300, mode: 'CASH', createdAt: '2099-01-01T04:00:00.000Z' }],
    });
    api.processPayment.mockResolvedValue({ id: 'pay2' });

    fireEvent.click(await screen.findByRole('button', { name: 'Review bill: ₹500, ₹200 due' }));
    const dialog = await screen.findByRole('dialog', { name: 'Bill for Ravi Kumar' });
    expect(await within(dialog).findByText('Review consultation')).toBeInTheDocument();
    expect(within(dialog).getByRole('region', { name: 'Bill INV-1' })).toHaveTextContent('Total₹500Received₹300Due₹200');
    expect(within(dialog).getByRole('textbox', { name: 'Amount received' })).toHaveValue('200');

    api.getDoctorSchedule.mockResolvedValue({ appointments: [row('a2', '09:15-09:30', 'Ravi Kumar', { billType: 'REVIEW', billing: bill('PAID', 500, 500, false) })], billingAccess: ALL });
    api.getInvoiceById.mockResolvedValue({
      id: 'cinv1', invoiceNo: 'INV-1', total: 500, received: 500, balance: 0,
      items: [{ id: 'i1', name: 'Review consultation', qty: 1, total: 500 }],
      payments: [],
    });
    fireEvent.click(within(dialog).getByRole('radio', { name: 'UPI' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Record ₹200 payment' }));

    await waitFor(() => expect(api.processPayment).toHaveBeenCalledWith({ invoiceId: 'cinv1', amount: 200, method: 'UPI' }));
    expect(stableToast).toHaveBeenCalledWith({ variant: 'success', title: '₹200 UPI recorded on INV-1' });
    await waitFor(() => expect(within(dialog).getByRole('region', { name: 'Bill INV-1' })).toHaveTextContent('Paid'));
    expect(within(dialog).queryByRole('button', { name: /Record/ })).toBeNull();
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(await screen.findByRole('button', { name: 'Review bill: ₹500, paid' })).toBeInTheDocument();
  });

  it('dates a catch-up payment to the day the money was received, and refuses a future day', async () => {
    renderDay([row('a2', '09:15-09:30', 'Ravi Kumar', { billType: 'REVIEW', billing: bill('DUE', 500, 300, true) })]);
    api.getInvoiceById.mockResolvedValue({
      id: 'cinv1', invoiceNo: 'INV-1', total: 500, received: 300, balance: 200,
      items: [{ id: 'i1', name: 'Review consultation', qty: 1, total: 500 }],
      payments: [],
    });
    api.processPayment.mockResolvedValue({ id: 'pay2' });
    const today = clinicToday();
    const twoDaysAgo = addDays(today, -2);

    fireEvent.click(await screen.findByRole('button', { name: 'Review bill: ₹500, ₹200 due' }));
    const dialog = await screen.findByRole('dialog', { name: 'Bill for Ravi Kumar' });
    expect(await within(dialog).findByText(/Received today/)).toBeInTheDocument();
    expect(within(dialog).queryByLabelText('Received on')).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Change the day the money was received' }));
    const day = within(dialog).getByLabelText('Received on');
    expect(day).toHaveAttribute('max', today);
    expect(day).toHaveAttribute('min', addDays(today, -30));

    fireEvent.change(day, { target: { value: addDays(today, 1) } });
    expect(within(dialog).getByText(/Choose a day from/)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Record ₹200 payment' })).toBeDisabled();

    fireEvent.change(day, { target: { value: twoDaysAgo } });
    expect(within(dialog).getByText(/Reports count this payment on/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Record ₹200 payment' }));
    await waitFor(() => expect(api.processPayment).toHaveBeenCalledWith({ invoiceId: 'cinv1', amount: 200, method: 'CASH', receivedOn: twoDaysAgo }));
  });

  describe('across midnight', () => {
    const NOT_THE_DATE = ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'setImmediate', 'clearImmediate', 'queueMicrotask', 'nextTick', 'requestAnimationFrame', 'cancelAnimationFrame', 'performance'] as const;
    const PAST_MIDNIGHT = new Date('2026-11-26T18:35:00.000Z');

    beforeEach(() => jest.useFakeTimers({ now: new Date('2026-11-26T18:25:00.000Z'), doNotFake: [...NOT_THE_DATE] }));
    afterEach(() => jest.useRealTimers());

    async function openPayDialog() {
      renderDay([row('a2', '09:15-09:30', 'Ravi Kumar', { billType: 'REVIEW', billing: bill('DUE', 500, 300, true) })]);
      api.getInvoiceById.mockResolvedValue({ id: 'cinv1', invoiceNo: 'INV-1', total: 500, received: 300, balance: 200, items: [{ id: 'i1', name: 'Review consultation', qty: 1, total: 500 }], payments: [] });
      api.processPayment.mockResolvedValue({ id: 'pay2' });
      fireEvent.click(await screen.findByRole('button', { name: 'Review bill: ₹500, ₹200 due' }));
      return screen.findByRole('dialog', { name: 'Bill for Ravi Kumar' });
    }

    it('sends no Received on for a payment whose day was never chosen', async () => {
      const dialog = await openPayDialog();
      expect(await within(dialog).findByText(/Received today/)).toBeInTheDocument();
      jest.setSystemTime(PAST_MIDNIGHT);
      fireEvent.click(within(dialog).getByRole('button', { name: 'Record ₹200 payment' }));
      await waitFor(() => expect(api.processPayment).toHaveBeenCalled());
      expect(api.processPayment.mock.calls[0][0]).toEqual({ invoiceId: 'cinv1', amount: 200, method: 'CASH' });
    });

    it('sends the day staff chose when submitted after midnight', async () => {
      const dialog = await openPayDialog();
      fireEvent.click(await within(dialog).findByRole('button', { name: 'Change the day the money was received' }));
      fireEvent.change(within(dialog).getByLabelText('Received on'), { target: { value: '2026-11-25' } });
      jest.setSystemTime(PAST_MIDNIGHT);
      fireEvent.click(within(dialog).getByRole('button', { name: 'Record ₹200 payment' }));
      await waitFor(() => expect(api.processPayment).toHaveBeenCalled());
      expect(api.processPayment.mock.calls[0][0]).toEqual({ invoiceId: 'cinv1', amount: 200, method: 'CASH', receivedOn: '2026-11-25' });
    });

    it('sends no Received on when a new bill is paid after midnight without choosing a day', async () => {
      renderDay([row('a3', '09:30-09:45', 'Lakshmi Devi', { billType: 'PROCEDURE', visitType: 'PROCEDURE', notes: 'Chemical peel', visit: { id: 'v3', status: 'COMPLETED' }, billing: bill('NOT_BILLED', 0, 0, true) })]);
      api.createInvoice.mockResolvedValue({ id: 'cinv9', invoiceNo: 'INV-9' });
      api.processPayment.mockResolvedValue({ id: 'pay9' });
      fireEvent.click(await screen.findByRole('button', { name: 'Procedure bill: not billed yet, visit finished' }));
      const dialog = await screen.findByRole('dialog', { name: 'Bill for Lakshmi Devi' });
      fireEvent.change(within(dialog).getByRole('textbox', { name: 'Fee' }), { target: { value: '2500' } });
      fireEvent.change(within(dialog).getByRole('textbox', { name: 'Paid now' }), { target: { value: '1000' } });
      expect(within(dialog).getByText(/Received today/)).toBeInTheDocument();
      jest.setSystemTime(PAST_MIDNIGHT);
      fireEvent.click(within(dialog).getByRole('button', { name: 'Create bill and record ₹1,000' }));
      await waitFor(() => expect(api.processPayment).toHaveBeenCalled());
      expect(api.processPayment.mock.calls[0][0]).toEqual({ invoiceId: 'cinv9', amount: 1000, method: 'CASH' });
    });
  });

  it('creates a bill for the appointment, prefilled from its bill type, and takes the payment with it', async () => {
    renderDay([row('a3', '09:30-09:45', 'Lakshmi Devi', { billType: 'PROCEDURE', visitType: 'PROCEDURE', notes: 'Chemical peel', visit: { id: 'v3', status: 'COMPLETED' }, billing: bill('NOT_BILLED', 0, 0, true) })]);
    api.createInvoice.mockResolvedValue({ id: 'cinv9', invoiceNo: 'INV-9' });
    api.processPayment.mockResolvedValue({ id: 'pay9' });

    fireEvent.click(await screen.findByRole('button', { name: 'Procedure bill: not billed yet, visit finished' }));
    const dialog = await screen.findByRole('dialog', { name: 'Bill for Lakshmi Devi' });
    expect(within(dialog).getByRole('textbox', { name: 'Bill line' })).toHaveValue('Procedure: Chemical peel');
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Fee' }), { target: { value: '2,500' } });
    expect(within(dialog).getByRole('textbox', { name: 'Paid now' })).toHaveValue('2,500');
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Paid now' }), { target: { value: '1000' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create bill and record ₹1,000' }));

    await waitFor(() => expect(api.processPayment).toHaveBeenCalledWith({ invoiceId: 'cinv9', amount: 1000, method: 'CASH' }));
    expect(api.createInvoice).toHaveBeenCalledWith({
      patientId: 'p-a3',
      appointmentId: 'a3',
      visitId: 'v3',
      items: [{ name: 'Procedure: Chemical peel', description: 'Procedure: Chemical peel', quantity: 1, unitPrice: 2500, gstRate: 0, discount: 0 }],
    });
    expect(stableToast).toHaveBeenCalledWith({ variant: 'success', title: 'Bill INV-9 created and ₹1,000 Cash recorded' });
  });

  it('takes a cheque at the desk with its number, and lists a bank transfer by name with its reference', async () => {
    renderDay([row('a2', '09:15-09:30', 'Ravi Kumar', { billType: 'REVIEW', billing: bill('DUE', 500, 300, true) })]);
    api.getInvoiceById.mockResolvedValue({
      id: 'cinv1', invoiceNo: 'INV-1', total: 500, received: 300, balance: 200,
      items: [{ id: 'i1', name: 'Review consultation', qty: 1, total: 500 }],
      payments: [{ id: 'pay1', amount: 300, mode: 'NET_BANKING', reference: 'UTR 4521', createdAt: '2099-01-01T04:00:00.000Z' }],
    });
    api.processPayment.mockResolvedValue({ id: 'pay2' });

    fireEvent.click(await screen.findByRole('button', { name: 'Review bill: ₹500, ₹200 due' }));
    const dialog = await screen.findByRole('dialog', { name: 'Bill for Ravi Kumar' });
    expect(await within(dialog).findByRole('list', { name: 'Payments on INV-1' })).toHaveTextContent('₹300 Net banking / NEFT · UTR 4521 · 01 Jan 2099, 09:30 am');
    const modes = within(dialog).getByRole('radiogroup', { name: 'Payment mode' });
    expect(within(modes).getAllByRole('radio').map((r) => r.textContent)).toEqual(['Cash', 'UPI', 'Card', 'Net banking / NEFT', 'Cheque']);
    expect(within(dialog).queryByRole('textbox', { name: /reference|number/i })).toBeNull();

    fireEvent.click(within(modes).getByRole('radio', { name: 'Cheque' }));
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Cheque number (optional)' }), { target: { value: ' 004512 ' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Record ₹200 payment' }));

    await waitFor(() => expect(api.processPayment).toHaveBeenCalledWith({ invoiceId: 'cinv1', amount: 200, method: 'CHEQUE', reference: '004512' }));
    expect(stableToast).toHaveBeenCalledWith({ variant: 'success', title: '₹200 Cheque recorded on INV-1' });
  });

  it('creates a bill paid by bank transfer without a reference', async () => {
    renderDay([row('a3', '09:30-09:45', 'Lakshmi Devi', { billType: 'PROCEDURE', visitType: 'PROCEDURE', notes: 'Chemical peel', billing: bill('NOT_BILLED', 0, 0, true) })]);
    api.createInvoice.mockResolvedValue({ id: 'cinv9', invoiceNo: 'INV-9' });
    api.processPayment.mockResolvedValue({ id: 'pay9' });

    fireEvent.click(await screen.findByRole('button', { name: 'Procedure bill: not billed yet, visit finished' }));
    const dialog = await screen.findByRole('dialog', { name: 'Bill for Lakshmi Devi' });
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Fee' }), { target: { value: '2500' } });
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Net banking / NEFT' }));
    expect(within(dialog).getByRole('textbox', { name: 'Bank reference / UTR (optional)' })).toHaveValue('');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create bill and record ₹2,500' }));

    await waitFor(() => expect(api.processPayment).toHaveBeenCalledWith({ invoiceId: 'cinv9', amount: 2500, method: 'NET_BANKING' }));
    expect(stableToast).toHaveBeenCalledWith({ variant: 'success', title: 'Bill INV-9 created and ₹2,500 Net banking / NEFT recorded' });
  });

  it('starts the fee from the fee list, names where it came from, and bills the amount the desk changed it to', async () => {
    renderDay([row('a2', '09:15-09:30', 'Ravi Kumar', { status: 'COMPLETED', billType: 'REVIEW', fee: 390, billing: bill('NOT_BILLED', 0, 0, false) })]);
    api.createInvoice.mockResolvedValue({ id: 'cinv7', invoiceNo: 'INV-7' });

    fireEvent.click(await screen.findByRole('button', { name: 'Review bill: not billed yet' }));
    const dialog = await screen.findByRole('dialog', { name: 'Bill for Ravi Kumar' });
    const fee = within(dialog).getByRole('textbox', { name: 'Fee' });
    expect([(fee as HTMLInputElement).value, within(dialog).getByRole('textbox', { name: 'Paid now' }).getAttribute('value')]).toEqual(['390', '390']);
    expect(within(dialog).getByTestId('fee-source')).toHaveTextContent('From fee list: Review ₹390');
    expect(fee).toHaveAccessibleDescription('From fee list: Review ₹390');

    fireEvent.change(fee, { target: { value: '450' } });
    expect(within(dialog).getByTestId('fee-source')).toHaveTextContent('Fee list: Review ₹390, changed for this bill. Use ₹390');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Use ₹390' }));
    expect(fee).toHaveValue('390');
    expect(within(dialog).getByTestId('fee-source')).toHaveTextContent('From fee list: Review ₹390');

    fireEvent.change(fee, { target: { value: '450' } });
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Paid now' }), { target: { value: '0' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create bill' }));
    await waitFor(() => expect(api.createInvoice).toHaveBeenCalledWith({
      patientId: 'p-a2',
      appointmentId: 'a2',
      items: [{ name: 'Review consultation', description: 'Review consultation', quantity: 1, unitPrice: 450, gstRate: 0, discount: 0 }],
    }));
    expect(api.processPayment).not.toHaveBeenCalled();
    expect(stableToast).toHaveBeenCalledWith({ variant: 'success', title: 'Bill INV-7 created' });
  });

  it('creates a bill at no charge for a courtesy visit, with nothing taken and no payment call', async () => {
    renderDay([row('a2', '09:15-09:30', 'Ravi Kumar', { status: 'COMPLETED', billType: 'REVIEW', fee: 800, billing: bill('NOT_BILLED', 0, 0, true) })]);
    api.createInvoice.mockResolvedValue({ id: 'cinv0', invoiceNo: 'INV-0' });

    fireEvent.click(await screen.findByRole('button', { name: 'Review bill: not billed yet, visit finished' }));
    const dialog = await screen.findByRole('dialog', { name: 'Bill for Ravi Kumar' });
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Fee' }), { target: { value: '0' } });
    expect(within(dialog).getByRole('textbox', { name: 'Paid now' })).toHaveValue('0');
    expect(within(dialog).queryByText(/above 0/)).toBeNull();
    expect(within(dialog).queryByRole('radiogroup', { name: 'Payment mode' })).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create bill' }));

    await waitFor(() => expect(api.createInvoice).toHaveBeenCalledWith({
      patientId: 'p-a2',
      appointmentId: 'a2',
      items: [{ name: 'Review consultation', description: 'Review consultation', quantity: 1, unitPrice: 0, gstRate: 0, discount: 0 }],
    }));
    expect(api.processPayment).not.toHaveBeenCalled();
    expect(stableToast).toHaveBeenCalledWith({ variant: 'success', title: 'Bill INV-0 created' });
  });

  it('refuses a payment against a bill at no charge without calling the server', async () => {
    renderDay([row('a2', '09:15-09:30', 'Ravi Kumar', { status: 'COMPLETED', billType: 'REVIEW', fee: 800, billing: bill('NOT_BILLED', 0, 0, true) })]);
    fireEvent.click(await screen.findByRole('button', { name: 'Review bill: not billed yet, visit finished' }));
    const dialog = await screen.findByRole('dialog', { name: 'Bill for Ravi Kumar' });
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Fee' }), { target: { value: '0' } });
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Paid now' }), { target: { value: '100' } });
    expect(within(dialog).getByText('A bill at no charge takes no payment. Set Paid now to 0.')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Create bill' })).toBeDisabled();
    expect(api.createInvoice).not.toHaveBeenCalled();
    expect(api.processPayment).not.toHaveBeenCalled();
  });

  it('shows a bill at no charge on the row and reopens it with nothing due and no way to take payment', async () => {
    const free = { state: 'PAID', total: 0, received: 0, due: 0, attention: false, invoices: [{ id: 'cinv0', invoiceNo: 'INV-0', total: 0, received: 0, due: 0 }] };
    renderDay([row('a2', '09:15-09:30', 'Ravi Kumar', { status: 'COMPLETED', billType: 'REVIEW', billing: free })]);
    api.getInvoiceById.mockResolvedValue({
      id: 'cinv0', invoiceNo: 'INV-0', total: 0, received: 0, balance: 0,
      items: [{ id: 'i0', name: 'Review consultation', qty: 1, total: 0 }],
      payments: [],
    });

    const chip = await screen.findByRole('button', { name: 'Review bill: ₹0, no charge' });
    expect(within(chip).getByText('₹0 · No charge')).toBeInTheDocument();
    expect(chip).not.toHaveAttribute('data-attention');
    expect(screen.queryByText('Not billed')).toBeNull();

    fireEvent.click(chip);
    const dialog = await screen.findByRole('dialog', { name: 'Bill for Ravi Kumar' });
    const section = await within(dialog).findByRole('region', { name: 'Bill INV-0' });
    expect(section).toHaveTextContent('No charge');
    expect(section).not.toHaveTextContent('Paid');
    expect(section).toHaveTextContent('Total₹0Received₹0Due₹0');
    expect(within(dialog).queryByRole('textbox', { name: 'Amount received' })).toBeNull();
    expect(within(dialog).queryByRole('button', { name: /Record/ })).toBeNull();
  });

  it('leaves the fee empty and says so when the bill type has no fee, and only offers the fee list to a user who may edit it', async () => {
    const lakshmi = row('a3', '09:30-09:45', 'Lakshmi Devi', { status: 'COMPLETED', billType: 'PROCEDURE', visitType: 'PROCEDURE', fee: null, billing: bill('NOT_BILLED', 0, 0, false) });
    renderDay([lakshmi]);
    fireEvent.click(await screen.findByRole('button', { name: 'Procedure bill: not billed yet' }));
    let dialog = await screen.findByRole('dialog', { name: 'Bill for Lakshmi Devi' });
    expect(within(dialog).getByRole('textbox', { name: 'Fee' })).toHaveValue('');
    expect(within(dialog).getByTestId('fee-source')).toHaveTextContent(/^No fee set for Procedure\.$/);
    expect(within(dialog).queryByRole('link', { name: 'Set fees' })).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Create bill' })).toBeDisabled();
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    document.body.innerHTML = '';
    renderDay([lakshmi], { ...ALL, editFees: true });
    fireEvent.click(await screen.findByRole('button', { name: 'Procedure bill: not billed yet' }));
    dialog = await screen.findByRole('dialog', { name: 'Bill for Lakshmi Devi' });
    expect(within(dialog).getByTestId('fee-source')).toHaveTextContent('No fee set for Procedure. Set fees');
    expect(within(dialog).getByRole('link', { name: 'Set fees' })).toHaveAttribute('href', '/dashboard/fees');
  });

  it('refuses a payment above what is due without calling the server', async () => {
    renderDay([row('a2', '09:15-09:30', 'Ravi Kumar', { billType: 'REVIEW', billing: bill('DUE', 500, 300, true) })]);
    api.getInvoiceById.mockResolvedValue({ id: 'cinv1', invoiceNo: 'INV-1', total: 500, received: 300, balance: 200, items: [], payments: [] });
    fireEvent.click(await screen.findByRole('button', { name: 'Review bill: ₹500, ₹200 due' }));
    const dialog = await screen.findByRole('dialog');
    const amount = await within(dialog).findByRole('textbox', { name: 'Amount received' });
    fireEvent.change(amount, { target: { value: '250' } });
    expect(within(dialog).getByText('Enter an amount above 0 and up to the ₹200 due.')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Record payment' })).toBeDisabled();
    expect(api.processPayment).not.toHaveBeenCalled();
  });

  it('shows the server’s refusal and the bill as it now stands when the payment was already taken elsewhere', async () => {
    renderDay([row('a2', '09:15-09:30', 'Ravi Kumar', { billType: 'REVIEW', billing: bill('DUE', 500, 300, true) })]);
    api.getInvoiceById.mockResolvedValue({ id: 'cinv1', invoiceNo: 'INV-1', total: 500, received: 300, balance: 200, items: [], payments: [] });
    fireEvent.click(await screen.findByRole('button', { name: 'Review bill: ₹500, ₹200 due' }));
    const dialog = await screen.findByRole('dialog', { name: 'Bill for Ravi Kumar' });
    await within(dialog).findByRole('textbox', { name: 'Amount received' });

    api.processPayment.mockRejectedValue({ status: 400, body: { message: 'Bill INV-1 is already paid in full, so ₹200 cannot be recorded.' } });
    api.getInvoiceById.mockResolvedValue({ id: 'cinv1', invoiceNo: 'INV-1', total: 500, received: 500, balance: 0, items: [], payments: [] });
    api.getDoctorSchedule.mockResolvedValue({ appointments: [row('a2', '09:15-09:30', 'Ravi Kumar', { billType: 'REVIEW', billing: bill('PAID', 500, 500, false) })], billingAccess: ALL });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Record ₹200 payment' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Bill INV-1 is already paid in full, so ₹200 cannot be recorded. Nothing was saved.');
    await waitFor(() => expect(within(dialog).getByRole('region', { name: 'Bill INV-1' })).toHaveTextContent('Total₹500Received₹500Due₹0'));
    expect(within(dialog).queryByRole('button', { name: /Record/ })).toBeNull();
    expect(stableToast).not.toHaveBeenCalled();
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(await screen.findByRole('button', { name: 'Review bill: ₹500, paid' })).toBeInTheDocument();
  });

  it('shows the bill type but no money to a viewer who cannot read bills', async () => {
    renderDay([row('a1', '09:00-09:15', 'Meera Shah', { billType: 'FIRST_CONSULTATION' })], { read: false, createBill: false, takePayment: false, editFees: false });
    await screen.findByRole('button', { name: 'Meera Shah, 09:00-09:15, Confirmed' });
    expect(document.querySelector('[data-bill-type]')).toHaveAttribute('title', 'First consultation');
    expect(document.querySelector('[data-appointment-billing]')).toBeNull();
  });
});
