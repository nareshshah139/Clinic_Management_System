import { StrictMode } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import SalesBillPage from '@/app/dashboard/pharmacy/sales/bill/page';
import { billHref } from '@/components/pharmacy/sales/sales-bill-model';
import { apiClient } from '@/lib/api';

const mockToast = jest.fn();
const mockNav = { query: new URLSearchParams(), listeners: new Set<() => void>() };
const mockGo = jest.fn((href: string) => {
  mockNav.query = new URL(href, 'http://clinic.test').searchParams;
  mockNav.listeners.forEach((listener) => listener());
});
jest.mock('next/navigation', () => {
  const { useSyncExternalStore } = jest.requireActual('react');
  const subscribe = (listener: () => void) => {
    mockNav.listeners.add(listener);
    return () => mockNav.listeners.delete(listener);
  };
  return {
    useRouter: () => ({ push: mockGo, replace: mockGo }),
    useSearchParams: () => useSyncExternalStore(subscribe, () => mockNav.query),
  };
});
jest.mock('@/components/layout/dashboard-user-context', () => {
  const value = { user: { id: 'u1', role: 'PHARMACIST' }, loading: false };
  return { useDashboardUser: () => value, useOptionalDashboardUser: () => value };
});
jest.mock('@/lib/api', () => ({ apiClient: {
  get: jest.fn(), getPatients: jest.fn(), getPatient: jest.fn(), getUsers: jest.fn(),
  getPrescription: jest.fn(), post: jest.fn(), patch: jest.fn(), getPharmacyInvoicePrintData: jest.fn(),
} }));
jest.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: mockToast }) }));

const api = apiClient as jest.Mocked<typeof apiClient>;
const names = ['Itin 12 tablet', 'Nixiper 1 Creme Rinse Shampoo 150 Gm', 'Fucibet cream', 'Bilashine 40mg Tablet'];
const quantities = [14, 5, 20, 5];
const prescriptionVersion = '2026-10-05T10:00:00.000Z';
const patient = { id: 'patient-trina', name: 'Trina Ganguly', phone: '9000000000' };
const secondPatient = { id: 'patient-other', name: 'Synthetic Patient Two', phone: '9000000001' };
const doctor = { id: 'doctor-1', firstName: 'Test', lastName: 'Doctor' };
const drugs = names.map((name, index) => ({ id: `drug-${index}`, name, price: 100, gstRate: 5, manufacturerName: 'Test', packSizeLabel: '1', totalStock: 100 }));
const stock = names.map((drugName, index) => ({ drugName, prescriptionVersion, matchedDrug: drugs[index], stockStatus: index === 0 ? 'OUT_OF_STOCK' : 'IN_STOCK', totalNonExpiredStock: index === 0 ? 0 : 100, lowStock: false, nearExpiry: false, alternatives: [] }));
const entries = [patient, secondPatient].map((p, index) => ({
  prescriptionId: `rx-${index}`, visitId: `visit-${index}`, patient: p, doctor: { id: doctor.id, name: 'Test Doctor' },
  createdAt: new Date().toISOString(), pendingHours: 22, isOverTwoHours: true, linkedInvoiceIds: [], status: 'pending',
  medications: (index === 0 ? names : ['Unmatched cream']).map((drugName, i) => ({ drugName, prescribedQuantity: quantities[i], dispensedQuantity: 0, coverageStatus: 'not_started' })),
}));
let saved = false;

beforeEach(() => {
  jest.clearAllMocks(); sessionStorage.clear(); saved = false; mockNav.query = new URLSearchParams();
  Element.prototype.scrollIntoView = jest.fn();
  api.getPatients.mockResolvedValue({ data: [patient, secondPatient] } as any);
  api.getPatient.mockImplementation(async id => id === patient.id ? patient : secondPatient as any);
  api.getUsers.mockResolvedValue({ users: [doctor] } as any);
  api.getPrescription.mockImplementation(async id => ({
    id, updatedAt: prescriptionVersion, visit: { patient: id === 'rx-0' ? patient : secondPatient, doctor },
    items: (id === 'rx-0' ? names : ['Unmatched cream']).map((drugName, i) => ({ drugName, quantity: quantities[i] })),
  }) as any);
  api.get.mockImplementation(async (url, query: any) => {
    if (url === '/pharmacy/prescription-queue') return { data: saved ? entries.slice(1) : entries, pagination: { page: 1, limit: 20, total: saved ? 1 : 2, pages: 1 } };
    if (url.includes('/stock-check')) return { items: url.includes('rx-0') ? stock : [{ drugName: 'Unmatched cream', prescriptionVersion, matchedDrug: null, stockStatus: 'UNMATCHED', totalNonExpiredStock: 0, lowStock: true, alternatives: [] }] };
    if (url.startsWith('/drugs/')) return drugs.find(d => url === `/drugs/${d.id}`) || drugs;
    if (url === '/drugs') return { data: drugs };
    if (url === '/drugs/autocomplete') return drugs.filter(d => d.name.toLowerCase().includes(query.q.toLowerCase()));
    if (url.startsWith('/visits/')) return { patient, doctor, prescription: { id: 'rx-0' } };
    return {};
  });
  api.post.mockImplementation(async (url) => {
    if (url !== '/pharmacy/invoices/checkout') throw new Error('Expected atomic checkout');
    saved = true;
    return { id: 'invoice-1', invoiceNumber: 'PH-1', status: 'CONFIRMED' } as any;
  });
  api.getPharmacyInvoicePrintData.mockResolvedValue({ id: 'invoice-1', invoiceNumber: 'PH-1' } as any);
});

