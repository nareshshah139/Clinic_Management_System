import React from 'react';
import { render, screen, fireEvent, waitFor, within, configure } from '@testing-library/react';
import { PurchaseInvoiceWorkbench } from '@/components/pharmacy/PurchaseInvoiceWorkbench';
import { apiClient } from '@/lib/api';

configure({ asyncUtilTimeout: 10_000 });
jest.setTimeout(30_000);

let mockPurchaseAccess: Record<string, boolean> = {};
jest.mock('@/hooks/usePurchasePermissions', () => ({ usePurchasePermissions: () => ({ permissions: mockPurchaseAccess, loading: false, error: '' }) }));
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

type Item = { productName: string; packSize: string; hsnCode: string; batchNumber: string };
const line = (n: number, item: Partial<Item> = {}) => ({
  id: `line-${n}`, lineNumber: n, productName: 'TESTCREAM 50G', manufacturer: 'Testco', packSize: '50G', packUnitType: 'Tube',
  cgstPercent: 9, sgstPercent: 9, hsnCode: '33049990', batchNumber: `TB${n}`, expiryMonth: 12, expiryYear: 2028,
  quantityPurchased: 1, freeQuantity: 0, mrp: 200, purchaseRate: 100, taxableAmount: 100, gstAmount: 18, lineTotal: 118, ...item,
});
const invoice = (items: ReturnType<typeof line>[]) => ({
  id: 'pinv-kind', updatedAt: '2026-09-14T08:00:00.000Z', distributorName: 'Synthetic Distributors', distributorGstin: '36ABCDE1234F1Z1',
  distributorDlNo: 'DL-TEST', invoiceNumber: 'SYN-001', invoiceDate: '2026-05-01T00:00:00.000Z', goodsReceivedDate: '2026-05-02T00:00:00.000Z',
  billType: 'CASH' as const, status: 'DRAFT' as const, grossAmount: 100 * items.length, taxableAmount: 100 * items.length,
  totalGst: 18 * items.length, netPayable: 118 * items.length, unresolvedOcrFlags: 0, reconciliationIssues: [], items,
});

type Drug = { id: string; name: string; packSizeLabel: string; productKind: string; requiresPrescription: boolean; catalogIssues: string[] };
/**
 * A server in miniature: products start missing, a create saves a product, a match links a line (by batch) to one, and
 * the next product check answers from what is saved. `candidates` gives a line's suggestions while it is unresolved.
 */
function catalogue(candidates: (item: Item, saved: Drug[]) => { drug: Drug; mismatches?: string[] }[] = () => []) {
  const saved: Drug[] = [];
  const linked = new Map<string, Drug>();
  api.suggestPharmacyPurchaseMasterMatches.mockImplementation(async ({ items }: any) => ({
    matches: items.map((item: Item, lineIndex: number) => {
      const drug = linked.get(item.batchNumber);
      if (drug) return { lineIndex, ocr: item, candidates: [{ drug, score: 90, confidence: 'HIGH', mismatches: [] }], recommendedAction: 'MATCH_EXISTING', matchLabel: 'Same product', catalogueResolution: { state: 'ready', product: { id: drug.id, name: drug.name, packSizeLabel: drug.packSizeLabel, manufacturerName: 'Testco', price: 0 } } };
      const offered = candidates(item, saved).map(entry => ({ score: 20, confidence: 'LOW', mismatches: [], ...entry }));
      return { lineIndex, ocr: item, candidates: offered, recommendedAction: offered.length ? 'REVIEW_MATCHES' : 'CREATE_NEW', matchLabel: offered.length ? 'Possible match' : 'Not in inventory', catalogueResolution: { state: 'missing' } };
    }),
  }));
  api.confirmPharmacyPurchaseMaster.mockImplementation(async (body: any) => {
    if (body.action === 'CREATE_NEW') {
      const drug = { id: `created-${saved.length + 1}`, name: body.item.productName, packSizeLabel: body.item.packSize, productKind: body.catalog.productKind, requiresPrescription: false, catalogIssues: [] };
      saved.push(drug);
      linked.set(body.item.batchNumber, drug);
      return { action: 'CREATE_NEW', drug, linePatch: {} };
    }
    const drug = saved.find(entry => entry.id === body.drugId)!;
    linked.set(body.item.batchNumber, drug);
    return { action: 'MATCH_EXISTING', drug, linePatch: {} };
  });
  return { saved };
}

