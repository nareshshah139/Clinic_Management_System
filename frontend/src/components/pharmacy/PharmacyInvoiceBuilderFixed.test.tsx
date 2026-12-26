import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PharmacyInvoiceBuilderFixed } from './PharmacyInvoiceBuilderFixed';
import { apiClient } from '@/lib/api';
import type { SavedDraft } from './sales/sales-bill-model';

jest.mock('@/lib/api', () => ({
  apiClient: {
    get: jest.fn(),
    post: jest.fn(),
    updatePharmacyInvoice: jest.fn(),
    getPatients: jest.fn(),
    getUsers: jest.fn(),
    getPatient: jest.fn(),
    getPrescription: jest.fn(),
  },
}));

const api = apiClient as unknown as Record<'get' | 'post' | 'updatePharmacyInvoice' | 'getPatients' | 'getPatient' | 'getUsers' | 'getPrescription', jest.Mock>;

const acnosis = {
  id: 'acnosis',
  name: 'Acnosis',
  price: 0,
  stockPrice: 250,
  gstRate: 12,
  stockName: 'Tab. Acnosis',
  manufacturerName: 'Lakshmi Pharma',
  packSizeLabel: '10 tablets',
  totalStock: 20,
};

beforeEach(() => {
  jest.clearAllMocks();
  sessionStorage.clear();
  api.getPatients.mockResolvedValue({ data: [] });
  api.getUsers.mockResolvedValue({ users: [] });
});

describe('a stocked tablet shows its price on the bill', () => {
  it('in the medicine search and on the line it adds, though the catalogue price is 0', async () => {
    api.get.mockImplementation(async (url: string) => {
      if (url === '/drugs/autocomplete') return [acnosis];
      return { data: [], packages: [] };
    });
    render(<PharmacyInvoiceBuilderFixed canLinkInventory />);

    await userEvent.type(screen.getByLabelText('Search Drugs'), 'acnosis');
    const title = await screen.findByRole('heading', { name: 'Tab. Acnosis' });
    const row = title.closest('[role="button"]') as HTMLElement;
    expect(row).toHaveTextContent('₹250.00');

    await userEvent.click(within(row).getByRole('button', { name: 'Add' }));
    expect(await screen.findByLabelText('Unit price for Tab. Acnosis')).toHaveValue(250);
  });

  it('as the line total, with the 12% GST inside the stock price instead of added to it', async () => {
    api.get.mockImplementation(async (url: string) => {
      if (url === '/drugs/autocomplete') return [acnosis];
      return { data: [], packages: [] };
    });
    render(<PharmacyInvoiceBuilderFixed canLinkInventory />);

    await userEvent.type(screen.getByLabelText('Search Drugs'), 'acnosis');
    const row = (await screen.findByRole('heading', { name: 'Tab. Acnosis' })).closest('[role="button"]') as HTMLElement;
    await userEvent.click(within(row).getByRole('button', { name: 'Add' }));

    expect(await screen.findByLabelText('Total for Tab. Acnosis')).toHaveTextContent('₹250.00');
    expect(screen.getByText('Total:').nextSibling).toHaveTextContent('₹250.00');
    expect(screen.getByText('Includes GST:').nextSibling).toHaveTextContent('₹26.79');
  });

  it('on a prescription line once its product is linked to stock', async () => {
    api.getPrescription.mockResolvedValue({
      id: 'rx-1',
      updatedAt: 'v1',
      items: [{ drugName: 'Acnosis tablet', dosage: 1, dosageUnit: 'TABLET', frequency: 'ONCE_DAILY', duration: 30, durationUnit: 'DAYS' }],
    });
    api.get.mockImplementation(async (url: string) => {
      if (url === '/pharmacy/prescription-queue/rx-1/stock-check')
        return {
          items: [{
            prescriptionVersion: 'v1', drugName: 'Acnosis tablet', inventoryItemId: 'batch-1', stockName: 'Tab. Acnosis',
            matchedDrug: { id: 'acnosis', name: 'Acnosis' }, stockStatus: 'IN_STOCK', totalNonExpiredStock: 20,
            billingQuantity: { quantity: 1, unit: 'strip', review: null },
          }],
        };
      if (url === '/drugs/acnosis') return acnosis;
      return { data: [], packages: [] };
    });
    render(<PharmacyInvoiceBuilderFixed canLinkInventory prefill={{ prescriptionId: 'rx-1' }} />);

    await waitFor(() => expect(screen.getByLabelText('Unit price for Tab. Acnosis')).toHaveValue(250));
  });
});

