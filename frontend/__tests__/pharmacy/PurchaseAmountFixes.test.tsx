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
}

/** The reviewer verifies every row against the paper, then presses the final action once. */
async function confirm() {
  const name = /Confirm reviewed values & add stock|Confirm & post bill/;
  await waitFor(() => {
    for (let pressed = 0; pressed < 10; pressed++) {
      const verify = screen.queryAllByRole('button', { name: /^Verify (header|line \d+)$/ }).find(button => !button.hasAttribute('disabled'));
      if (!verify) break;
      fireEvent.click(verify);
    }
    expect(screen.getByRole('button', { name })).toBeEnabled();
    expect(screen.getByRole('button', { name })).not.toHaveAttribute('aria-disabled');
  });
  fireEvent.click(screen.getByRole('button', { name }));
}

const savedPayload = async () => {
  await waitFor(() => expect(api.updatePharmacyPurchaseInvoiceDraft).toHaveBeenCalled());
  return api.updatePharmacyPurchaseInvoiceDraft.mock.calls.at(-1)![1] as any;
};

const gstCells = () => screen.getAllByLabelText('GST %').map(input => (input as HTMLInputElement).value);

describe('amount fixes from the paper', () => {
  it('lets one pick set a bill-wide GST rate, and the first Confirm goes through', async () => {
    await openSaved(oneRateBill);
    const fix = await screen.findByRole('radiogroup', { name: 'Lines 1–2 · GST rate' });
    const same = within(fix).getByRole('radio', { name: 'Same state: CGST 9% + SGST 9%' });
    const other = within(fix).getByRole('radio', { name: 'Other state: IGST 18%' });
    expect(same).not.toBeChecked();
    expect(other).not.toBeChecked();
    expect(gstCells()).toEqual(['0+0', '0+0']);
    expect(screen.getByLabelText('Reported CGST')).toHaveValue('0.00');
    expect(api.updatePharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();

    fireEvent.click(same);
    expect(same).toBeChecked();
    expect(within(fix).getByRole('button', { name: 'undo' })).toBeInTheDocument();
    expect(api.updatePharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
    expect(gstCells()).toEqual(['9+9', '9+9']);
    expect(screen.getByLabelText('Reported CGST')).toHaveValue('');
    expect(screen.getByLabelText('Reported GST total')).toHaveValue('270.00');

    await confirm();
    const payload = await savedPayload();
    expect(screen.queryByText(/differs from the calculated amount/)).not.toBeInTheDocument();
    const expectedGst = oneRateBill.items.map(line => Math.round(line.taxableAmount * 0.09 * 2 * 100) / 100);
    expect(payload.items.map((line: any) => line.gstAmount)).toEqual(expectedGst);
    expect(payload.totalGst).toBe(oneRateBill.totalGst);
  });

  it('lets one pick mark a product value line total as not printed, and the first Confirm goes through', async () => {
    await openSaved(productValueBill);
    const line = screen.getByRole('group', { name: /^Line 1 · / });
    expect(within(line).getByLabelText('Reported Line total')).toHaveValue('1,000.00');
    expect(within(line).getByRole('button', { name: 'Verify line 1' })).toBeDisabled();
    expect(within(line).queryByRole('button', { name: /^→ 1,000\.00$/ })).not.toBeInTheDocument();

    fireEvent.click(await within(line).findByRole('button', { name: '→ 1,008.00 (not printed)' }));
    expect(within(line).getByLabelText('Reported Line total')).toHaveValue('');
    expect(within(line).getByText('1,000.00', { selector: 's' }).parentElement).toHaveTextContent('1,000.00 · not printed');
    expect(api.updatePharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();

    await confirm();
    const payload = await savedPayload();
    expect(screen.queryByText(/differs from the calculated amount/)).not.toBeInTheDocument();
    expect(payload.items[0].lineTotal).toBe(900 + 900 * 0.12);
  });
});