async function openBill(items: ReturnType<typeof line>[]) {
  api.getPharmacyPurchaseInvoiceById.mockResolvedValue(invoice(items));
  render(<PurchaseInvoiceWorkbench invoiceId="pinv-kind" />);
  await screen.findByRole('status', { name: 'Stock status' });
  await waitFor(() => expect(within(row(1)).getByText('Not in inventory')).toBeInTheDocument());
}
const row = (n: number) => screen.getByRole('group', { name: new RegExp(`^Line ${n} · `) });
const shortcut = (n: number) => within(row(n)).queryByRole('button', { name: /^Create as cosmetic \/ skin care/ });
const confirmations = () => api.confirmPharmacyPurchaseMaster.mock.calls.map(([body]) => body as any);

/** The catalog the four-click path sends: Create new item, kind Cosmetic, Create new item. */
async function createByKind(n: number) {
  fireEvent.click(within(row(n)).getAllByRole('button', { name: 'Create new item' })[0]);
  const kind = await within(row(n)).findByLabelText('Product kind');
  fireEvent.change(kind, { target: { value: 'COSMETIC' } });
  const form = kind.closest('details') as HTMLElement;
  fireEvent.click(within(form).getByRole('button', { name: 'Create new item' }));
  await waitFor(() => expect(within(row(n)).getByText(/^In inventory · /)).toBeInTheDocument());
  return confirmations().at(-1).catalog;
}