describe('the bill follows the selected patient', () => {
  const people = [
    { id: 'p-asha', name: 'Asha Rao', phone: '9000000001' },
    { id: 'p-bina', name: 'Bina Shah', phone: '9000000002' },
    { id: 'p-chitra', name: 'Chitra Nair', phone: '9000000003' },
  ];
  const betnovate = { ...acnosis, id: 'betnovate', name: 'Betnovate', stockName: 'Cream Betnovate', stockPrice: 90 };
  const crocin = { ...acnosis, id: 'crocin', name: 'Crocin', stockName: 'Tab. Crocin', stockPrice: 30 };
  const prescriptions: Record<string, { drug: typeof acnosis; drugName: string; doctorId: string; patientId: string }> = {
    'rx-asha': { drug: acnosis, drugName: 'Acnosis tablet', doctorId: 'dr-1', patientId: 'p-asha' },
    'rx-bina': { drug: betnovate, drugName: 'Betnovate cream', doctorId: 'dr-2', patientId: 'p-bina' },
  };
  const NO_PENDING = 'No pending prescription for this patient. Add medicines by search.';

  beforeAll(() => {
    window.HTMLElement.prototype.scrollIntoView = jest.fn();
  });

  type QueueRow = { prescriptionId: string; status: string; dispensingEligible?: boolean };
  const stockWith = (queue: Record<string, QueueRow[]>, options: { totals?: Record<string, number>; unmatched?: string[] } = {}) => {
    api.getUsers.mockResolvedValue({
      users: [
        { id: 'dr-1', firstName: 'Priya', lastName: 'Menon' },
        { id: 'dr-2', firstName: 'Ravi', lastName: 'Kulkarni' },
      ],
    });
    api.getPatients.mockImplementation(async (params?: { search?: string }) => ({
      data: people.filter((person) => !params?.search || person.name.toLowerCase().includes(params.search.toLowerCase())),
    }));
    api.getPrescription.mockImplementation(async (id: string) => ({
      id,
      updatedAt: 'v1',
      doctorId: prescriptions[id].doctorId,
      patientId: prescriptions[id].patientId,
      items: [{ drugName: prescriptions[id].drugName }],
    }));
    api.getPatient.mockImplementation(async (id: string) => people.find((person) => person.id === id));
    api.post.mockResolvedValue({ id: 'invoice-1', mutationVersion: 1, invoiceNumber: 'DRAFT-1' });
    api.updatePharmacyInvoice.mockResolvedValue({ id: 'draft-1', mutationVersion: 2, invoiceNumber: 'DRAFT-1' });
    api.get.mockImplementation(async (url: string, params?: { patientId?: string }) => {
      if (url === '/pharmacy/prescription-queue') {
        const rows = queue[params?.patientId ?? ''] ?? [];
        return { data: rows, pagination: { total: options.totals?.[params?.patientId ?? ''] ?? rows.length } };
      }
      if (url === '/drugs/autocomplete') return [crocin];
      if (url === '/pharmacy/prescription-queue/inventory-suggestions')
        return [{ inventoryItemId: 'batch-1', name: 'Tab. Acnosis', unit: 'STRIPS', packSizeLabel: '10 tablets', totalStock: 20, manufacturerName: 'Lakshmi Pharma' }];
      const stock = url.match(/^\/pharmacy\/prescription-queue\/([^/]+)\/stock-check$/);
      if (stock) {
        const { drug, drugName } = prescriptions[stock[1]];
        if (options.unmatched?.includes(stock[1]))
          return { items: [{ prescriptionVersion: 'v1', drugName, stockStatus: 'NOT_FOUND', totalNonExpiredStock: 0 }] };
        return {
          items: [{
            prescriptionVersion: 'v1', drugName, inventoryItemId: `batch-${stock[1]}`, stockName: drug.stockName,
            matchedDrug: { id: drug.id, name: drug.name }, stockStatus: 'IN_STOCK', totalNonExpiredStock: 20,
            billingQuantity: { quantity: 1, unit: 'strip', review: null },
          }],
        };
      }
      const drug = Object.values(prescriptions).map((entry) => entry.drug).find((entry) => url === `/drugs/${entry.id}`);
      return drug ?? { data: [], packages: [] };
    });
  };
  const pending = (prescriptionId: string): QueueRow => ({ prescriptionId, status: 'pending', dispensingEligible: true });

  const pickPatient = async (name: string) => {
    const input = screen.getByLabelText('Patient *');
    await userEvent.clear(input);
    await userEvent.type(input, name.split(' ')[0]);
    await userEvent.click(await screen.findByText(name));
  };
  const doctor = () => screen.getByRole('combobox', { name: 'Doctor' });
  const addCrocinByHand = async () => {
    await userEvent.type(screen.getByLabelText('Search Drugs'), 'crocin');
    const row = (await screen.findByRole('heading', { name: 'Tab. Crocin' })).closest('[role="button"]') as HTMLElement;
    await userEvent.click(within(row).getByRole('button', { name: 'Add' }));
    expect(await screen.findByLabelText('Unit price for Tab. Crocin')).toBeInTheDocument();
  };
  const hold = (path: string) => {
    const answer = api.get.getMockImplementation()!;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    api.get.mockImplementation(async (url: string, params?: unknown) => {
      if (url === path) await gate;
      return answer(url, params);
    });
    return release;
  };

  it('loads the pending prescription of the patient picked in the bill, with its doctor', async () => {
    stockWith({ 'p-bina': [pending('rx-bina')] });
    render(<PharmacyInvoiceBuilderFixed canLinkInventory />);

    await pickPatient('Bina Shah');

    expect(await screen.findByLabelText('Unit price for Cream Betnovate')).toHaveValue(90);
    expect(screen.getByText('From prescription')).toBeInTheDocument();
    expect(api.get).toHaveBeenCalledWith('/pharmacy/prescription-queue', expect.objectContaining({ patientId: 'p-bina' }));
    await waitFor(() => expect(doctor()).toHaveTextContent('Ravi Kulkarni'));
    expect(screen.queryByText(NO_PENDING)).not.toBeInTheDocument();
  });

  it("replaces the previous patient's prescription lines, keeps medicines added by hand, and closes an open substitution", async () => {
    stockWith({ 'p-asha': [pending('rx-asha')], 'p-bina': [pending('rx-bina')] });
    render(<PharmacyInvoiceBuilderFixed canLinkInventory />);
    await pickPatient('Asha Rao');
    expect(await screen.findByLabelText('Unit price for Tab. Acnosis')).toBeInTheDocument();

    await userEvent.type(screen.getByLabelText('Search Drugs'), 'crocin');
    const row = (await screen.findByRole('heading', { name: 'Tab. Crocin' })).closest('[role="button"]') as HTMLElement;
    await userEvent.click(within(row).getByRole('button', { name: 'Add' }));
    expect(await screen.findByLabelText('Unit price for Tab. Crocin')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Substitute Tab. Acnosis' }));
    expect(screen.getByText(/Choose a replacement for Tab. Acnosis/)).toBeInTheDocument();

    await pickPatient('Bina Shah');

    expect(await screen.findByLabelText('Unit price for Cream Betnovate')).toBeInTheDocument();
    expect(screen.queryByLabelText('Unit price for Tab. Acnosis')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Unit price for Tab. Crocin')).toBeInTheDocument();
    expect(screen.queryByText(/Choose a replacement for/)).not.toBeInTheDocument();
    expect(screen.getByText(/Removed 1 line from the previous patient's prescription/)).toHaveTextContent('Medicines you added by hand were kept.');
    expect(screen.getAllByText('From prescription')).toHaveLength(1);
  });

  it('shows a note instead of an empty list for a patient with no pending prescription, and drops the previous one', async () => {
    stockWith({ 'p-asha': [pending('rx-asha')], 'p-chitra': [] });
    render(<PharmacyInvoiceBuilderFixed canLinkInventory />);
    await pickPatient('Asha Rao');
    expect(await screen.findByLabelText('Unit price for Tab. Acnosis')).toBeInTheDocument();

    await pickPatient('Chitra Nair');

    expect(await screen.findByText(new RegExp(NO_PENDING))).toBeInTheDocument();
    expect(screen.queryByLabelText('Unit price for Tab. Acnosis')).not.toBeInTheDocument();
    expect(screen.queryByText('Linked Prescription')).not.toBeInTheDocument();
    await waitFor(() => expect(doctor()).toHaveTextContent('Priya Menon'));
  });

  it('asks for the newest billable prescription only, and counts the pending ones from the server total', async () => {
    stockWith({ 'p-bina': [pending('rx-bina')] }, { totals: { 'p-bina': 3 } });
    render(<PharmacyInvoiceBuilderFixed canLinkInventory />);

    await pickPatient('Bina Shah');

    expect(await screen.findByLabelText('Unit price for Cream Betnovate')).toBeInTheDocument();
    expect(api.get).toHaveBeenCalledWith('/pharmacy/prescription-queue', { patientId: 'p-bina', billable: true, limit: 1 });
    expect(api.getPrescription.mock.calls.map(([id]) => id)).toEqual(['rx-bina']);
    expect(screen.getByText(/3 pending prescriptions found/)).toBeInTheDocument();
  });

  const draftSaves = () => api.post.mock.calls.filter(([url]) => url === '/pharmacy/invoices');

  it('records the product staff add by hand as a recent pick', async () => {
    stockWith({});
    render(<PharmacyInvoiceBuilderFixed canLinkInventory />);
    await addCrocinByHand();
    expect(api.post).toHaveBeenCalledWith('/prescriptions/drugs/recent-views', { id: 'crocin' });
  });

  it('holds Save draft and Print Preview while the new patient\'s prescriptions are being looked up', async () => {
    stockWith({ 'p-bina': [pending('rx-bina')] });
    const release = hold('/pharmacy/prescription-queue');
    render(<PharmacyInvoiceBuilderFixed canLinkInventory />);
    await addCrocinByHand();

    await pickPatient('Bina Shah');

    expect(screen.getByRole('button', { name: 'Save draft' })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Print Preview/ })).toBeDisabled();
    await act(async () => release());
    expect(await screen.findByLabelText('Unit price for Cream Betnovate')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Print Preview/ })).toBeEnabled();
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(draftSaves()).toHaveLength(1));
    expect(draftSaves()[0][1].items.map((line: { drugId: string }) => line.drugId)).toEqual(['betnovate', 'crocin']);
  });

  it('holds Save draft and Print Preview while the new patient\'s stock is being checked', async () => {
    stockWith({ 'p-bina': [pending('rx-bina')] });
    const release = hold('/pharmacy/prescription-queue/rx-bina/stock-check');
    render(<PharmacyInvoiceBuilderFixed canLinkInventory />);
    await addCrocinByHand();

    await pickPatient('Bina Shah');
    await waitFor(() => expect(api.getPrescription).toHaveBeenCalledWith('rx-bina'));

    expect(screen.getByRole('button', { name: 'Save draft' })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Print Preview/ })).toBeDisabled();
    await act(async () => release());
    expect(await screen.findByLabelText('Unit price for Cream Betnovate')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(draftSaves()).toHaveLength(1));
    expect(draftSaves()[0][1].items.map((line: { drugId: string }) => line.drugId)).toEqual(['betnovate', 'crocin']);
  });

  it('ignores an inventory link that finishes saving after the bill moved to another patient', async () => {
    stockWith({ 'p-asha': [pending('rx-asha')], 'p-chitra': [] }, { unmatched: ['rx-asha'] });
    let finishLink!: () => void;
    api.post.mockImplementation(() => new Promise((resolve) => { finishLink = () => resolve({}); }));
    render(<PharmacyInvoiceBuilderFixed canLinkInventory />);
    await pickPatient('Asha Rao');
    await userEvent.click(await screen.findByRole('button', { name: 'Link inventory for Acnosis tablet' }));
    await userEvent.click(await screen.findByRole('radio'));
    await userEvent.click(screen.getByRole('button', { name: 'Confirm and remember match' }));
    expect(await screen.findByRole('button', { name: 'Saving…' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));

    await pickPatient('Chitra Nair');
    expect(await screen.findByText(new RegExp(NO_PENDING))).toBeInTheDocument();
    await act(async () => finishLink());
    await new Promise((resolve) => setTimeout(resolve, 300));

    expect(screen.getByLabelText('Billing Name *')).toHaveValue('Chitra Nair');
    expect(screen.queryByText('From prescription')).not.toBeInTheDocument();
    expect(screen.queryByText('Linked Prescription')).not.toBeInTheDocument();
    expect(api.getPrescription.mock.calls.map(([id]) => id)).toEqual(['rx-asha']);
  });

  it('does not snap back to the patient the bill was opened for, or restore its prescription', async () => {
    stockWith({ 'p-asha': [pending('rx-asha')], 'p-bina': [pending('rx-bina')] });
    render(<PharmacyInvoiceBuilderFixed canLinkInventory prefill={{ patientId: 'p-asha', prescriptionId: 'rx-asha' }} />);
    expect(await screen.findByLabelText('Unit price for Tab. Acnosis')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText('Billing Name *')).toHaveValue('Asha Rao'));

    await pickPatient('Bina Shah');

    expect(await screen.findByLabelText('Unit price for Cream Betnovate')).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(screen.getByLabelText('Billing Name *')).toHaveValue('Bina Shah');
    expect(screen.queryByLabelText('Unit price for Tab. Acnosis')).not.toBeInTheDocument();
    expect(api.getPrescription.mock.calls.map(([id]) => id)).toEqual(['rx-asha', 'rx-bina']);
  });

  it('saves the draft against the new patient and prescription, not the previous ones', async () => {
    stockWith({ 'p-asha': [pending('rx-asha')], 'p-bina': [pending('rx-bina')] });
    render(<PharmacyInvoiceBuilderFixed canLinkInventory prefill={{ patientId: 'p-asha', prescriptionId: 'rx-asha' }} />);
    expect(await screen.findByLabelText('Unit price for Tab. Acnosis')).toBeInTheDocument();

    await pickPatient('Bina Shah');
    expect(await screen.findByLabelText('Unit price for Cream Betnovate')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));

    await waitFor(() => expect(api.post).toHaveBeenCalled());
    const [url, body] = api.post.mock.calls[0];
    expect(url).toBe('/pharmacy/invoices');
    expect(body).toEqual(expect.objectContaining({ patientId: 'p-bina', prescriptionId: 'rx-bina', billingName: 'Bina Shah' }));
    expect(body.items.map((line: { drugId: string }) => line.drugId)).toEqual(['betnovate']);
  });

  it('keeps the lines saved on a reopened draft, tells staff, and links the draft to the new prescription', async () => {
    stockWith({ 'p-bina': [pending('rx-bina')] });
    const draft: SavedDraft = {
      session: { kind: 'draft', id: 'draft-1', version: 1, number: null },
      fields: {
        patientId: 'p-asha', doctorId: 'dr-1', prescriptionId: 'rx-asha', paymentMethod: 'CASH', billingName: 'Asha Rao',
        billingPhone: '9000000001', billingAddress: '', billingCity: '', billingState: '', billingPincode: '', notes: '',
      },
      billDiscount: null,
      lines: [{
        id: 'line-1', itemType: 'DRUG', drugId: 'acnosis', inventoryItemId: 'batch-rx-asha', packageId: null, quantity: 1,
        unitPrice: 250, discountPercent: 0, taxPercent: 12, dosage: null, frequency: null, duration: null, instructions: null,
        name: 'Tab. Acnosis', drug: { id: 'acnosis', name: 'Acnosis' }, package: null,
      }],
      patient: { id: 'p-asha', name: 'Asha Rao', phone: '9000000001' },
      doctor: { id: 'dr-1', firstName: 'Priya', lastName: 'Menon' },
    };
    render(<PharmacyInvoiceBuilderFixed canLinkInventory draft={draft} />);
    expect(await screen.findByLabelText('Unit price for Tab. Acnosis')).toBeInTheDocument();

    await pickPatient('Bina Shah');

    expect(await screen.findByLabelText('Unit price for Cream Betnovate')).toBeInTheDocument();
    expect(screen.getByLabelText('Unit price for Tab. Acnosis')).toBeInTheDocument();
    expect(screen.getByText(/Lines saved earlier on this draft were kept/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(api.updatePharmacyInvoice).toHaveBeenCalled());
    expect(api.updatePharmacyInvoice.mock.calls[0][1]).toEqual(expect.objectContaining({ patientId: 'p-bina', prescriptionId: 'rx-bina' }));
  });
});

it('turns browser suggestions off on the bill patient and medicine searches', () => {
  api.get.mockResolvedValue({ data: [], packages: [] });
  render(<PharmacyInvoiceBuilderFixed canLinkInventory />);
  expect(screen.getByLabelText('Patient *')).toHaveAttribute('autocomplete', 'off');
  expect(screen.getByLabelText('Search Drugs')).toHaveAttribute('autocomplete', 'off');
});