const openBillFor = (name = patient.name) => {
  const entry = entries.find((candidate) => candidate.patient.name === name)!;
  act(() => mockGo(billHref({ prefill: { patientId: entry.patient.id, prescriptionId: entry.prescriptionId, doctorId: entry.doctor.id, visitId: entry.visitId } })));
};

async function loadPatient(name = patient.name) {
  openBillFor(name);
  await screen.findByRole('heading', { name: 'Linked Prescription' });
}

it('Bill from the Counter opens a focused bill with all four prescribed quantities and flags unavailable stock', async () => {
  render(<SalesBillPage />);
  await loadPatient();
  for (const name of names) expect(await screen.findByRole('heading', { name, level: 4 })).toBeInTheDocument();
  expect(screen.getByText('Out of stock')).toBeInTheDocument();
  const bill = screen.getByRole('region', { name: 'Prescription bill' });
  await waitFor(() => expect(bill).toHaveFocus());
  expect(api.get).not.toHaveBeenCalledWith('/visits/visit-0');
  for (const [i, name] of names.entries()) expect(within(screen.getByRole('heading', { name, level: 4 }).closest('[data-invoice-item]') as HTMLElement).getByLabelText('Quantity')).toHaveValue(quantities[i]);
});

it('retains an unmatched item, allows removal, and does not retain another patient’s medicines', async () => {
  render(<SalesBillPage />);
  await loadPatient();
  await screen.findByRole('heading', { name: names[0], level: 4 });
  await loadPatient(secondPatient.name);
  await screen.findByRole('heading', { name: 'Unmatched cream', level: 4 });
  expect(screen.queryByRole('heading', { name: names[0], level: 4 })).not.toBeInTheDocument();
  const item = screen.getByRole('heading', { name: 'Unmatched cream', level: 4 }).closest('[data-invoice-item]') as HTMLElement;
  expect(within(item).getByText('No match')).toBeInTheDocument();
  fireEvent.click(within(item).getByRole('button', { name: 'Remove Unmatched cream' }));
  expect(screen.queryByRole('heading', { name: 'Unmatched cream', level: 4 })).not.toBeInTheDocument();
});

it('loads inside StrictMode when effects are mounted again', async () => {
  render(<StrictMode><SalesBillPage /></StrictMode>);
  await loadPatient();
  expect(await screen.findByRole('heading', { name: names[0], level: 4 })).toBeInTheDocument();
  expect(screen.queryByText('Loading prescription data...')).not.toBeInTheDocument();
});

it('uses the inventory-matched ID even when search returns another medicine first', async () => {
  const get = api.get.getMockImplementation()!;
  api.get.mockImplementation(async (url, query) => url === '/drugs/autocomplete' ? [{ ...drugs[0], id: 'wrong-drug', name: 'Wrong medicine' }, ...drugs] as any : get(url, query));
  render(<SalesBillPage />);
  await loadPatient();
  expect(await screen.findByRole('heading', { name: names[0], level: 4 })).toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'Wrong medicine' })).not.toBeInTheDocument();
  expect(api.get).toHaveBeenCalledWith('/drugs/drug-0');
});

it('fills the stock check billing quantity when an older prescription omitted explicit quantities', async () => {
  const original = api.getPrescription.getMockImplementation()!;
  api.getPrescription.mockImplementation(async id => ({ ...await original(id) as any, items: names.map(drugName => ({ drugName, frequency: 'TWICE_DAILY', duration: 7, durationUnit: 'DAYS' })) }));
  const get = api.get.getMockImplementation()!;
  const review = { reason: 'pack_item', message: 'Sold per bottle. Filled 1; confirm how many the course needs.' };
  api.get.mockImplementation(async (url, query) => url.endsWith('/stock-check') ? { items: stock.map((item, index) => ({
    ...item, prescribedQuantity: 14,
    billingQuantity: index === 3 ? { quantity: 1, unit: 'BOTTLES', review } : { quantity: 2, unit: 'STRIPS', review: null },
  })) } as any : get(url, query));
  render(<SalesBillPage />);
  await loadPatient();
  await screen.findByRole('heading', { name: names[0], level: 4 });
  expect(screen.getAllByLabelText('Quantity').map(input => (input as HTMLInputElement).value)).toEqual(['2', '2', '2', '1']);
  expect(within(screen.getByRole('heading', { name: names[3], level: 4 }).closest('[data-invoice-item]') as HTMLElement).getByText(review.message).closest('[role="status"]')).not.toBeNull();
  expect(within(screen.getByRole('heading', { name: names[0], level: 4 }).closest('[data-invoice-item]') as HTMLElement).queryByText(review.message)).not.toBeInTheDocument();
});