describe('one-press cosmetic creation in the product cell', () => {
  beforeEach(() => {
    jest.resetAllMocks();
    global.structuredClone = value => JSON.parse(JSON.stringify(value));
    global.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
    mockPurchaseAccess = { read: true, create: true, review: true, commit: true, automate: false, catalogDetails: true };
    api.get.mockResolvedValue([]);
    api.post.mockResolvedValue({});
    api.getPharmacyPurchaseInvoices.mockResolvedValue({ data: [] });
    api.getUnlinkedPurchaseDocuments.mockResolvedValue([]);
    sessionStorage.clear();
    (global as any).fetch = jest.fn();
  });

  it('creates identical lines 2 and 3 with one create and one server match, sending the catalog the kind select sends', async () => {
    catalogue();
    await openBill([line(1, { productName: 'OTHERCREAM 30G', packSize: '30G' }), line(2), line(3)]);
    expect(within(row(2)).getByRole('button', { name: 'Create as cosmetic / skin care for lines 2, 3' })).toBeInTheDocument();
    expect(within(row(3)).getByRole('button', { name: 'Create as cosmetic / skin care for lines 2, 3' })).toBeInTheDocument();
    const kindCatalog = await createByKind(1);
    api.confirmPharmacyPurchaseMaster.mockClear();

    fireEvent.click(within(row(2)).getByRole('button', { name: 'Create as cosmetic / skin care for lines 2, 3' }));

    await waitFor(() => expect(within(row(3)).getByText('In inventory · TESTCREAM 50G')).toBeInTheDocument());
    expect(within(row(2)).getByText('In inventory · TESTCREAM 50G')).toBeInTheDocument();
    expect(confirmations()).toEqual([
      expect.objectContaining({ action: 'CREATE_NEW', catalog: kindCatalog, item: expect.objectContaining({ batchNumber: 'TB2' }) }),
      expect.objectContaining({ action: 'MATCH_EXISTING', drugId: 'created-2', item: expect.objectContaining({ batchNumber: 'TB3' }) }),
    ]);
    expect(confirmations()[1]).not.toHaveProperty('mismatchAcknowledged');
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
  });

  it('offers no shortcut for a medicine HSN, and nothing is created on load', async () => {
    catalogue();
    await openBill([line(1, { productName: 'TESTTAB 10', hsnCode: '30049099' })]);
    expect(within(row(1)).getAllByRole('button', { name: 'Create new item' })[0]).toBeInTheDocument();
    expect(shortcut(1)).not.toBeInTheDocument();
    expect(api.confirmPharmacyPurchaseMaster).not.toHaveBeenCalled();
  });

  it('gives the same name in packs 50G and 100G a button each', async () => {
    catalogue();
    await openBill([line(1), line(2, { packSize: '100G' })]);
    expect(shortcut(1)).toHaveAccessibleName('Create as cosmetic / skin care');
    expect(shortcut(2)).toHaveAccessibleName('Create as cosmetic / skin care');
  });

  it('offers no shortcut beside a product saved before this bill', async () => {
    const earlier: Drug = { id: 'earlier', name: 'TESTCREAM GEL 50G', packSizeLabel: '50G', productKind: 'COSMETIC', requiresPrescription: false, catalogIssues: [] };
    catalogue(() => [{ drug: earlier, mismatches: ['Product names differ'] }]);
    await openBill([line(1)]);
    expect(within(row(1)).getByText(/Possible match: TESTCREAM GEL 50G/)).toBeInTheDocument();
    expect(within(row(1)).getByRole('button', { name: 'Confirm Match' })).toBeInTheDocument();
    expect(shortcut(1)).not.toBeInTheDocument();
  });

  it('keeps the shortcut on a line whose only candidate is a differently named product created from this bill', async () => {
    catalogue((item, saved) => saved.filter(drug => drug.name.split(' ')[0] === item.productName.split(' ')[0]).map(drug => ({ drug, mismatches: ['Product names differ'] })));
    await openBill([line(1, { productName: 'TESTDERM CREME 200ML', packSize: '200ML' }), line(2, { productName: 'TESTDERM MOUSSANT 200ML', packSize: '200ML' })]);
    fireEvent.click(shortcut(1)!);
    await waitFor(() => expect(within(row(2)).getByText(/Possible match: TESTDERM CREME 200ML/)).toBeInTheDocument());
    expect(within(row(2)).getByRole('button', { name: 'Confirm Match' })).toBeInTheDocument();

    fireEvent.click(shortcut(2)!);

    await waitFor(() => expect(within(row(2)).getByText('In inventory · TESTDERM MOUSSANT 200ML')).toBeInTheDocument());
    expect(confirmations().map(body => [body.action, body.item.productName])).toEqual([['CREATE_NEW', 'TESTDERM CREME 200ML'], ['CREATE_NEW', 'TESTDERM MOUSSANT 200ML']]);
  });

  it('offers no shortcut when a product created from this bill has the same name', async () => {
    catalogue((item, saved) => saved.filter(drug => drug.name === item.productName).map(drug => ({ drug, mismatches: ['Pack sizes or types differ'] })));
    await openBill([line(1), line(2, { packSize: '100G' })]);
    fireEvent.click(shortcut(1)!);
    await waitFor(() => expect(within(row(2)).getByText(/Possible match: TESTCREAM 50G/)).toBeInTheDocument());
    expect(shortcut(2)).not.toBeInTheDocument();
  });

  it('shows the mismatch warning on line 3 and leaves it unresolved when the server refuses the match', async () => {
    catalogue();
    const create = api.confirmPharmacyPurchaseMaster.getMockImplementation()!;
    api.confirmPharmacyPurchaseMaster.mockImplementation(async (body: any) => {
      if (body.action === 'MATCH_EXISTING' && !body.mismatchAcknowledged) throw Object.assign(new Error('These look like different products. Confirm anyway?'), { status: 409, body: { code: 'PURCHASE_PRODUCT_MISMATCH', mismatches: ['Pack sizes or types differ'] } });
      return create(body);
    });
    await openBill([line(1), line(2)]);

    fireEvent.click(shortcut(1)!);

    await waitFor(() => expect(within(row(1)).getByText('In inventory · TESTCREAM 50G')).toBeInTheDocument());
    expect(within(row(2)).getByRole('alert')).toHaveTextContent('These look like different products');
    expect(within(row(2)).getByText('Not in inventory')).toBeInTheDocument();
    const compare = screen.getByRole('region', { name: 'Compare products' });
    expect(compare).toHaveTextContent('Pack sizes or types differ');
    expect(confirmations().filter(body => body.action === 'MATCH_EXISTING').every(body => !body.mismatchAcknowledged)).toBe(true);

    fireEvent.click(within(compare).getByRole('button', { name: 'Confirm this match' }));

    await waitFor(() => expect(within(row(2)).getByText('In inventory · TESTCREAM 50G')).toBeInTheDocument());
    expect(confirmations().at(-1)).toEqual(expect.objectContaining({ action: 'MATCH_EXISTING', drugId: 'created-1', mismatchAcknowledged: true }));
  });
});
