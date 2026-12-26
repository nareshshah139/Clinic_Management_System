import React from 'react';
import { render, screen, fireEvent, act, within, configure, waitFor } from '@testing-library/react';
import { PurchaseInvoiceWorkbench } from '@/components/pharmacy/PurchaseInvoiceWorkbench';
import { focusPurchaseField } from '@/lib/purchase-invoice-review';
import { apiClient } from '@/lib/api';

configure({ asyncUtilTimeout: 10_000 });
jest.setTimeout(30_000);

let mockPurchaseAccess: Record<string, boolean> = { read: true, create: true, review: true, commit: true, automate: true };
jest.mock('@/hooks/usePurchasePermissions', () => ({ usePurchasePermissions: () => ({ permissions: mockPurchaseAccess, loading: false, error: '' }) }));
jest.mock('@/components/layout/dashboard-user-context', () => ({ useDashboardUser: () => ({ user: { id: 'user-1', branchId: 'branch-1' } }) }));
jest.mock('@/components/inventory/PurchaseDocumentActions', () => ({ PurchaseDocumentActions: () => null }));
jest.mock('@/components/pharmacy/PurchaseSourcePreview', () => ({
  ...jest.requireActual('@/components/pharmacy/PurchaseSourcePreview'),
  PurchaseSourcePreview: ({ document }: { document: { fileName: string } }) => <section aria-label="Original invoice and captured sources"><a href="#original" download={document.fileName}>Download</a></section>,
}));
jest.mock('@/lib/api', () => ({
  apiClient: {
    get: jest.fn(), post: jest.fn(), patch: jest.fn(),
    getPharmacyPurchaseInvoices: jest.fn(), getPharmacyPurchaseInvoiceById: jest.fn(), getUnlinkedPurchaseDocuments: jest.fn(),
    createPharmacyPurchaseInvoiceDraft: jest.fn(), updatePharmacyPurchaseInvoiceDraft: jest.fn(), suggestPharmacyPurchaseMasterMatches: jest.fn(),
    confirmPharmacyPurchaseMaster: jest.fn(), reviewPharmacyPurchaseInvoice: jest.fn(), reopenPharmacyPurchaseInvoiceReview: jest.fn(),
    commitPharmacyPurchaseInvoiceStock: jest.fn(), processPharmacyPurchaseInvoice: jest.fn(),
  },
}));
const api = apiClient as jest.Mocked<typeof apiClient>;

const supplier = { id: 'supplier-1', name: 'Apex Distributors', gstNumber: '36ABCDE1234F1Z5' };
const scan = { id: 'scan-1', fileName: 'scan.jpg', mimeType: 'image/jpeg', sizeBytes: 2048 };
const header = {
  distributorName: supplier.name, distributorAddress: '', distributorGstin: supplier.gstNumber, distributorDlNo: 'DL-TEST', distributorFoodLicense: '',
  invoiceNumber: 'APX-001', invoiceDate: '2026-05-01', goodsReceivedDate: '2026-05-01', billType: 'CASH', dueDate: '', eWayBillNo: '', casesTransport: '', lrNo: '',
  salesmanName: '', salesmanContact: '', buyerCode: '', doctorNameOrRegNo: '', urcCode: '', handwrittenNotes: '', source: 'MANUAL', tradeDiscount: '0',
  specialDiscount: '0', cashDiscount: '0', damageAdjustment: '0', visibilityAmount: '0', creditDebitAdjustment: '0', tcsAmount: '0', rounding: '0',
};
const line = {
  localId: 'seed-1', serialNumber: '1', productName: 'Azithral 500 Tablet', manufacturer: 'Alembic', packSize: '3', packUnitType: 'Strip', hsnCode: '3004', batchNumber: 'AZT2401',
  expiryMonth: '12', expiryYear: '2028', quantityPurchased: '1', freeQuantity: '0', mrp: '120', oldMrp: '', discountPercent: '0', specialDiscountPercent: '0',
  schemeAmount: '0', purchaseRate: '100', cgstPercent: '6', sgstPercent: '6', igstPercent: '0', ocrConfidence: '', ocrFlags: '',
};
const intake = (overrides: Record<string, unknown> = {}, payload: Record<string, unknown> = {}) => ({
  id: 'intake-1', requestKey: 'intake-key', channel: 'OCR', documentIds: [scan.id], updatedAt: '2026-05-01T00:00:00.000Z',
  payload: { header, lines: [line], editingId: null, headerFlags: '', ocrSummary: { fileName: scan.fileName, pageCount: 1, includedPageCount: 1 },
    originalAmounts: { grossAmount: 100, taxableAmount: 100, totalGst: 12, netPayable: 112 }, sourceDocument: scan, additionalSourceIds: [scan.id], workflowReceiptId: '', ...payload },
  ...overrides,
});


async function openIntake(saved = intake()) {
  api.get.mockImplementation(async (url: string) => (url === '/inventory/workspace/intake' ? [saved] : url.includes('/suppliers') ? [supplier] : []) as never);
  render(<PurchaseInvoiceWorkbench intakeId={saved.id} />);
  await screen.findByText('Saved supplier matched');
  await waitFor(() => expect(document.querySelector('[data-purchase-next-step]')).toBeInTheDocument());
}