it('bills only what a partly billed prescription still owes and leaves supplied lines off the bill', async () => {
  const get = api.get.getMockImplementation()!;
  const owed = [1, 0, 0, 5];
  api.get.mockImplementation(async (url, query) => url.endsWith('/stock-check') ? { items: stock.map((item, index) => ({
    ...item, billingQuantity: { quantity: owed[index], unit: 'STRIPS', review: null },
  })) } as any : get(url, query));
  render(<SalesBillPage />);
  await loadPatient();
  const row = async (name: string) => (await screen.findByRole('heading', { name, level: 4 })).closest('[data-invoice-item]') as HTMLElement;
  expect(within(await row(names[0])).getByLabelText('Quantity')).toHaveValue(1);
  expect(within(await row(names[3])).getByLabelText('Quantity')).toHaveValue(5);
  expect(screen.queryByRole('heading', { name: names[1], level: 4 })).not.toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: names[2], level: 4 })).not.toBeInTheDocument();
  expect(screen.getByText('· 2 lines already supplied')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Print Preview' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Confirm Invoice' }));
  await waitFor(() => expect(api.post).toHaveBeenCalledWith('/pharmacy/invoices/checkout', expect.objectContaining({
    prescriptionId: 'rx-0',
    items: [expect.objectContaining({ drugId: 'drug-0', quantity: 1 }), expect.objectContaining({ drugId: 'drug-3', quantity: 5 })],
  })));
});

it('retrying an inventory failure preserves removed lines and reviewed quantities', async () => {
  const get = api.get.getMockImplementation()!;
  let fail = true;
  api.get.mockImplementation(async (url, query) => {
    if (url === '/drugs/drug-0' && fail) throw new Error('Product read failed');
    return get(url, query);
  });
  render(<SalesBillPage />);
  await loadPatient();
  await screen.findByRole('heading', { name: names[0], level: 4 });
  fireEvent.click(screen.getByRole('button', { name: `Remove ${names[2]}` }));
  const item = screen.getByRole('heading', { name: names[1], level: 4 }).closest('[data-invoice-item]') as HTMLElement;
  fireEvent.change(within(item).getByLabelText('Quantity'), { target: { value: '2' } });
  fail = false;
  fireEvent.click(screen.getByRole('button', { name: 'Retry loading prescription' }));
  await waitFor(() => expect(screen.queryByText('Inventory check failed')).not.toBeInTheDocument());
  expect(screen.queryByRole('heading', { name: names[2], level: 4 })).not.toBeInTheDocument();
  expect(within(item).getByLabelText('Quantity')).toHaveValue(2);
});

it('keeps every line when an inventory lookup fails and exposes a retry', async () => {
  const get = api.get.getMockImplementation()!;
  api.get.mockImplementation(async (url, query) => {
    if (url.endsWith('/stock-check')) throw new Error('Inventory unavailable');
    return get(url, query);
  });
  render(<SalesBillPage />);
  await loadPatient();
  for (const name of names) expect(await screen.findByRole('heading', { name, level: 4 })).toBeInTheDocument();
  expect(screen.getAllByText('Inventory check failed')).toHaveLength(4);
  expect(within(screen.getByRole('region', { name: 'Prescription bill' })).getByRole('alert')).toHaveTextContent('inventory details could not be checked');
  expect(screen.getByRole('button', { name: 'Retry loading prescription' })).toBeEnabled();
  fireEvent.click(screen.getByRole('button', { name: 'Print Preview' }));
  expect(api.post).not.toHaveBeenCalled();
  expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Medicine needs review' }));
});

