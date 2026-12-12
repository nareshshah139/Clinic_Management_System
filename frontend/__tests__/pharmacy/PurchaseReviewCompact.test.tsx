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

const supplier = { id: 'supplier-1', name: 'Apex Distributors', gstNumber: '36ABCDE1234F1Z1' };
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

const totalsRow = () => screen.getByRole('group', { name: 'Totals' });
const openMoreOptions = () => { const menu = screen.getByText('More options').closest('details')!; if (!menu.open) fireEvent.click(menu.querySelector('summary')!); return menu as HTMLElement; };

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
  (global as any).fetch = jest.fn();
});

describe('a scanned one-product bill that needs nothing from the reviewer', () => {
  it('shows the supplier and the agreeing bill total in the table, and no Finish this purchase card or restore notice', async () => {
    await openIntake();
    expect(screen.queryByRole('region', { name: 'Finish this purchase' })).not.toBeInTheDocument();
    expect(screen.queryByText(/Restored the saved intake/)).not.toBeInTheDocument();
    expect(within(screen.getByRole('group', { name: 'Bill header' })).getByLabelText('Distributor')).toHaveValue(supplier.name);
    expect(totalsRow()).toHaveAttribute('data-status', 'agree');
    expect(within(totalsRow()).getByRole('status')).toHaveTextContent('Totals agree with the bill');
    expect(within(totalsRow()).getByLabelText('Reported Net payable')).toHaveValue('112.00');
    expect(within(totalsRow()).getByLabelText('Reported Net payable')).toBeVisible();
  });

  it('puts the fallback actions and interrupted-import recovery under More options, where they still work', async () => {
    await openIntake();
    expect(screen.getByRole('button', { name: 'Enter complete invoice manually' })).not.toBeVisible();
    expect(screen.getByRole('button', { name: 'Recover interrupted import' })).not.toBeVisible();
    expect(screen.queryByLabelText('Interrupted import recovery')).not.toBeInTheDocument();
    const menu = openMoreOptions();
    expect(within(menu).getByRole('button', { name: 'Enter complete invoice manually' })).toBeVisible();
    expect(within(menu).getByRole('button', { name: 'Save & Process' })).toBeEnabled();
    expect(within(menu).getByRole('button', { name: 'Enter complete invoice manually' })).toBeEnabled();
    expect(within(menu).getByRole('button', { name: 'Reject this upload' })).toBeEnabled();
    fireEvent.click(within(menu).getByRole('button', { name: 'Recover interrupted import' }));
    expect(screen.getByRole('textbox', { name: 'Import attempt ID' })).toBeVisible();
    await waitFor(() => expect(document.activeElement).toBe(document.getElementById('purchase-action-feedback')));
    expect(screen.queryByRole('button', { name: 'Recover interrupted import' })).not.toBeInTheDocument();
  });

  it('holds the fallback actions under More options for a user without automatic processing', async () => {
    mockPurchaseAccess = { read: true, create: true, review: true, commit: true, automate: false };
    await openIntake();
    const menu = openMoreOptions();
    expect(within(menu).queryByRole('button', { name: 'Save & Process' })).not.toBeInTheDocument();
    expect(within(menu).getByRole('button', { name: 'Reject this upload' })).toBeEnabled();
  });

  it('shows the download only once when the original invoice panel offers it, and keeps it otherwise', async () => {
    await openIntake();
    expect(screen.getByText('Original file saved')).toBeVisible();
    expect(screen.getByRole('link', { name: /Download original: scan.jpg/ })).toBeVisible();
    expect(screen.queryByLabelText('Original invoice and captured sources')).not.toBeInTheDocument();
  });

  it('drops the Original file saved block when the Whole bill viewer offers the same document', async () => {
    mockPurchaseAccess = { ...mockPurchaseAccess, sourceHighlights: true };
    await openIntake();
    expect(screen.queryByText('Original file saved')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Original invoice and captured sources')).not.toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'Whole bill' })[0]);
    const viewer = await screen.findByRole('dialog', { name: 'Whole bill' });
    expect(within(viewer).getByLabelText('Original invoice and captured sources')).toBeInTheDocument();
    expect(within(viewer).getByRole('link', { name: 'Download' })).toBeInTheDocument();
  });

  it('names the file and its pages only when some pages were left out', async () => {
    await openIntake();
    expect(screen.queryByText(/extracted from/)).not.toBeInTheDocument();
  });
});

describe('a scanned bill whose product is not saved yet', () => {
  it('raises no Finish this purchase card for the product check alone, and keeps Fix products under More options', async () => {
    api.suggestPharmacyPurchaseMasterMatches.mockImplementation(async ({ items }: any) => ({ matches: items.map((item: any, lineIndex: number) => ({
      lineIndex, ocr: item, candidates: [], recommendedAction: 'CREATE_NEW', catalogueResolution: { state: 'missing' } })) }) as never);
    await openIntake();
    await waitFor(() => expect(api.suggestPharmacyPurchaseMasterMatches).toHaveBeenCalled());
    const menu = openMoreOptions();
    expect(await within(menu).findByRole('button', { name: 'Fix products on this invoice' })).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Finish this purchase' })).not.toBeInTheDocument();
  });
});

describe('a scanned bill whose reading left pages out', () => {
  it('says how many pages were read', async () => {
    await openIntake(intake({}, { ocrSummary: { fileName: scan.fileName, pageCount: 3, includedPageCount: 2 } }));
    expect(screen.getByText(/extracted from 2 of 3 pages/)).toBeVisible();
  });
});

describe('a bill that needs the reviewer', () => {
  it('shows a printed total that differs on the totals row, and agrees once the reviewer corrects it', async () => {
    await openIntake(intake({}, { originalAmounts: { grossAmount: 100, taxableAmount: 100, totalGst: 12, netPayable: 130 } }));
    expect(totalsRow()).toHaveAttribute('data-status', 'differ');
    expect(within(totalsRow()).getByRole('status')).toHaveTextContent(/Totals differ.*Net payable/);
    expect(within(totalsRow()).getByText('lines 112.00')).toBeVisible();
    fireEvent.change(screen.getByLabelText('Reported Net payable'), { target: { value: '112' } });
    expect(totalsRow()).toHaveAttribute('data-status', 'agree');
    expect(within(totalsRow()).getByRole('status')).toHaveTextContent('Totals agree with the bill');
  });

  it('shows the difference when the reviewer breaks the match, and a reported amount that is not an amount', async () => {
    await openIntake();
    fireEvent.change(screen.getByLabelText('Reported Net payable'), { target: { value: '115' } });
    expect(totalsRow()).toHaveAttribute('data-status', 'differ');
    fireEvent.change(screen.getByLabelText('Reported Net payable'), { target: { value: 'abc' } });
    expect(totalsRow()).toHaveAttribute('data-status', 'differ');
    expect(within(totalsRow()).getByRole('status')).toHaveTextContent(/Reported Net payable: enter a non-negative amount/);
  });

  it('treats a printed total within the tolerance as informational and agrees', async () => {
    await openIntake(intake({}, { originalAmounts: { grossAmount: 100, taxableAmount: 100, totalGst: 12, netPayable: 112.5 } }));
    expect(totalsRow()).toHaveAttribute('data-status', 'agree');
    expect(within(totalsRow()).getByText(/within Rs 1 \(−0\.50\)/)).toBeVisible();
  });

  it('keeps a missing printed total unknown and shows what the lines add up to', async () => {
    await openIntake(intake({}, { originalAmounts: null }));
    expect(within(totalsRow()).getByLabelText('Reported Net payable')).toHaveValue('');
    expect(within(totalsRow()).getByText('not printed · lines 112.00')).toBeVisible();
  });

  it('opens the totals detail before a check or fix focuses a field inside it', async () => {
    await openIntake();
    const detail = document.getElementById('totals-detail') as HTMLDetailsElement;
    expect(detail.open).toBe(false);
    act(() => focusPurchaseField('tcs-amount'));
    expect(detail.open).toBe(true);
    expect(screen.getByLabelText('TCS')).toHaveFocus();
  });
});