beforeEach(() => {
  jest.resetAllMocks();
  global.structuredClone = value => JSON.parse(JSON.stringify(value));
  global.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  mockPurchaseAccess = { read: true, create: true, review: true, commit: true, automate: true };
  api.suggestPharmacyPurchaseMasterMatches.mockImplementation(async ({ items }: any) => ({ matches: items.map((item: any, lineIndex: number) => ({ lineIndex, ocr: item, candidates: [], recommendedAction: 'REVIEW_MATCHES', catalogueResolution: { state: 'ready', product: { id: `ready-${lineIndex}`, name: item.productName, packSizeLabel: item.packSize, manufacturerName: item.manufacturer, price: 0 } } })) }));
  api.post.mockResolvedValue({} as never);
  api.getPharmacyPurchaseInvoices.mockResolvedValue({ data: [] });
  api.getUnlinkedPurchaseDocuments.mockResolvedValue([]);
  sessionStorage.clear();
  localStorage.clear();
  (global as any).fetch = jest.fn();
});

const showTable = () => fireEvent.click(within(screen.getByRole('group', { name: 'Show products as' })).getByRole('button', { name: 'Table' }));
const lineTable = () => screen.getByRole('table', { name: 'Products on this bill' });
const detailsRow = () => document.getElementById('seed-1-details') as HTMLTableRowElement;

describe('the bill lines as a table', () => {
  it('starts as cards, and shows one editable row per product once staff pick Table', async () => {
    await openIntake();
    const card = () => document.querySelector('section[aria-label="Product line 1"]');
    expect(card()).toBeInTheDocument();
    expect(screen.queryByRole('table', { name: 'Products on this bill' })).not.toBeInTheDocument();

    showTable();

    expect(within(screen.getByRole('group', { name: 'Show products as' })).getByRole('button', { name: 'Table' })).toHaveAttribute('aria-pressed', 'true');
    expect(card()).not.toBeInTheDocument();
    const row = within(lineTable()).getByRole('row', { name: 'Product line 1' });
    expect(within(row).getByLabelText('Line 1 product')).toHaveValue('Azithral 500 Tablet');
    expect(within(row).getByLabelText('Line 1 batch')).toHaveValue('AZT2401');
    expect(within(row).getByLabelText('Line 1 expiry month')).toHaveValue(12);
    expect(within(row).getByLabelText('Line 1 rate')).toHaveValue(100);
    expect(within(row).getByLabelText('Line 1 stock unit')).toHaveValue('Strip');
    expect(within(row).getByText('₹112.00')).toBeInTheDocument();
  });

  it('keeps the same field ids as the cards, so the check links still reach each field', async () => {
    await openIntake();
    showTable();
    expect(document.getElementById('seed-1-product')).toBe(screen.getByLabelText('Line 1 product'));
    expect(document.getElementById('seed-1-qty')).toBe(screen.getByLabelText('Line 1 paid quantity'));
    expect(document.getElementById('seed-1-review')).toBe(within(lineTable()).getByRole('row', { name: 'Product line 1' }));
  });

  it('recalculates the line and bill totals as staff edit a cell', async () => {
    await openIntake();
    showTable();
    fireEvent.change(screen.getByLabelText('Line 1 paid quantity'), { target: { value: '2' } });
    const row = within(lineTable()).getByRole('row', { name: 'Product line 1' });
    expect(within(row).getByText('₹224.00')).toBeInTheDocument();
    const footer = lineTable().querySelector('tfoot') as HTMLElement;
    expect(footer).toHaveTextContent('1 product');
    expect(footer).toHaveTextContent('₹224.00');
  });

  it('keeps the less-used details in a row that opens from its button', async () => {
    await openIntake();
    showTable();
    const toggle = screen.getByRole('button', { name: 'Show more details for line 1' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(detailsRow()).not.toBeVisible();
    fireEvent.click(toggle);
    expect(screen.getByRole('button', { name: 'Hide more details for line 1' })).toHaveAttribute('aria-expanded', 'true');
    expect(detailsRow()).toBeVisible();
    expect(screen.getByLabelText('HSN')).toHaveValue('3004');
  });

  it('opens a closed details row when a check or fix jumps to a field inside it', async () => {
    await openIntake();
    showTable();
    expect(detailsRow()).not.toBeVisible();
    act(() => focusPurchaseField('seed-1-hsn'));
    expect(detailsRow()).toBeVisible();
    expect(screen.getByLabelText('HSN')).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Hide more details for line 1' })).toHaveAttribute('aria-expanded', 'true');
  });

  it('opens the details row by itself when a value in it is missing', async () => {
    await openIntake(intake({}, { lines: [{ ...line, hsnCode: '' }] }));
    showTable();
    expect(detailsRow()).toBeVisible();
  });

  it('marks a flagged cell with a visible word, not colour alone, and counts the line checks', async () => {
    await openIntake(intake({}, { lines: [{ ...line, ocrFlags: 'uncertain_batchNumber' }] }));
    showTable();
    const row = within(lineTable()).getByRole('row', { name: 'Product line 1' });
    const batch = within(row).getByLabelText('Line 1 batch');
    const state = document.getElementById(batch.getAttribute('aria-describedby') as string) as HTMLElement;
    expect(row).toContainElement(state);
    expect(state).toHaveTextContent(/Check|Correct/);
    expect(within(row).getByText(/^1 check$/)).toBeInTheDocument();
  });

  it('remembers the choice for the next bill', async () => {
    await openIntake();
    showTable();
    expect(localStorage.getItem('purchase-line-view')).toBe('table');
  });
});