it('offers a labelled alternative on an out-of-stock line and keeps the in-stock lines on the icon', async () => {
  render(<SalesBillPage />);
  await loadPatient();
  const unavailable = (await screen.findByRole('heading', { name: names[0], level: 4 })).closest('[data-invoice-item]') as HTMLElement;
  const stocked = screen.getByRole('heading', { name: names[2], level: 4 }).closest('[data-invoice-item]') as HTMLElement;
  expect(within(unavailable).getByText('Out of stock')).toBeInTheDocument();
  expect(within(unavailable).getByRole('button', { name: `Choose alternative for ${names[0]}` })).toHaveTextContent('Choose alternative');
  expect(within(stocked).queryByRole('button', { name: /choose alternative/i })).not.toBeInTheDocument();
  expect(within(stocked).getByRole('button', { name: `Substitute ${names[2]}` })).toHaveAttribute('title', 'Choose an alternative');
});

it('replaces an out-of-stock line with the alternative the pharmacist picks, at the prescribed quantity', async () => {
  const folirich = { id: 'drug-folirich', name: 'Folirich hair serum', price: 100, gstRate: 18, manufacturerName: 'Test', packSizeLabel: '1', totalStock: 100 };
  const get = api.get.getMockImplementation()!;
  api.get.mockImplementation(async (url, query: any) => url === '/drugs/autocomplete' ? [folirich] : get(url, query));
  render(<SalesBillPage />);
  await loadPatient();
  const heading = await screen.findByRole('heading', { name: names[0], level: 4 });
  const item = heading.closest('[data-invoice-item]') as HTMLElement;
  expect(within(item).getByLabelText('Quantity')).toHaveValue(quantities[0]);
  fireEvent.click(within(item).getByRole('button', { name: `Choose alternative for ${names[0]}` }));
  expect(screen.getByText(`Choose a replacement for ${names[0]}.`, { exact: false })).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Search Drugs'), { target: { value: 'Folirich' } });
  const result = (await screen.findByRole('heading', { name: folirich.name, level: 4 })).closest('[role="button"]') as HTMLElement;
  fireEvent.click(within(result).getByRole('button', { name: 'Add' }));
  expect(within(item).getByRole('heading', { name: folirich.name, level: 4 })).toBeInTheDocument();
  expect(within(item).getByText(`Prescribed: ${names[0]}`)).toBeInTheDocument();
  expect(within(item).getByLabelText('Quantity')).toHaveValue(quantities[0]);
  expect(within(item).queryByText('Out of stock')).not.toBeInTheDocument();
  expect(within(item).queryByRole('button', { name: /choose alternative/i })).not.toBeInTheDocument();
  expect(screen.getAllByRole('heading', { level: 4 })).toHaveLength(names.length);
});

it('substitutes an unmatched line with the chosen product and keeps its edited quantity', async () => {
  render(<SalesBillPage />);
  await loadPatient(secondPatient.name);
  const heading = await screen.findByRole('heading', { name: 'Unmatched cream', level: 4 });
  const item = heading.closest('[data-invoice-item]') as HTMLElement;
  expect(within(item).getByText('No match')).toBeInTheDocument();
  fireEvent.change(within(item).getByLabelText('Quantity'), { target: { value: '2' } });
  fireEvent.click(within(item).getByRole('button', { name: 'Choose alternative for Unmatched cream' }));
  fireEvent.change(screen.getByLabelText('Search Drugs'), { target: { value: 'Nixiper' } });
  const result = (await screen.findByRole('heading', { name: names[1], level: 4 })).closest('[role="button"]') as HTMLElement;
  fireEvent.click(within(result).getByRole('button', { name: 'Add' }));
  expect(within(item).getByRole('heading', { name: names[1], level: 4 })).toBeInTheDocument();
  expect(within(item).getByText('Prescribed: Unmatched cream')).toBeInTheDocument();
  expect(within(item).getByLabelText('Quantity')).toHaveValue(2);
  expect(within(item).queryByText('No match')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Print Preview' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Confirm Invoice' }));
  await waitFor(() => expect(api.post).toHaveBeenCalledWith('/pharmacy/invoices/checkout', expect.objectContaining({ requestKey: expect.any(String),
    prescriptionId: 'rx-1', patientId: secondPatient.id,
    items: [expect.objectContaining({ drugId: 'drug-1', quantity: 2, unitPrice: 100, taxPercent: 5 })],
  })));
});

