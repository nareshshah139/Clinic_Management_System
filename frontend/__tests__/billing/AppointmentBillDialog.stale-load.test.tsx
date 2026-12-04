import React from 'react';
import { act, render, screen, within } from '@testing-library/react';
import { AppointmentBillDialog } from '@/components/appointments/AppointmentBillDialog';
import { apiClient } from '@/lib/api';
import type { AppointmentInSlot } from '@/lib/types';

jest.mock('@/hooks/use-toast', () => ({
  useToast: () => ({ toast: jest.fn() }),
}));

jest.mock('@/lib/api', () => ({
  apiClient: {
    getInvoiceById: jest.fn(),
    createInvoice: jest.fn(),
    processPayment: jest.fn(),
  },
}));

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
};

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const ACCESS = { read: true, createBill: true, takePayment: true, editFees: false };
const getInvoiceById = apiClient.getInvoiceById as jest.Mock;

function makeAppointment(
  id: string,
  patientName: string,
  invoices: Array<{ id: string; invoiceNo: string; total: number; received: number; due: number }>,
): AppointmentInSlot {
  const total = invoices.reduce((s, i) => s + i.total, 0);
  const received = invoices.reduce((s, i) => s + i.received, 0);
  const due = invoices.reduce((s, i) => s + i.due, 0);
  return {
    id,
    slot: '09:00-09:15',
    status: 'CONFIRMED',
    visitType: 'OPD',
    billType: 'FIRST_CONSULTATION',
    fee: 500,
    patient: { id: `p-${id}`, name: patientName, gender: 'F', dob: null, age: 34 },
    billing: {
      state: invoices.length === 0 ? 'NOT_BILLED' : due > 0 ? 'DUE' : 'PAID',
      total,
      received,
      due,
      attention: due > 0,
      invoices,
    },
  } as unknown as AppointmentInSlot;
}

const apptA = makeAppointment('appt-a', 'Meera Shah', [
  { id: 'inv-a', invoiceNo: 'INV-A', total: 500, received: 0, due: 500 },
]);
const apptB = makeAppointment('appt-b', 'Ravi Kumar', [
  { id: 'inv-b', invoiceNo: 'INV-B', total: 800, received: 0, due: 800 },
]);
const apptUnbilled = makeAppointment('appt-c', 'Priya Nair', []);

const invoiceADetail = {
  id: 'inv-a',
  invoiceNo: 'INV-A',
  total: 500,
  received: 0,
  balance: 500,
  items: [{ id: 'item-a', name: 'Meera consultation', qty: 1, total: 500 }],
  payments: [],
};

const invoiceBDetail = {
  id: 'inv-b',
  invoiceNo: 'INV-B',
  total: 800,
  received: 0,
  balance: 800,
  items: [{ id: 'item-b', name: 'Ravi consultation', qty: 1, total: 800 }],
  payments: [],
};

