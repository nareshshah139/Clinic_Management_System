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

const misreadLineGstBill = {
  ...productValueBill, id: 'pinv-line-gst', invoiceNumber: 'SYN-020', netPayable: 1008,
  items: [{ ...productValueBill.items[0], gstAmount: 118, lineTotal: 1008 }],
};

const misreadFourLineBill = {
  ...productValueBill, id: 'pinv-line-gst-4', invoiceNumber: 'SYN-021', grossAmount: 3600, taxableAmount: 3600, totalGst: 432, totalCgst: 216, totalSgst: 216, netPayable: 4032,
  items: [1, 2, 3, 4].map(index => ({ ...productValueBill.items[0], id: `line-${index}`, lineNumber: index, batchNumber: `TB${index}`, productName: `Testcream ${index} 50G`,
    gstAmount: [1, 3, 4].includes(index) ? 118 : 108, lineTotal: 1008 })),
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
  return screen.findByRole('region', { name: 'Check before adding stock' });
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

const rowOfKey = (key: string) => document.querySelector<HTMLElement>(`li[data-row-key="${key}"], li[data-row-key$=":${key}"]`)!;

describe('a printed line amount that does not match its line', () => {
  it('is its own row on that line, Edit lands on that line\'s reported amount, and correcting it clears the row', async () => {
    await openSaved(misreadLineGstBill);
    const row = await waitFor(() => { const found = rowOfKey('reported'); expect(found).not.toBeNull(); return found; });
    expect(row).toHaveTextContent('Line 1');
    expect(row).toHaveTextContent('Printed GST differs from the calculated amount');
    expect(document.querySelector('li[data-row-key="header:bill-total"]')).toBeNull();
    fireEvent.click(within(row).getByRole('button', { name: /^Edit/ }));
    const input = screen.getByLabelText('Reported GST');
    expect(input).toHaveFocus();
    expect(input).toHaveValue(118);
    fireEvent.change(input, { target: { value: '108' } });
    await waitFor(() => expect(rowOfKey('reported')).toBeNull());
    await confirm();
    const payload = await savedPayload();
    expect(payload.items[0].gstAmount).toBe(108);
  });
});

describe('printed line amounts that do not match on several lines', () => {
  const group = () => { const found = rowOfKey('reported'); expect(found).not.toBeNull(); return found; };
  const reportedGst = () => screen.getAllByLabelText('Reported GST') as HTMLInputElement[];

  it('is one row that names the lines, and a chip lands on that line\'s reported amount without changing anything', async () => {
    const view = await openSaved(misreadFourLineBill);
    const row = await waitFor(group);
    expect(row).toHaveTextContent('Lines 1, 3, 4 · Printed amounts');
    expect(row).toHaveTextContent('3 printed amounts differ from the calculated amounts');
    expect(document.querySelectorAll('li[data-row-key$=":reported"]')).toHaveLength(1);
    expect(within(row).getAllByRole('button').map(button => button.textContent)).toEqual(['Line 1', 'Line 3', 'Line 4']);
    expect(within(view).queryByRole('button', { name: /^Accept \d+ suggested$/ })).not.toBeInTheDocument();
    fireEvent.click(within(row).getByRole('button', { name: 'Line 3' }));
    expect(reportedGst()[2]).toHaveFocus();
    expect(reportedGst().map(input => input.value)).toEqual(['118', '108', '118', '118']);
    expect(api.updatePharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
    expect(group()).toHaveTextContent('Lines 1, 3, 4 · Printed amounts');
  });

  it('drops each line from the row as its amount is corrected, then shows the last line as a row of its own', async () => {
    await openSaved(misreadFourLineBill);
    await waitFor(group);
    fireEvent.change(reportedGst()[2], { target: { value: '108' } });
    await waitFor(() => expect(group()).toHaveTextContent('Lines 1, 4 · Printed amounts'));
    fireEvent.change(reportedGst()[0], { target: { value: '108' } });
    await waitFor(() => expect(group()).toHaveTextContent('Line 4 · Printed amounts'));
    expect(within(group()).queryByRole('button', { name: 'Line 4' })).not.toBeInTheDocument();
    expect(group()).toHaveTextContent('Printed GST differs from the calculated amount');
    fireEvent.click(within(group()).getByRole('button', { name: /^Edit/ }));
    expect(reportedGst()[3]).toHaveFocus();
    fireEvent.change(reportedGst()[3], { target: { value: '108' } });
    await waitFor(() => expect(rowOfKey('reported')).toBeNull());
    await confirm();
    const payload = await savedPayload();
    expect(payload.items.map((line: any) => line.gstAmount)).toEqual([108, 108, 108, 108]);
  });
});

describe('amount fixes from the paper', () => {
  it('lets one click set a bill-wide GST rate, and the first Confirm goes through', async () => {
    const view = await openSaved(oneRateBill);
    const row = await waitFor(() => { const found = rowOfKey('lines:gst-rate'); expect(found).not.toBeNull(); return found; });
    const same = within(row).getByRole('button', { name: 'Same state: CGST 9% + SGST 9%' });
    const other = within(row).getByRole('button', { name: 'Other state: IGST 18%' });
    expect(same).not.toHaveAttribute('data-suggested', 'true');
    expect(other).not.toHaveAttribute('data-suggested', 'true');
    expect(within(view).queryByRole('button', { name: /^Accept \d+ suggested$/ })).not.toBeInTheDocument();
    expect(screen.getAllByLabelText('CGST %').map(input => (input as HTMLInputElement).value)).toEqual(['0', '0']);
    expect(screen.getByLabelText('Reported CGST')).toHaveValue(0);
    expect(api.updatePharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();

    fireEvent.click(same);
    expect(await screen.findByText(/applied\. Stock has not changed\./)).toBeInTheDocument();
    expect(api.updatePharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
    expect(screen.getAllByLabelText('CGST %').map(input => (input as HTMLInputElement).value)).toEqual(['9', '9']);
    expect(screen.queryByLabelText('Reported CGST')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Reported GST total')).toHaveValue(270);
    expect(rowOfKey('lines:gst-rate')).toBeNull();

    await confirm();
    const payload = await savedPayload();
    expect(screen.queryByText(/differs from the calculated amount/)).not.toBeInTheDocument();
    const expectedGst = oneRateBill.items.map(line => Math.round(line.taxableAmount * 0.09 * 2 * 100) / 100);
    expect(payload.items.map((line: any) => line.gstAmount)).toEqual(expectedGst);
    expect(payload.totalGst).toBe(oneRateBill.totalGst);
  });

  it('names the GST rate row on the main button, goes to its first chip, and one click there applies it', async () => {
    await openSaved(oneRateBill);
    const row = await waitFor(() => { const found = rowOfKey('lines:gst-rate'); expect(found).not.toBeNull(); return found; });
    const main = () => document.querySelector<HTMLElement>('[data-purchase-next-step]')!;
    await waitFor(() => expect(main()).not.toHaveAttribute('aria-disabled'));
    expect(main()).toHaveAccessibleName('Next check · 1 left');
    fireEvent.click(main());
    expect(within(row).getByRole('button', { name: 'Same state: CGST 9% + SGST 9%' })).toHaveFocus();
    expect(screen.getAllByLabelText('IGST %').map(input => (input as HTMLInputElement).value)).toEqual(['0', '0']);
    fireEvent.click(within(row).getByRole('button', { name: 'Other state: IGST 18%' }));
    expect(await screen.findByText(/applied\. Stock has not changed\./)).toBeInTheDocument();
    expect(screen.getAllByLabelText('IGST %').map(input => (input as HTMLInputElement).value)).toEqual(['18', '18']);
    expect(rowOfKey('lines:gst-rate')).toBeNull();
    await waitFor(() => expect(main()).toHaveAccessibleName('Confirm reviewed values & add stock'));
    expect(api.updatePharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
  });

  it('lets one click mark a product value line total as not printed, and the first Confirm goes through', async () => {
    const view = await openSaved(productValueBill);
    const row = await waitFor(() => { const found = rowOfKey('lineTotal'); expect(found).not.toBeNull(); return found; });
    expect(row).toHaveTextContent('1000.00');
    expect(row).toHaveTextContent('not printed, 1008.00');
    const calculated = within(row).getByRole('button', { name: /^Accept/ });
    expect(calculated).not.toHaveAttribute('data-suggested', 'true');
    expect(within(view).queryByRole('button', { name: /^Accept \d+ suggested$/ })).not.toBeInTheDocument();

    fireEvent.click(calculated);
    expect(await screen.findByText(/applied\. Stock has not changed\./)).toBeInTheDocument();
    expect(rowOfKey('lineTotal')).toBeNull();

    await confirm();
    const payload = await savedPayload();
    expect(screen.queryByText(/differs from the calculated amount/)).not.toBeInTheDocument();
    expect(payload.items[0].lineTotal).toBe(900 + 900 * 0.12);
  });

  it('keeps the bill\'s line total when the reviewer leaves the row alone, and Confirm stays refused', async () => {
    await openSaved(productValueBill);
    await waitFor(() => expect(rowOfKey('lineTotal')).not.toBeNull());
    const main = document.querySelector<HTMLElement>('[data-purchase-next-step]')!;
    expect(main).toHaveAttribute('data-purchase-next-step', 'next-check');
    expect(screen.queryByRole('button', { name: /Confirm reviewed values & add stock|Confirm & post bill/ })).not.toBeInTheDocument();
    expect(api.updatePharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
  });
});