describe('replacing an unmatched tablet course', () => {
  const recountUrl = '/pharmacy/prescription-queue/rx-1/replacement-quantity';
  const doseCount = { quantity: 30, unit: null, review: { reason: 'product_unknown', message: 'No stock item matched. Filled 30 as the dose count.' } };
  const prescribeUnmatchedCourse = (recount: (query: unknown) => unknown) => {
    const get = api.get.getMockImplementation()!;
    api.getPrescription.mockImplementation(async (id) => ({
      id, updatedAt: prescriptionVersion, visit: { patient: secondPatient, doctor },
      items: [{ drugName: 'Unmatched cream', dosage: 1, dosageUnit: 'TABLET', frequency: 'ONCE_DAILY', duration: 30, durationUnit: 'DAYS' }],
    }) as any);
    api.get.mockImplementation(async (url, query: any) => {
      if (url === '/pharmacy/prescription-queue/rx-1/stock-check')
        return { items: [{ drugName: 'Unmatched cream', prescriptionVersion, matchedDrug: null, stockStatus: 'UNMATCHED', totalNonExpiredStock: 0, lowStock: true, alternatives: [], billingQuantity: doseCount }] };
      if (url === recountUrl) return recount(query);
      return get(url, query);
    });
  };
  const substituteWith = async (name: string) => {
    render(<SalesBillPage />);
    await loadPatient(secondPatient.name);
    const item = (await screen.findByRole('heading', { name: 'Unmatched cream', level: 4 })).closest('[data-invoice-item]') as HTMLElement;
    fireEvent.click(within(item).getByRole('button', { name: 'Choose alternative for Unmatched cream' }));
    fireEvent.change(screen.getByLabelText('Search Drugs'), { target: { value: name.slice(0, 7) } });
    const result = (await screen.findByRole('heading', { name, level: 4 })).closest('[role="button"]') as HTMLElement;
    fireEvent.click(within(result).getByRole('button', { name: 'Add' }));
    return item;
  };

  it('bills the course in the replacement’s selling unit, not the dose count', async () => {
    prescribeUnmatchedCourse(() => ({ quantity: 3, unit: 'STRIPS', review: null }));
    const item = await substituteWith(names[1]);
    await waitFor(() => expect(within(item).getByLabelText('Quantity')).toHaveValue(3));
    expect(api.get).toHaveBeenCalledWith(recountUrl, { lineIndex: 0, drugId: 'drug-1' });
    expect(within(item).queryByText(/dose count/)).not.toBeInTheDocument();
  });

  it('does not offer to confirm a dose count before a product is chosen', async () => {
    prescribeUnmatchedCourse(() => ({ quantity: 3, unit: 'STRIPS', review: null }));
    render(<SalesBillPage />);
    await loadPatient(secondPatient.name);
    const item = (await screen.findByRole('heading', { name: 'Unmatched cream', level: 4 })).closest('[data-invoice-item]') as HTMLElement;
    expect(within(item).getByText(/dose count/)).toBeInTheDocument();
    expect(within(item).queryByRole('button', { name: 'Confirm' })).not.toBeInTheDocument();
  });

  it('says an unconfirmed quantity is recounted when choosing a replacement', async () => {
    prescribeUnmatchedCourse(() => ({ quantity: 3, unit: 'STRIPS', review: null }));
    render(<SalesBillPage />);
    await loadPatient(secondPatient.name);
    const item = (await screen.findByRole('heading', { name: 'Unmatched cream', level: 4 })).closest('[data-invoice-item]') as HTMLElement;
    fireEvent.click(within(item).getByRole('button', { name: 'Choose alternative for Unmatched cream' }));
    expect(await screen.findByText(/recounted for the replacement/)).toBeInTheDocument();
    expect(screen.queryByText(/prescribed quantity will be kept/)).not.toBeInTheDocument();
  });

  it('flags the line instead of billing the dose count when the recount fails', async () => {
    prescribeUnmatchedCourse(() => { throw new Error('offline'); });
    const item = await substituteWith(names[1]);
    expect(await within(item).findByText(/Could not recount/)).toBeInTheDocument();
  });

  it('keeps a quantity the pharmacist already confirmed', async () => {
    prescribeUnmatchedCourse(() => ({ quantity: 3, unit: 'STRIPS', review: null }));
    render(<SalesBillPage />);
    await loadPatient(secondPatient.name);
    const item = (await screen.findByRole('heading', { name: 'Unmatched cream', level: 4 })).closest('[data-invoice-item]') as HTMLElement;
    fireEvent.change(within(item).getByLabelText('Quantity'), { target: { value: '12' } });
    fireEvent.click(within(item).getByRole('button', { name: 'Choose alternative for Unmatched cream' }));
    fireEvent.change(screen.getByLabelText('Search Drugs'), { target: { value: 'Nixiper' } });
    const result = (await screen.findByRole('heading', { name: names[1], level: 4 })).closest('[role="button"]') as HTMLElement;
    fireEvent.click(within(result).getByRole('button', { name: 'Add' }));
    expect(within(item).getByLabelText('Quantity')).toHaveValue(12);
    expect(api.get).not.toHaveBeenCalledWith(recountUrl, expect.anything());
  });
});