describe('AppointmentBillDialog stale invoice load guard', () => {
  beforeEach(() => {
    jest.resetAllMocks();
  });

  it('ignores a late invoice response from a previously opened appointment', async () => {
    const invA = deferred<typeof invoiceADetail>();
    const invB = deferred<typeof invoiceBDetail>();
    getInvoiceById.mockImplementation((id: string) => {
      if (id === 'inv-a') return invA.promise;
      if (id === 'inv-b') return invB.promise;
      throw new Error(`Unexpected invoice id ${id}`);
    });

    const { rerender } = render(
      <AppointmentBillDialog appointment={apptA} date="2099-01-01" access={ACCESS} onClose={() => {}} onChanged={() => {}} />,
    );
    expect(getInvoiceById).toHaveBeenCalledWith('inv-a');

    rerender(
      <AppointmentBillDialog appointment={apptB} date="2099-01-01" access={ACCESS} onClose={() => {}} onChanged={() => {}} />,
    );
    expect(getInvoiceById).toHaveBeenCalledWith('inv-b');

    await act(async () => {
      invB.resolve(invoiceBDetail);
      await invB.promise;
    });

    const dialog = screen.getByRole('dialog', { name: 'Bill for Ravi Kumar' });
    expect(within(dialog).getByRole('region', { name: 'Bill INV-B' })).toBeInTheDocument();

    await act(async () => {
      invA.resolve(invoiceADetail);
      await invA.promise;
    });

    expect(within(dialog).getByRole('region', { name: 'Bill INV-B' })).toBeInTheDocument();
    expect(within(dialog).queryByRole('region', { name: 'Bill INV-A' })).toBeNull();
    expect(within(dialog).queryByText('Meera consultation')).toBeNull();
  });

  it('ignores a late invoice response after switching to an unbilled appointment', async () => {
    const invA = deferred<typeof invoiceADetail>();
    getInvoiceById.mockReturnValue(invA.promise);

    const { rerender } = render(
      <AppointmentBillDialog appointment={apptA} date="2099-01-01" access={ACCESS} onClose={() => {}} onChanged={() => {}} />,
    );

    rerender(
      <AppointmentBillDialog appointment={apptUnbilled} date="2099-01-01" access={ACCESS} onClose={() => {}} onChanged={() => {}} />,
    );

    const dialog = screen.getByRole('dialog', { name: 'Bill for Priya Nair' });
    expect(within(dialog).getByRole('heading', { name: 'Create bill' })).toBeInTheDocument();

    await act(async () => {
      invA.resolve(invoiceADetail);
      await invA.promise;
    });

    expect(within(dialog).getByRole('heading', { name: 'Create bill' })).toBeInTheDocument();
    expect(within(dialog).queryByRole('region', { name: 'Bill INV-A' })).toBeNull();
  });

  it('ignores a late load error from a previously opened appointment', async () => {
    const invA = deferred<typeof invoiceADetail>();
    const invB = deferred<typeof invoiceBDetail>();
    getInvoiceById.mockImplementation((id: string) => {
      if (id === 'inv-a') return invA.promise;
      if (id === 'inv-b') return invB.promise;
      throw new Error(`Unexpected invoice id ${id}`);
    });

    const { rerender } = render(
      <AppointmentBillDialog appointment={apptA} date="2099-01-01" access={ACCESS} onClose={() => {}} onChanged={() => {}} />,
    );

    rerender(
      <AppointmentBillDialog appointment={apptB} date="2099-01-01" access={ACCESS} onClose={() => {}} onChanged={() => {}} />,
    );

    await act(async () => {
      invB.resolve(invoiceBDetail);
      await invB.promise;
    });

    await act(async () => {
      invA.reject(new Error('Network timeout for old appointment'));
      await invA.promise.catch(() => {});
    });

    const dialog = screen.getByRole('dialog', { name: 'Bill for Ravi Kumar' });
    expect(within(dialog).getByRole('region', { name: 'Bill INV-B' })).toBeInTheDocument();
    expect(within(dialog).queryByRole('alert')).toBeNull();
  });

  it('ignores a late response from before closing and reopening another appointment', async () => {
    const invA = deferred<typeof invoiceADetail>();
    const invB = deferred<typeof invoiceBDetail>();
    getInvoiceById.mockImplementation((id: string) => {
      if (id === 'inv-a') return invA.promise;
      if (id === 'inv-b') return invB.promise;
      throw new Error(`Unexpected invoice id ${id}`);
    });

    const { rerender } = render(
      <AppointmentBillDialog appointment={apptA} date="2099-01-01" access={ACCESS} onClose={() => {}} onChanged={() => {}} />,
    );

    rerender(
      <AppointmentBillDialog appointment={null} date="2099-01-01" access={ACCESS} onClose={() => {}} onChanged={() => {}} />,
    );

    rerender(
      <AppointmentBillDialog appointment={apptB} date="2099-01-01" access={ACCESS} onClose={() => {}} onChanged={() => {}} />,
    );

    await act(async () => {
      invB.resolve(invoiceBDetail);
      await invB.promise;
    });

    await act(async () => {
      invA.resolve(invoiceADetail);
      await invA.promise;
    });

    const dialog = screen.getByRole('dialog', { name: 'Bill for Ravi Kumar' });
    expect(within(dialog).getByRole('region', { name: 'Bill INV-B' })).toBeInTheDocument();
    expect(within(dialog).queryByRole('region', { name: 'Bill INV-A' })).toBeNull();
  });
});
