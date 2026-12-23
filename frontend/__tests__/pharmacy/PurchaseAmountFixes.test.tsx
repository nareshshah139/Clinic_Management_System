import React from 'react';
import { configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { PurchaseInvoiceWorkbench } from '@/components/pharmacy/PurchaseInvoiceWorkbench';
import { apiClient } from '@/lib/api';

configure({ asyncUtilTimeout: 10_000 });
jest.setTimeout(30_000);

jest.mock('@/hooks/usePurchasePermissions', () => ({
  usePurchasePermissions: () => ({ permissions: { read: true, create: true, review: true, commit: true, automate: true }, loading: false, error: '' }),
}));
jest.mock('@/components/layout/dashboard-user-context', () => ({ useDashboardUser: () => ({ user: { id: 'user-1', branchId: 'branch-1' } }) }));
jest.mock('@/components/inventory/PurchaseDocumentActions', () => ({ PurchaseDocumentActions: () => null }));
jest.mock('@/lib/api', () => ({
  apiClient: {
    get: jest.fn(), post: jest.fn(), patch: jest.fn(),
    getPharmacyPurchaseInvoices: jest.fn(), getPharmacyPurchaseInvoiceById: jest.fn(), getUnlinkedPurchaseDocuments: jest.fn(),
    createPharmacyPurchaseInvoiceDraft: jest.fn(), updatePharmacyPurchaseInvoiceDraft: jest.fn(),
    suggestPharmacyPurchaseMasterMatches: jest.fn(), confirmPharmacyPurchaseMaster: jest.fn(),
    reviewPharmacyPurchaseInvoice: jest.fn(), reopenPharmacyPurchaseInvoiceReview: jest.fn(),
    commitPharmacyPurchaseInvoiceStock: jest.fn(), processPharmacyPurchaseInvoice: jest.fn(),
  },
}));

const api = apiClient as jest.Mocked<typeof apiClient>;

const item = (index: number, quantityPurchased: number, overrides: Record<string, unknown> = {}) => ({
  id: `line-${index}`, lineNumber: index, productName: `Testcream ${index} 50G`, manufacturer: 'Testlabs', packSize: '50G', packUnitType: 'Tube',
  hsnCode: '33049990', batchNumber: `TB${index}`, expiryMonth: 12, expiryYear: 2028, quantityPurchased, freeQuantity: 0, mrp: 150, purchaseRate: 100,
  discountPercent: 0, cgstPercent: 0, sgstPercent: 0, igstPercent: 0, ...overrides,
});

const oneRateBill = {
  id: 'pinv-gst', updatedAt: '2026-12-01T08:00:00.000Z', distributorName: 'Synthetic Traders', distributorGstin: '36ABCDE1234F1Z1', distributorDlNo: 'DL-TEST',
  invoiceNumber: 'SYN-018', invoiceDate: '2026-11-20T00:00:00.000Z', goodsReceivedDate: '2026-11-21T00:00:00.000Z', billType: 'CASH', status: 'RECONCILIATION_FAILED',
  grossAmount: 1500, taxableAmount: 1500, totalGst: 270, totalCgst: 0, totalSgst: 0, totalIgst: 0, netPayable: 1770, unresolvedOcrFlags: 0, reconciliationIssues: [],
  items: [
    { ...item(1, 10), taxableAmount: 1000, gstAmount: 0, lineTotal: 1180 },
    { ...item(2, 5), taxableAmount: 500, gstAmount: 0, lineTotal: 590 },
  ],
};

const productValueBill = {
  ...oneRateBill, id: 'pinv-pv', invoiceNumber: 'SYN-019', grossAmount: 900, taxableAmount: 900, totalGst: 108, totalCgst: 54, totalSgst: 54, netPayable: 1008,
  items: [{ ...item(1, 4, { purchaseRate: 250, discountPercent: 10, cgstPercent: 6, sgstPercent: 6 }), taxableAmount: 900, gstAmount: 108, lineTotal: 1000 }],
};

beforeEach(() => {
  jest.resetAllMocks();
  global.structuredClone = value => JSON.parse(JSON.stringify(value));
  global.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  (global as any).fetch = jest.fn();
  window.confirm = jest.fn(() => true);
  sessionStorage.clear();
  api.get.mockResolvedValue([]);
  api.post.mockImplementation(async (url, body: any) => url === '/inventory/workspace/intake' ? { ...body, id: 'intake-1', version: 1 } : {});
  api.getPharmacyPurchaseInvoices.mockResolvedValue({ data: [] });
  api.getUnlinkedPurchaseDocuments.mockResolvedValue([]);
  api.suggestPharmacyPurchaseMasterMatches.mockImplementation(async ({ items }: any) => ({ matches: items.map((entry: any, lineIndex: number) => ({
    lineIndex, ocr: entry, candidates: [], recommendedAction: 'REVIEW_MATCHES',
    catalogueResolution: { state: 'ready', product: { id: `ready-${lineIndex}`, name: entry.productName, packSizeLabel: entry.packSize, manufacturerName: entry.manufacturer, price: 0 } },
  })) }));
});

async function openSaved(invoice: typeof oneRateBill) {
  api.getPharmacyPurchaseInvoiceById.mockResolvedValue(invoice);
  api.updatePharmacyPurchaseInvoiceDraft.mockImplementation(async (_id, payload: any) => ({ ...invoice, ...payload, status: 'DRAFT', updatedAt: '2026-12-02T08:00:00.000Z' }));
  api.reviewPharmacyPurchaseInvoice.mockImplementation(async () => ({ ...invoice, status: 'REVIEWED' }));
  api.commitPharmacyPurchaseInvoiceStock.mockImplementation(async () => ({ ...invoice, status: 'STOCK_COMMITTED', stockCommittedAt: '2026-12-02T08:00:00.000Z' }));
  render(<PurchaseInvoiceWorkbench invoiceId={invoice.id} />);
  await screen.findByRole('status', { name: 'Stock status' });
  await screen.findAllByLabelText('Batch');
  return screen.findByRole('region', { name: 'Suggested fixes' });
}

async function confirm() {
  const button = await screen.findByRole('button', { name: /Confirm reviewed values & add stock|Confirm & post bill/ });
  await waitFor(() => {
    expect(button).toBeEnabled();
    expect(button).not.toHaveAttribute('aria-disabled');
  }, { timeout: 3_000 });
  fireEvent.click(button);
}

const savedPayload = async () => {
  await waitFor(() => expect(api.updatePharmacyPurchaseInvoiceDraft).toHaveBeenCalled());
  return api.updatePharmacyPurchaseInvoiceDraft.mock.calls.at(-1)![1] as any;
};

describe('amount fixes from the paper', () => {
  it('lets one pick set a bill-wide GST rate, and the first Confirm goes through', async () => {
    const panel = await openSaved(oneRateBill);
    const same = within(panel).getByRole('radio', { name: 'Same state: CGST 9% + SGST 9%' });
    const other = within(panel).getByRole('radio', { name: 'Other state: IGST 18%' });
    expect(same).not.toBeChecked();
    expect(other).not.toBeChecked();
    expect(within(panel).getByText('Changes Lines 1–2')).toBeVisible();
    expect(screen.getAllByLabelText('CGST %').map(input => (input as HTMLInputElement).value)).toEqual(['0', '0']);
    expect(screen.getByLabelText('Reported CGST')).toHaveValue(0);
    expect(api.updatePharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();

    fireEvent.click(same);
    fireEvent.click(within(panel).getByRole('button', { name: /^Apply \d+ fix/ }));
    expect(await screen.findByText(/applied\. Stock has not changed\./)).toBeInTheDocument();
    expect(api.updatePharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
    expect(screen.getAllByLabelText('CGST %').map(input => (input as HTMLInputElement).value)).toEqual(['9', '9']);
    expect(screen.queryByLabelText('Reported CGST')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Reported GST total')).toHaveValue(270);

    await confirm();
    const payload = await savedPayload();
    expect(screen.queryByText(/differs from the calculated amount/)).not.toBeInTheDocument();
    const expectedGst = oneRateBill.items.map(line => Math.round(line.taxableAmount * 0.09 * 2 * 100) / 100);
    expect(payload.items.map((line: any) => line.gstAmount)).toEqual(expectedGst);
    expect(payload.totalGst).toBe(oneRateBill.totalGst);
  });

  it('lets one pick mark a product value line total as not printed, and the first Confirm goes through', async () => {
    const panel = await openSaved(productValueBill);
    const bill = within(panel).getByRole('radio', { name: 'Bill: 1000.00' });
    const calculated = within(panel).getByRole('radio', { name: 'Calculated: not printed, 1008.00' });
    expect(bill).not.toBeChecked();
    expect(calculated).not.toBeChecked();

    fireEvent.click(calculated);
    fireEvent.click(within(panel).getByRole('button', { name: /^Apply \d+ fix/ }));
    expect(await screen.findByText(/applied\. Stock has not changed\./)).toBeInTheDocument();

    await confirm();
    const payload = await savedPayload();
    expect(screen.queryByText(/differs from the calculated amount/)).not.toBeInTheDocument();
    expect(payload.items[0].lineTotal).toBe(900 + 900 * 0.12);
  });
});

const rowWithUnreadAmounts = {
  ...item(1, 10, { productName: 'Testbalm Lip 15ML', packSize: '15ML', freeQuantity: 5, mrp: 899, purchaseRate: 761.86, discountPercent: 100, cgstPercent: 9, sgstPercent: 9 }),
  taxableAmount: 0, gstAmount: 0, lineTotal: 0, ocrFlags: ['missing_taxableAmount'],
};
const unreadAmountsBill = {
  ...oneRateBill, id: 'pinv-unread', invoiceNumber: 'SYN-379', grossAmount: 6626.66, taxableAmount: 6626.66, totalGst: 1192.8, totalCgst: 596.4, totalSgst: 596.4, netPayable: 7819.46,
  items: [rowWithUnreadAmounts],
};
const calculatedRow = { taxableAmount: 6626.66, gstAmount: 1192.8, lineTotal: 7819.46, ocrFlags: [] };

const nextStep = () => document.querySelector<HTMLElement>('[data-purchase-next-step]');
async function walkAndConfirm() {
  await waitFor(() => expect(nextStep()).toBeInTheDocument());
  for (let walked = 0; walked < 10 && ['next-check', 'go-to-fixes'].includes(nextStep()?.dataset.purchaseNextStep || ''); walked++) {
    await waitFor(() => expect(nextStep()).not.toHaveAttribute('aria-disabled'));
    fireEvent.click(nextStep()!);
  }
  await confirm();
}

async function correctDiscount() {
  fireEvent.change(await screen.findByLabelText('Disc %'), { target: { value: '13' } });
  fireEvent.change(screen.getByLabelText('Special %'), { target: { value: '0.02' } });
}

describe('a row whose amounts the scan did not read', () => {
  it('asks for a check in words, and Confirm posts the calculated amounts instead of comparing them with 0', async () => {
    api.createPharmacyPurchaseInvoiceDraft.mockImplementation(async (payload: any) => ({ ...payload, id: 'pinv-new', status: 'DRAFT', updatedAt: '2026-12-02T08:00:00.000Z' }));
    api.reviewPharmacyPurchaseInvoice.mockImplementation(async () => ({ ...unreadAmountsBill, id: 'pinv-new', status: 'REVIEWED' }));
    api.commitPharmacyPurchaseInvoiceStock.mockImplementation(async () => ({ ...unreadAmountsBill, id: 'pinv-new', status: 'STOCK_COMMITTED', stockCommittedAt: '2026-12-02T08:00:00.000Z' }));
    const scan = { ...unreadAmountsBill, id: undefined, updatedAt: undefined, status: undefined, invoiceDate: '2026-11-20', goodsReceivedDate: '2026-11-21',
      grossAmount: 0, taxableAmount: 0, totalGst: 0, totalCgst: 0, totalSgst: 0, netPayable: 0, ocrFlags: ['missing_taxableAmount', 'missing_netPayable'] };
    render(<PurchaseInvoiceWorkbench importedDraft={{ draft: scan }} />);
    await screen.findByDisplayValue('SYN-379');
    await correctDiscount();

    expect(screen.getAllByText('Line 1: The taxable amount was not read from the bill.').length).toBeGreaterThan(0);
    expect(screen.queryByText(/missing_taxableAmount/)).not.toBeInTheDocument();
    for (const label of ['Reported Taxable', 'Reported GST', 'Reported Line total', 'Reported Gross', 'Reported GST total', 'Reported CGST']) expect(screen.queryByLabelText(label)).not.toBeInTheDocument();
    expect(screen.getAllByText('Net payable is missing.').length).toBeGreaterThan(0);
    fireEvent.change(screen.getByLabelText('Reported Net payable'), { target: { value: '7819.46' } });
    expect(screen.queryByText(/Resolve the upload or unsupported invoice checks/)).not.toBeInTheDocument();

    await walkAndConfirm();
    await waitFor(() => expect(api.commitPharmacyPurchaseInvoiceStock).toHaveBeenCalled());
    const payload = api.createPharmacyPurchaseInvoiceDraft.mock.calls.at(-1)![0] as any;
    expect(payload.items[0]).toMatchObject(calculatedRow);
    expect(payload).toMatchObject({ grossAmount: 6626.66, taxableAmount: 6626.66, totalGst: 1192.8, netPayable: 7819.46, ocrFlags: [] });
  });

  it('drops the line GST sum mismatch of a draft saved with 0 once the row is corrected', async () => {
    const saved = { ...unreadAmountsBill, status: 'OCR_REVIEW_REQUIRED', unresolvedOcrFlags: 1,
      reconciliationIssues: ['Line taxable sum 0 does not match header taxable 6626.66', 'Line GST sum 0 does not match header GST 1192.8', 'Line total sum 0 does not match taxable+GST total'] };
    api.getPharmacyPurchaseInvoiceById.mockResolvedValue(saved);
    api.updatePharmacyPurchaseInvoiceDraft.mockImplementation(async (_id, payload: any) => ({ ...saved, ...payload, status: 'DRAFT', reconciliationIssues: [], unresolvedOcrFlags: 0, updatedAt: '2026-12-02T08:00:00.000Z' }));
    api.reviewPharmacyPurchaseInvoice.mockImplementation(async () => ({ ...saved, status: 'REVIEWED' }));
    api.commitPharmacyPurchaseInvoiceStock.mockImplementation(async () => ({ ...saved, status: 'STOCK_COMMITTED', stockCommittedAt: '2026-12-02T08:00:00.000Z' }));
    render(<PurchaseInvoiceWorkbench invoiceId={saved.id} />);
    await screen.findByRole('status', { name: 'Stock status' });
    await waitFor(() => expect(screen.getByLabelText('Disc %')).toBeEnabled());
    await screen.findByText(/Line GST sum 0/);
    await correctDiscount();

    await waitFor(() => expect(screen.queryByText(/Line GST sum 0/)).not.toBeInTheDocument());
    await walkAndConfirm();
    expect((await savedPayload()).items[0]).toMatchObject(calculatedRow);
  });

  it.each([
    ['read no row amounts', {}, {}],
    ['read the row GST and line total and no GST split', { gstAmount: 1192.8, lineTotal: 7819.46 }, { totalCgst: 0, totalSgst: 0 }],
  ])('posts a corrected bill after Save draft when the scan %s', async (_scan, rowReadings, billReadings) => {
    const stored = async (payload: any) => ({ ...payload, id: 'pinv-new', status: 'DRAFT', updatedAt: '2026-12-02T08:00:00.000Z' });
    api.createPharmacyPurchaseInvoiceDraft.mockImplementation(stored);
    api.updatePharmacyPurchaseInvoiceDraft.mockImplementation(async (_id, payload: any) => stored(payload));
    api.reviewPharmacyPurchaseInvoice.mockImplementation(async () => ({ ...unreadAmountsBill, id: 'pinv-new', status: 'REVIEWED' }));
    api.commitPharmacyPurchaseInvoiceStock.mockImplementation(async () => ({ ...unreadAmountsBill, id: 'pinv-new', status: 'STOCK_COMMITTED', stockCommittedAt: '2026-12-02T08:00:00.000Z' }));
    const scan = { ...unreadAmountsBill, ...billReadings, id: undefined, updatedAt: undefined, status: undefined, invoiceDate: '2026-11-20', goodsReceivedDate: '2026-11-21',
      items: [{ ...rowWithUnreadAmounts, ...rowReadings, discountPercent: 50 }] };
    render(<PurchaseInvoiceWorkbench importedDraft={{ draft: scan }} />);
    await screen.findByDisplayValue('SYN-379');
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await screen.findAllByText(/saved\. Stock not added\./);
    await correctDiscount();

    await walkAndConfirm();
    await waitFor(() => expect(api.commitPharmacyPurchaseInvoiceStock).toHaveBeenCalled());
    expect((await savedPayload()).items[0]).toMatchObject(calculatedRow);
  });
});