it('ignores a late prescription response after switching patients', async () => {
  let resolveFirst!: (value: any) => void;
  const original = api.getPrescription.getMockImplementation()!;
  api.getPrescription.mockImplementation(id => id === 'rx-0' ? new Promise(resolve => { resolveFirst = resolve; }) : original(id));
  render(<SalesBillPage />);
  openBillFor(patient.name);
  await waitFor(() => expect(api.getPrescription).toHaveBeenCalledWith('rx-0'));
  await loadPatient(secondPatient.name);
  await screen.findByRole('heading', { name: 'Unmatched cream', level: 4 });
  await act(async () => resolveFirst(await original('rx-0')));
  expect(screen.queryByRole('heading', { name: names[0], level: 4 })).not.toBeInTheDocument();
  expect(screen.getByDisplayValue(secondPatient.name)).toBeInTheDocument();
});

it('keeps the prescription on the bill and reports a failed confirmation', async () => {
  api.post.mockRejectedValue(new Error('Insufficient inventory stock'));
  render(<SalesBillPage />);
  await loadPatient();
  await screen.findByRole('heading', { name: names[0], level: 4 });
  fireEvent.click(screen.getByRole('button', { name: 'Print Preview' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Confirm Invoice' }));
  await waitFor(() => expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Error Confirming Invoice', description: 'Insufficient inventory stock' })));
  expect(screen.getByText('Linked Prescription')).toBeInTheDocument();
  expect(screen.getByText(names[0], { selector: 'h4' })).toBeInTheDocument();
});

it('shows a visible load error and retries the same prescription', async () => {
  api.getPrescription.mockRejectedValueOnce(new Error('Prescription service unavailable'));
  render(<SalesBillPage />);
  openBillFor(patient.name);
  expect(await screen.findByRole('alert')).toHaveTextContent('Prescription service unavailable');
  fireEvent.click(screen.getByRole('button', { name: 'Retry loading prescription' }));
  expect(await screen.findByRole('heading', { name: names[0], level: 4 })).toBeInTheDocument();
});

it('tells the Counter queue to refresh after confirmation while preserving the prescription link in the saved bill', async () => {
  const refreshed = jest.fn();
  window.addEventListener('pharmacy-invoices-refresh', refreshed);
  render(<SalesBillPage />);
  await loadPatient();
  await screen.findByRole('heading', { name: names[0], level: 4 });
  fireEvent.click(screen.getByRole('button', { name: 'Print Preview' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Confirm Invoice' }));
  await waitFor(() => expect(api.post).toHaveBeenCalledWith('/pharmacy/invoices/checkout', expect.objectContaining({ requestKey: expect.any(String), prescriptionId: 'rx-0', patientId: patient.id, items: drugs.map((d, i) => expect.objectContaining({ drugId: d.id, quantity: quantities[i] })) })));
  await waitFor(() => expect(refreshed).toHaveBeenCalledTimes(1));
  window.removeEventListener('pharmacy-invoices-refresh', refreshed);
});

it('starts a new patient bill after prescription checkout without the previous context', async () => {
  const get = api.get.getMockImplementation()!;
  api.get.mockImplementation(async (url, query: any) => url === '/pharmacy/prescription-queue' && query?.patientId === secondPatient.id ? { data: [] } as any : get(url, query));
  render(<SalesBillPage />);
  await loadPatient();
  await screen.findByRole('heading', { name: names[0], level: 4 });
  fireEvent.change(screen.getByLabelText('Notes'), {
    target: { value: 'Old notes' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Print Preview' }));
  fireEvent.click(
    await screen.findByRole('button', { name: 'Confirm Invoice' })
  );
  await screen.findByRole('button', { name: 'Invoice Confirmed' });
  fireEvent.click(screen.getByText('Close', { selector: 'button' }));
  window.history.replaceState(
    {},
    '',
    '/dashboard/pharmacy/sales/bill?patientId=patient-trina&prescriptionId=rx-0&doctorId=doctor-1&visitId=visit-0'
  );
  fireEvent.click(screen.getByRole('button', { name: 'Start a new invoice' }));
  await waitFor(() =>
    expect(
      screen.queryByRole('heading', { name: 'Linked Prescription' })
    ).not.toBeInTheDocument()
  );
  expect(screen.getByLabelText('Patient *')).toHaveValue('');
  expect(screen.getByLabelText('Notes')).toHaveValue('');
  for (const key of ['patientId', 'prescriptionId', 'doctorId', 'visitId'])
    expect(new URLSearchParams(window.location.search).get(key)).toBeNull();
  const bill = screen.getByRole('region', { name: 'Prescription bill' });
  fireEvent.change(screen.getByLabelText('Patient *'), {
    target: { value: 'Synthetic Patient Two' },
  });
  fireEvent.mouseDown(await within(bill).findByText(secondPatient.name));
  fireEvent.change(screen.getByLabelText('Search Drugs'), {
    target: { value: 'Nixiper' },
  });
  const result = (
    await screen.findByRole('heading', { name: names[1], level: 4 })
  ).closest('[role="button"]') as HTMLElement;
  fireEvent.click(within(result).getByRole('button', { name: 'Add' }));
  fireEvent.click(screen.getByRole('button', { name: 'Print Preview' }));
  fireEvent.click(
    await screen.findByRole('button', { name: 'Confirm Invoice' })
  );
  const checkouts = () => api.post.mock.calls.filter(([url]) => url === '/pharmacy/invoices/checkout');
  await waitFor(() => expect(checkouts()).toHaveLength(2));
  expect(api.post).toHaveBeenCalledWith('/prescriptions/drugs/recent-views', { id: drugs.find((d) => d.name === names[1])!.id });
  expect(checkouts()[1]).toEqual([
    '/pharmacy/invoices/checkout',
    expect.objectContaining({
      patientId: secondPatient.id,
      prescriptionId: '',
      doctorId: '',
      billingAddress: '',
      notes: '',
      requestKey: expect.any(String),
    }),
  ]);
  expect(api.patch).not.toHaveBeenCalled();
});

it('keeps billing edits with unchanged source lines on reorder and resets changed medicines', async () => {
  let prescriptionItems = names.map((drugName, index) => ({ drugName, quantity: quantities[index] }));
  api.getPrescription.mockImplementation(async id => ({ id, updatedAt: prescriptionVersion, visit: { patient, doctor }, items: prescriptionItems }) as any);
  const get = api.get.getMockImplementation()!;
  let fail = true;
  api.get.mockImplementation(async (url, query) => {
    if (url.endsWith('/stock-check')) return { items: prescriptionItems.map(item => ({ ...stock[names.indexOf(item.drugName)] })) } as any;
    if (url === '/drugs/drug-0' && fail) throw new Error('Temporary lookup failure');
    return get(url, query);
  });
  render(<SalesBillPage />);
  await loadPatient();
  const row = (name: string) => screen.getByRole('heading', { name, level: 4 }).closest('[data-invoice-item]') as HTMLElement;
  fireEvent.change(within(row(names[1])).getByLabelText('Quantity'), { target: { value: '2' } });
  prescriptionItems = [prescriptionItems[1], prescriptionItems[0], prescriptionItems[2], prescriptionItems[3]];
  fireEvent.click(screen.getByRole('button', { name: 'Retry loading prescription' }));
  await waitFor(() => expect(api.getPrescription).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(within(row(names[1])).getByLabelText('Quantity')).toHaveValue(2));
  expect(within(row(names[0])).getByLabelText('Quantity')).toHaveValue(14);
  prescriptionItems = prescriptionItems.map((item, index) => index === 0 ? { ...item, quantity: 9 } : item);
  fail = false;
  fireEvent.click(screen.getByRole('button', { name: 'Retry loading prescription' }));
  await waitFor(() => expect(screen.queryByText('Inventory check failed')).not.toBeInTheDocument());
  expect(within(row(names[1])).getByLabelText('Quantity')).toHaveValue(9);
});


it.each(['2026-10-05T10:00:01.000Z', prescriptionVersion, undefined])('rejects reordered stock with revision %s and retries safely', async stockVersion => {
  const get = api.get.getMockImplementation()!;
  let changed = true;
  api.get.mockImplementation(async (url, query) => {
    if (url.endsWith('/stock-check') && changed) return { items: [...stock].reverse().map(item => ({ ...item, prescriptionVersion: stockVersion })) } as any;
    return get(url, query);
  });
  render(<SalesBillPage />);
  await loadPatient();
  await screen.findByText(/Prescription loaded, but some inventory details/);
  expect(screen.getAllByText('Inventory check failed')).toHaveLength(4);
  expect(api.get.mock.calls.some(([url]) => url.startsWith('/drugs/'))).toBe(false);
  changed = false;
  fireEvent.click(screen.getByRole('button', { name: 'Retry loading prescription' }));
  await waitFor(() => expect(screen.queryByText(/Prescription loaded, but some inventory details/)).not.toBeInTheDocument());
  expect(api.get).toHaveBeenCalledWith('/drugs/drug-0');
  for (const [index, name] of names.entries()) {
    const row = screen.getByRole('heading', { name, level: 4 }).closest('[data-invoice-item]') as HTMLElement;
    expect(within(row).getByLabelText('Quantity')).toHaveValue(quantities[index]);
  }
});

it('heads each prescribed line with the stock name and adds "Prescribed" only when the prescription said something else', async () => {
  const flutas = { id: 'drug-flutas', name: 'Flutas 150', stockName: 'Tab. Flutas 150 mg', price: 20, gstRate: 12, manufacturerName: 'Test', packSizeLabel: '10 tablets', totalStock: 27 };
  const itin = { id: 'drug-itin', name: 'Itin 12', stockName: 'Cap. Itin 12 mg', price: 20, gstRate: 12, manufacturerName: 'Test', packSizeLabel: '10 capsules', totalStock: 15 };
  const prescribed = ['Tab. Flutas 150 mg', '1100 | Itin 12Mg Cap'];
  const original = api.getPrescription.getMockImplementation()!;
  api.getPrescription.mockImplementation(async id => ({ ...await original(id) as any, items: prescribed.map(drugName => ({ drugName, quantity: 1 })) }));
  const get = api.get.getMockImplementation()!;
  api.get.mockImplementation(async (url, query) => {
    if (url.endsWith('/stock-check')) return { items: [
      { drugName: prescribed[0], prescriptionVersion, inventoryItemId: 'flutas-a', stockName: 'Tab. Flutas 150 mg', matchedDrug: flutas, stockStatus: 'IN_STOCK', totalNonExpiredStock: 27 },
      { drugName: prescribed[1], prescriptionVersion, inventoryItemId: 'itin-a', stockName: 'Cap. Itin 12 mg', matchedDrug: itin, stockStatus: 'IN_STOCK', totalNonExpiredStock: 15 },
    ] } as any;
    if (url === '/drugs/drug-flutas') return flutas as any;
    if (url === '/drugs/drug-itin') return itin as any;
    return get(url, query);
  });
  render(<SalesBillPage />);
  await loadPatient();
  const card = async (name: string) => (await screen.findByRole('heading', { name, level: 4 })).closest('[data-invoice-item]') as HTMLElement;
  expect((await card('Tab. Flutas 150 mg')).textContent).not.toContain('Prescribed');
  expect(within(await card('Cap. Itin 12 mg')).getByText('Prescribed: 1100 | Itin 12Mg Cap')).toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'Flutas 150', level: 4 })).not.toBeInTheDocument();
});

it('lists and adds a searched product under its stock name', async () => {
  const flutas = { id: 'drug-flutas', name: 'Flutas 150', stockName: 'Tab. Flutas 150 mg', price: 20, gstRate: 12, manufacturerName: 'Test', packSizeLabel: '10 tablets', totalStock: 27 };
  const get = api.get.getMockImplementation()!;
  api.get.mockImplementation(async (url, query) => url === '/drugs/autocomplete' && (query as any)?.q === '13 74 | Flutas' ? [flutas] as any : get(url, query));
  render(<SalesBillPage />);
  fireEvent.change(await screen.findByPlaceholderText(/Search by drug name/), { target: { value: '13 74 | Flutas' } });
  const row = await screen.findByRole('button', { name: /Tab\. Flutas 150 mg/ });
  fireEvent.click(row);
  expect(await screen.findByRole('heading', { name: 'Tab. Flutas 150 mg', level: 4 })).toBeInTheDocument();
});

it('reads prescribed directions in words and still submits the frequency code', async () => {
  const original = api.getPrescription.getMockImplementation()!;
  api.getPrescription.mockImplementation(async id => ({ ...await original(id) as any, items: names.map((drugName, i) => ({
    drugName, quantity: quantities[i], dosage: 1, dosageUnit: 'CAPSULE', frequency: 'ONCE_DAILY', duration: 30, durationUnit: 'DAYS',
  })) }));
  render(<SalesBillPage />);
  await loadPatient();
  const line = (await screen.findByRole('heading', { name: names[1], level: 4 })).closest('[data-invoice-item]') as HTMLElement;
  expect(within(line).queryByText('Medicine')).not.toBeInTheDocument();
  expect(within(line).getByLabelText(`Dosage for ${names[1]}`)).toHaveValue('1 capsule');
  expect(within(line).getByRole('combobox', { name: `Frequency for ${names[1]}` })).toHaveDisplayValue('Once daily');
  expect(within(line).getByLabelText(`Duration for ${names[1]}`)).toHaveValue('30 days');
  expect(within(line).getByLabelText(`Total for ${names[1]}`)).toHaveTextContent('₹500.00');
  expect(line.textContent).not.toMatch(/ONCE_DAILY|CAPSULE|DAYS|DRUG/);
  fireEvent.change(within(line).getByRole('combobox', { name: `Frequency for ${names[1]}` }), { target: { value: 'TWICE_DAILY' } });
  fireEvent.click(screen.getByRole('button', { name: 'Print Preview' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Confirm Invoice' }));
  await waitFor(() => expect(api.post).toHaveBeenCalledWith('/pharmacy/invoices/checkout', expect.objectContaining({ items: expect.arrayContaining([
    expect.objectContaining({ drugId: 'drug-1', dosage: '1 capsule', frequency: 'TWICE_DAILY', duration: '30 days' }),
    expect.objectContaining({ drugId: 'drug-2', frequency: 'ONCE_DAILY' }),
  ]) })));
});
