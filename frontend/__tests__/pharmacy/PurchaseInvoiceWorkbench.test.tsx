import React from 'react';
import { render, screen, fireEvent, waitFor, act, within, configure } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PurchaseInvoiceWorkbench } from '@/components/pharmacy/PurchaseInvoiceWorkbench';
import { apiClient } from '@/lib/api';
import oneLineExtract from '../fixtures/purchase-one-line-extract.json';
import tenLineExtract from '../fixtures/purchase-ten-line-extract.json';

configure({ asyncUtilTimeout: 10_000 });
jest.setTimeout(30_000);

const showAllProducts = () => { const button = screen.queryByRole('button', { name: /^Show (all \d+ products|product)$/ }); if (button) fireEvent.click(button); };

let mockPurchaseAccess = { read: true, create: true, review: true, commit: true, automate: true };
jest.mock('@/hooks/usePurchasePermissions', () => ({ usePurchasePermissions: () => ({ permissions: mockPurchaseAccess, loading: false, error: '' }) }));

jest.mock('@/components/layout/dashboard-user-context', () => ({
  useDashboardUser: () => ({ user: { id: 'user-1', branchId: 'branch-1' } }),
}));

jest.mock('@/components/inventory/PurchaseDocumentActions', () => ({ PurchaseDocumentActions: () => null }));

jest.mock('@/lib/api', () => ({
  apiClient: {
    get: jest.fn(),
    post: jest.fn(),
    patch: jest.fn(),
    getClinicDetails: jest.fn(),
    getPharmacyPurchaseInvoices: jest.fn(),
    getPharmacyPurchaseInvoiceById: jest.fn(),
    getUnlinkedPurchaseDocuments: jest.fn(),
    createPharmacyPurchaseInvoiceDraft: jest.fn(),
    updatePharmacyPurchaseInvoiceDraft: jest.fn(),
    suggestPharmacyPurchaseMasterMatches: jest.fn(),
    confirmPharmacyPurchaseMaster: jest.fn(),
    reviewPharmacyPurchaseInvoice: jest.fn(),
    reopenPharmacyPurchaseInvoiceReview: jest.fn(),
    commitPharmacyPurchaseInvoiceStock: jest.fn(),
    processPharmacyPurchaseInvoice: jest.fn(),
  },
}));

const api = apiClient as jest.Mocked<typeof apiClient>;

const draftInvoice = {
  id: 'pinv-1',
  updatedAt: '2026-09-14T08:00:00.000Z',
  distributorName: 'Apex Distributors',
  distributorGstin: '36ABCDE1234F1Z5',
  distributorDlNo: 'DL-TEST',
  invoiceNumber: 'APX-001',
  invoiceDate: '2026-05-01T00:00:00.000Z',
  goodsReceivedDate: '2026-05-02T00:00:00.000Z',
  billType: 'CASH' as const,
  status: 'DRAFT' as const,
  grossAmount: 100,
  taxableAmount: 100,
  totalGst: 12,
  netPayable: 112,
  unresolvedOcrFlags: 0,
  reconciliationIssues: [],
  items: [
    {
      id: 'line-1',
      lineNumber: 1,
      productName: 'Azithral 500 Tablet',
      manufacturer: 'Alembic',
      packSize: 'Strip of 3',
      packUnitType: 'Strip',
      cgstPercent: 6,
      sgstPercent: 6,
      hsnCode: '3004',
      batchNumber: 'AZT2401',
      expiryMonth: 12,
      expiryYear: 2027,
      quantityPurchased: 1,
      freeQuantity: 0,
      mrp: 120,
      purchaseRate: 100,
      taxableAmount: 100,
      gstAmount: 12,
      lineTotal: 112,
    },
  ],
};

function renderSavedInvoice(invoice: any = draftInvoice) {
  api.getPharmacyPurchaseInvoiceById.mockResolvedValueOnce(invoice);
  return render(<PurchaseInvoiceWorkbench invoiceId={invoice.id} />);
}

async function editSelectedInvoice() {
  await screen.findByRole('status', { name: 'Stock status' });
  await screen.findAllByLabelText('Batch');
}

function saveCurrentInvoice() {
  if (!screen.queryByRole('button', { name: /^Save draft$/ })) fireEvent.click(screen.getByRole('link', { name: 'Type instead' }));
  fireEvent.click(screen.getByRole('button', { name: /^Save draft$/ }));
}

function processCurrentInvoice() {
  const summary = screen.queryByText('More options') || screen.getByText('Automatic processing');
  if (!(summary.parentElement as HTMLDetailsElement).open) fireEvent.click(summary);
  fireEvent.click(screen.getByRole('button', { name: 'Save & Process' }));
}

async function giveRecoveryReason(reason: string) {
  const dialog = await screen.findByRole('alertdialog', { name: 'Recover the interrupted import?' });
  const recover = within(dialog).getByRole('button', { name: 'Recover import' });
  expect(recover).toBeDisabled();
  fireEvent.change(within(dialog).getByRole('textbox', { name: 'What interrupted the import?' }), { target: { value: reason } });
  fireEvent.click(recover);
}

function importAutomatically() {
  fireEvent.click(screen.getByText('Automatic import'));
  fireEvent.click(screen.getByRole('button', { name: 'Import & Add Stock' }));
}

const checklist = () => screen.findByRole('region', { name: 'Check before adding stock' });
const table = () => screen.getByRole('region', { name: 'Check before adding stock' });
const rowTitles = () => Array.from(table().querySelectorAll('li[data-row-key]')).map(item => `${item.getAttribute('data-row-key')} :: ${item.textContent}`).join('\n');
const rowOf = (title: string) => {
  const found = within(table()).queryByText(title);
  if (!found) throw new Error(`No row titled "${title}". Rows:\n${rowTitles()}`);
  return found.closest('li') as HTMLElement;
};
const findRow = async (title: string) => { await waitFor(() => rowOf(title)); return rowOf(title); };
const ROW_NOTE_UNSURE_ONE = 'The scan was unsure of 1 value. It is kept as read when you add stock.';
const unsureOf = (count: number) => `The scan was unsure of ${count} values. They are kept as read when you add stock.`;
const unsureNote = (count: number) => (count === 1 ? ROW_NOTE_UNSURE_ONE : unsureOf(count));
const compareRow = () => within(table()).queryByText('Compare with the bill')?.closest('li') ?? null;
const expectUnsure = (count: number) => { if (count === 0) expect(compareRow()).toBeNull(); else expect(compareRow()).toHaveTextContent(unsureNote(count)); };
const leftToFix = (count: number) => expect(table()).toHaveTextContent(`${count} left to fix`);

const nextStepButton = () => document.querySelector<HTMLElement>('[data-purchase-next-step]');

function expectPostingBlocked() {
  const posting = screen.queryByRole('button', { name: /^(Confirm reviewed values & add stock|Confirm & post bill)$/ });
  if (posting) expect(posting).toBeDisabled();
  else expect(nextStepButton()).toHaveAttribute('data-purchase-next-step', expect.stringMatching(/^(apply-fixes|next-check)$/));
}

const ready = async (name: RegExp) => {
  await waitFor(() => expect(screen.getByRole('button', { name })).toBeEnabled());
  await waitFor(() => expect(screen.getByRole('button', { name })).not.toHaveAttribute('aria-disabled'));
  return screen.getByRole('button', { name });
};

const reviewConfirmation = () => ready(/Confirm reviewed values & add stock|Confirm & post bill/);

const reviewOnlyConfirmation = () => ready(/^(Mark Reviewed|Confirm reviewed values & mark reviewed)$/);

describe('PurchaseInvoiceWorkbench', () => {
  beforeEach(() => {
    jest.resetAllMocks();
    global.structuredClone = value => JSON.parse(JSON.stringify(value));
    global.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
    mockPurchaseAccess = { read: true, create: true, review: true, commit: true, automate: true };
    api.get.mockResolvedValue([]);
    api.suggestPharmacyPurchaseMasterMatches.mockImplementation(async ({ items }: any) => ({ matches: items.map((item: any, lineIndex: number) => ({ lineIndex, ocr: item, candidates: [], recommendedAction: 'REVIEW_MATCHES', catalogueResolution: { state: 'ready', product: { id: `ready-${lineIndex}`, name: item.productName, packSizeLabel: item.packSize, manufacturerName: item.manufacturer, price: 0 } } })) }));
    api.post.mockImplementation(async (url, body: any) => url === '/inventory/workspace/intake' ? { ...body, id: 'intake-1', version: 1 } : {});
    api.createPharmacyPurchaseInvoiceDraft.mockResolvedValue(draftInvoice);
    api.updatePharmacyPurchaseInvoiceDraft.mockResolvedValue(draftInvoice);
    sessionStorage.clear();
    api.getPharmacyPurchaseInvoices.mockResolvedValue({ data: [] });
    api.getPharmacyPurchaseInvoiceById.mockReset().mockResolvedValue(draftInvoice);
    api.getUnlinkedPurchaseDocuments.mockResolvedValue([]);
    api.processPharmacyPurchaseInvoice.mockReset().mockImplementation(async () => ({
      invoice: await (api.updatePharmacyPurchaseInvoiceDraft.mock.results.at(-1)?.value || api.createPharmacyPurchaseInvoiceDraft.mock.results.at(-1)?.value) || draftInvoice,
      automation: { status: 'SAVED_FOR_REVIEW', issues: ['Line 1: OCR confidence must be at least 98% for automatic stock intake; review this line manually.'] },
    }));
    window.confirm = jest.fn(() => true);
    (global as any).fetch = jest.fn();
  });

  it.each(['new', 'saved'])('saves and adds stock from one explicit action for a %s invoice', async (kind) => {
    const saved = { ...draftInvoice, updatedAt: '2026-11-03T00:00:00Z' };
    const committed = { ...draftInvoice, status: 'STOCK_COMMITTED', stockCommittedAt: '2026-11-03T00:00:00Z', stockCommitReference: 'ONE-ACTION-STOCK' };
    api.createPharmacyPurchaseInvoiceDraft.mockResolvedValue(saved);
    api.updatePharmacyPurchaseInvoiceDraft.mockResolvedValue(saved);
    api.reviewPharmacyPurchaseInvoice.mockResolvedValue({ ...draftInvoice, status: 'REVIEWED' });
    api.commitPharmacyPurchaseInvoiceStock.mockResolvedValue(committed);
    api.getPharmacyPurchaseInvoiceById.mockResolvedValue(committed);
    if (kind === 'new') {
      render(<PurchaseInvoiceWorkbench importedDraft={{ draft: { ...draftInvoice, invoiceDate: '2026-05-01', goodsReceivedDate: '2026-05-02' } }} />);
    } else {
      renderSavedInvoice();
    }
    await screen.findByDisplayValue('APX-001');
    await reviewConfirmation();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm reviewed values & add stock' }));
    await waitFor(() => expect(screen.getByRole('status', { name: 'Stock status' })).toHaveTextContent('ONE-ACTION-STOCK'));
    expect(api.reviewPharmacyPurchaseInvoice).toHaveBeenCalledWith('pinv-1', expect.objectContaining({ expectedUpdatedAt: saved.updatedAt }));
    expect(api.commitPharmacyPurchaseInvoiceStock).toHaveBeenCalledTimes(1);
    expect(api.processPharmacyPurchaseInvoice).not.toHaveBeenCalled();
    expect(kind === 'new' ? api.createPharmacyPurchaseInvoiceDraft : api.updatePharmacyPurchaseInvoiceDraft).toHaveBeenCalledTimes(1);
  });

  it('keeps Save draft separate from posting even after final confirmation', async () => {
    renderSavedInvoice();
    await editSelectedInvoice();
    await reviewConfirmation();
    fireEvent.change(screen.getByLabelText('Batch'), { target: { value: 'DRAFT-BATCH' } });
    await reviewConfirmation();
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await screen.findByText(/Invoice APX-001 saved. Stock not added/);
    expect(api.updatePharmacyPurchaseInvoiceDraft).toHaveBeenCalledWith('pinv-1', expect.objectContaining({ items: [expect.objectContaining({ batchNumber: 'DRAFT-BATCH' })] }));
    expect(api.reviewPharmacyPurchaseInvoice).not.toHaveBeenCalled();
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
  });

  it('retains corrections and stops posting when the saved revision is stale', async () => {
    renderSavedInvoice({ ...draftInvoice, unresolvedOcrFlags: 1, ocrFlags: ['uncertain_distributorGstin'] });
    await editSelectedInvoice();
    expect(await screen.findByText('Compare with the bill')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Batch'), { target: { value: 'LOCAL-CORRECTION' } });
    api.updatePharmacyPurchaseInvoiceDraft.mockRejectedValueOnce(new Error('Invoice changed while editing'));
    await reviewConfirmation();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm reviewed values & add stock' }));
    await screen.findByText('Invoice changed while editing');
    expect(screen.getByLabelText('Batch')).toHaveValue('LOCAL-CORRECTION');
    expectPostingBlocked();
    expect(screen.queryByRole('navigation', { name: 'Invoice checks' })).not.toBeInTheDocument();
    expect(api.reviewPharmacyPurchaseInvoice).not.toHaveBeenCalled();
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
  });

  it('refreshes the newly saved invoice after review fails and retains its fields', async () => {
    const saved = { ...draftInvoice, id: 'new-review-id' };
    api.createPharmacyPurchaseInvoiceDraft.mockResolvedValue(saved);
    api.reviewPharmacyPurchaseInvoice.mockRejectedValueOnce(new Error('Review rejected by server'));
    api.getPharmacyPurchaseInvoiceById.mockResolvedValue(saved);
    render(<PurchaseInvoiceWorkbench importedDraft={{ draft: { ...draftInvoice, invoiceDate: '2026-05-01', goodsReceivedDate: '2026-05-02' } }} />);
    await screen.findByDisplayValue('APX-001');
    fireEvent.change(screen.getByLabelText('Batch'), { target: { value: 'RETAINED-BATCH' } });
    await reviewConfirmation();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm reviewed values & add stock' }));
    await screen.findByText('Review rejected by server');
    await waitFor(() => expect(api.getPharmacyPurchaseInvoiceById).toHaveBeenCalledWith('new-review-id'));
    expect(screen.getByLabelText('Batch')).toHaveValue('RETAINED-BATCH');
    expect(screen.getByRole('status', { name: 'Stock status' })).toHaveTextContent('Stock not added');
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
  });

  it('confirms stock for the exact new invoice when the commit response is lost', async () => {
    const saved = { ...draftInvoice, id: 'new-commit-id' };
    api.createPharmacyPurchaseInvoiceDraft.mockResolvedValue(saved);
    api.reviewPharmacyPurchaseInvoice.mockResolvedValue({ ...saved, status: 'REVIEWED' });
    api.commitPharmacyPurchaseInvoiceStock.mockRejectedValueOnce(new Error('Commit response lost'));
    api.getPharmacyPurchaseInvoiceById.mockResolvedValue({ ...saved, status: 'STOCK_COMMITTED', stockCommittedAt: '2026-11-03T00:00:00Z', stockCommitReference: 'NEW-ID-CONFIRMED' });
    render(<PurchaseInvoiceWorkbench importedDraft={{ draft: { ...draftInvoice, invoiceDate: '2026-05-01', goodsReceivedDate: '2026-05-02' } }} />);
    await screen.findByDisplayValue('APX-001');
    await reviewConfirmation();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm reviewed values & add stock' }));
    await waitFor(() => expect(screen.getByRole('status', { name: 'Stock status' })).toHaveTextContent('NEW-ID-CONFIRMED'));
    expect(api.getPharmacyPurchaseInvoiceById).toHaveBeenCalledWith('new-commit-id');
    expect(api.commitPharmacyPurchaseInvoiceStock).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Commit response lost')).not.toBeInTheDocument();
  });

  it('blocks writes after uncertain posting until status confirms a reviewed retry', async () => {
    api.reviewPharmacyPurchaseInvoice.mockResolvedValue({ ...draftInvoice, status: 'REVIEWED' });
    api.commitPharmacyPurchaseInvoiceStock.mockRejectedValueOnce(new Error('Commit response lost'));
    renderSavedInvoice();
    await editSelectedInvoice();
    api.getPharmacyPurchaseInvoiceById.mockRejectedValueOnce(new Error('Offline'));
    await reviewConfirmation();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm reviewed values & add stock' }));
    await waitFor(() => expect(screen.getByRole('status', { name: 'Stock status' })).toHaveTextContent('Stock status unknown'));
    expect(screen.getByLabelText('Batch')).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Save draft' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add stock' })).not.toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Invoice checks' })).not.toBeInTheDocument();
    api.getPharmacyPurchaseInvoiceById.mockResolvedValueOnce({ ...draftInvoice, status: 'REVIEWED' });
    fireEvent.click(screen.getByRole('button', { name: 'Refresh stock status' }));
    const retry = await screen.findByRole('button', { name: 'Add stock' });
    api.commitPharmacyPurchaseInvoiceStock.mockResolvedValueOnce({ ...draftInvoice, status: 'STOCK_COMMITTED', stockCommittedAt: '2026-11-03T00:00:00Z', stockCommitReference: 'REVIEWED-RETRY' });
    api.getPharmacyPurchaseInvoiceById.mockResolvedValue({ ...draftInvoice, status: 'STOCK_COMMITTED', stockCommittedAt: '2026-11-03T00:00:00Z', stockCommitReference: 'REVIEWED-RETRY' });
    fireEvent.click(retry);
    await waitFor(() => expect(screen.getByRole('status', { name: 'Stock status' })).toHaveTextContent('REVIEWED-RETRY'));
    expect(api.updatePharmacyPurchaseInvoiceDraft).toHaveBeenCalledTimes(1);
    expect(api.reviewPharmacyPurchaseInvoice).toHaveBeenCalledTimes(1);
    expect(api.commitPharmacyPurchaseInvoiceStock).toHaveBeenCalledTimes(2);
  });

  it('serializes repeated clicks across save review and commit', async () => {
    let finishSave!: (invoice: typeof draftInvoice) => void;
    api.updatePharmacyPurchaseInvoiceDraft.mockReturnValueOnce(new Promise(resolve => { finishSave = resolve; }));
    api.reviewPharmacyPurchaseInvoice.mockResolvedValue({ ...draftInvoice, status: 'REVIEWED' });
    api.commitPharmacyPurchaseInvoiceStock.mockResolvedValue({ ...draftInvoice, status: 'STOCK_COMMITTED', stockCommittedAt: '2026-11-03T00:00:00Z', stockCommitReference: 'SINGLE-COMMIT' });
    api.getPharmacyPurchaseInvoiceById.mockResolvedValue({ ...draftInvoice, status: 'STOCK_COMMITTED', stockCommittedAt: '2026-11-03T00:00:00Z', stockCommitReference: 'SINGLE-COMMIT' });
    renderSavedInvoice();
    await editSelectedInvoice();
    await reviewConfirmation();
    const post = screen.getByRole('button', { name: 'Confirm reviewed values & add stock' });
    fireEvent.click(post);
    fireEvent.click(post);
    expect(post).toBeDisabled();
    await act(async () => finishSave(draftInvoice));
    await waitFor(() => expect(screen.getByRole('status', { name: 'Stock status' })).toHaveTextContent('SINGLE-COMMIT'));
    expect(api.updatePharmacyPurchaseInvoiceDraft).toHaveBeenCalledTimes(1);
    expect(api.reviewPharmacyPurchaseInvoice).toHaveBeenCalledTimes(1);
    expect(api.commitPharmacyPurchaseInvoiceStock).toHaveBeenCalledTimes(1);
  });

  it('posts a receipt-linked bill with explicit earlier-stock wording', async () => {
    const linked = { ...draftInvoice, workflowReceiptId: 'receipt-1' };
    api.updatePharmacyPurchaseInvoiceDraft.mockResolvedValue(linked);
    api.reviewPharmacyPurchaseInvoice.mockResolvedValue({ ...linked, status: 'REVIEWED' });
    api.commitPharmacyPurchaseInvoiceStock.mockResolvedValue({ ...linked, status: 'STOCK_COMMITTED', stockCommittedAt: '2026-11-03T00:00:00Z', stockCommitReference: 'LINKED-BILL' });
    api.getPharmacyPurchaseInvoiceById.mockResolvedValue({ ...linked, status: 'STOCK_COMMITTED', stockCommittedAt: '2026-11-03T00:00:00Z', stockCommitReference: 'LINKED-BILL' });
    renderSavedInvoice(linked);
    await editSelectedInvoice();
    expect(await reviewConfirmation()).toHaveAccessibleName('Confirm & post bill');
    await reviewConfirmation();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm & post bill' }));
    await screen.findByText('Bill APX-001 posted. Stock received earlier · 0 added again.');
    expect(screen.getByRole('status', { name: 'Stock status' })).toHaveTextContent('Invoice posted · stock received earlier');
    expect(api.updatePharmacyPurchaseInvoiceDraft).toHaveBeenCalledWith('pinv-1', expect.objectContaining({ workflowReceiptId: 'receipt-1' }));
  });

  const cosglo = { id: 'cosglo', name: 'Cosglo New Cream', type: 'allopathy', productKind: 'MEDICINE', manufacturerName: 'Oaknet', packSizeLabel: '30 Gm', price: 100, composition1: '', category: '', dosageForm: '', strength: '', requiresPrescription: false, catalogIssues: ['composition1', 'category', 'dosageForm', 'strength'] };
  const cosgloMatches = (state = 'incomplete', count = 1) => ({ matches: Array.from({ length: count }, (_, lineIndex) => ({ lineIndex, ocr: {}, candidates: [], recommendedAction: 'REVIEW_MATCHES', catalogueResolution: { state, product: cosglo, ...(state === 'incomplete' ? { missingFields: ['composition1', 'category', 'dosageForm', 'strength'] } : {}) } })) });
  const cosgloInvoice = { ...draftInvoice, invoiceNumber: 'SB-26-56319', distributorName: 'Vasu Drugs', items: [{ ...draftInvoice.items[0], productName: 'Cosglo New Cream', manufacturer: 'Oaknet', packSize: '30 Gm', packUnitType: 'Tube' }] };

  it('shows the exact saved product blocker before review and focuses its first missing field', async () => {
    mockPurchaseAccess = { ...mockPurchaseAccess, catalogDetails: true, editProduct: true } as typeof mockPurchaseAccess;
    api.suggestPharmacyPurchaseMasterMatches.mockResolvedValue(cosgloMatches());
    renderSavedInvoice(cosgloInvoice);
    fireEvent.click(await screen.findByRole('button', { name: 'Add details for Line 1' }));
    const form = await screen.findByRole('region', { name: 'Edit saved product details' });
    await waitFor(() => expect(within(form).getByLabelText('Composition (required)')).toHaveFocus());
    expect(within(screen.getByRole('region', { name: 'Check before adding stock' })).getByText('Missing composition, category, dosage form, strength')).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: /I verified the invoice/ })).not.toBeInTheDocument();
    expect(api.reviewPharmacyPurchaseInvoice).not.toHaveBeenCalled();
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
  });

  it('retains product entries after PATCH failure and blocks approval', async () => {
    mockPurchaseAccess = { ...mockPurchaseAccess, catalogDetails: true, editProduct: true } as typeof mockPurchaseAccess;
    api.suggestPharmacyPurchaseMasterMatches.mockResolvedValue(cosgloMatches());
    api.patch.mockRejectedValue(new Error('Connection lost'));
    renderSavedInvoice(cosgloInvoice);
    fireEvent.click(await screen.findByRole('button', { name: 'Add details for Line 1' }));
    const form = screen.getByRole('region', { name: 'Edit saved product details' });
    fireEvent.change(within(form).getByLabelText('Product kind'), { target: { value: 'COSMETIC' } });
    fireEvent.change(within(form).getByLabelText('Category (required)'), { target: { value: 'Verified skin care' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save details and recheck invoice' }));
    await screen.findByText(/Product details could not be saved. Your entries are still here/);
    expect(within(form).getByLabelText('Category (required)')).toHaveValue('Verified skin care');
    expect(screen.queryByRole('checkbox', { name: /I verified the invoice/ })).not.toBeInTheDocument();
  });

  it('rechecks every shared product line and retries a failed check without PATCH or stock writes', async () => {
    mockPurchaseAccess = { ...mockPurchaseAccess, catalogDetails: true, editProduct: true } as typeof mockPurchaseAccess;
    let saved = false, checkFails = true;
    api.suggestPharmacyPurchaseMasterMatches.mockImplementation(async () => { if (saved && checkFails) throw new Error('Offline'); const response = cosgloMatches(saved ? 'ready' : 'incomplete', 2); if (saved) response.matches.forEach(match => { match.catalogueResolution.product = { ...cosglo, productKind: 'COSMETIC', type: 'cosmetic', category: 'Cosmetic', catalogIssues: [] }; }); return response; });
    api.patch.mockImplementation(async () => { saved = true; return { ...cosglo, productKind: 'COSMETIC', type: 'cosmetic', category: 'Cosmetic', catalogIssues: [] }; });
    renderSavedInvoice({ ...cosgloInvoice, items: [cosgloInvoice.items[0], { ...cosgloInvoice.items[0], id: 'line-2', lineNumber: 2 }] });
    fireEvent.click((await screen.findAllByRole('button', { name: 'Add details for Line 1' }))[0]);
    const form = screen.getAllByRole('region', { name: 'Edit saved product details' })[0];
    fireEvent.change(within(form).getByLabelText('Product kind'), { target: { value: 'COSMETIC' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save details and recheck invoice' }));
    await screen.findByText('Product details saved. Invoice check could not finish. Retry the check without saving again.');
    expect(api.suggestPharmacyPurchaseMasterMatches).toHaveBeenLastCalledWith({ items: expect.arrayContaining([expect.objectContaining({ productName: 'Cosglo New Cream' }), expect.objectContaining({ productName: 'Cosglo New Cream' })]), supplierGstin: '36ABCDE1234F1Z5' });
    checkFails = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry product check' }));
    await waitFor(() => expect(screen.queryByText('Product details saved. Invoice check could not finish. Retry the check without saving again.')).not.toBeInTheDocument());
    await waitFor(() => expect(screen.queryByText(/^Missing composition/)).not.toBeInTheDocument());
    const updatedForms = screen.getAllByRole('region', { name: 'Edit saved product details' });
    expect(within(updatedForms[1]).getByLabelText('Product kind')).toHaveValue('COSMETIC');
    expect(within(updatedForms[1]).getByLabelText('Category (required)')).toHaveValue('Cosmetic');
    expect(api.patch).toHaveBeenCalledTimes(1);
    expect(api.createPharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
    expect(api.updatePharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
    expect(api.reviewPharmacyPurchaseInvoice).not.toHaveBeenCalled();
    expect(api.processPharmacyPurchaseInvoice).not.toHaveBeenCalled();
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
  });

  it('copies an actionable product handoff without product-edit permission', async () => {
    mockPurchaseAccess = { ...mockPurchaseAccess, catalogDetails: true, editProduct: false } as typeof mockPurchaseAccess;
    const writeText = jest.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    api.suggestPharmacyPurchaseMasterMatches.mockResolvedValue(cosgloMatches());
    renderSavedInvoice(cosgloInvoice);
    await screen.findByText('Missing composition, category, dosage form, strength');
    fireEvent.click(screen.getByRole('button', { name: 'Copy handoff details' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(expect.stringContaining('Purchase SB-26-56319')));
    const text = writeText.mock.calls[0][0];
    expect(text).toContain('Supplier: Vasu Drugs'); expect(text).toContain('product ID cosglo'); expect(text).toContain('missing composition, category, dosage form, strength');
    expect(screen.queryByRole('button', { name: 'Save details and recheck invoice' })).not.toBeInTheDocument();
    expect(api.patch).not.toHaveBeenCalled();
  });

  it('checks catalogue readiness for review-only users without allowing edits', async () => {
    mockPurchaseAccess = { ...mockPurchaseAccess, create: false, review: true };
    api.suggestPharmacyPurchaseMasterMatches.mockResolvedValue(cosgloMatches());
    renderSavedInvoice(cosgloInvoice);
    await screen.findByText('Missing composition, category, dosage form, strength');
    expect(screen.getByRole('button', { name: 'Copy handoff details' })).toBeEnabled();
    expect(api.patch).not.toHaveBeenCalled();
  });

  it('keeps a complete suggestion without exact metadata unchecked', async () => {
    api.suggestPharmacyPurchaseMasterMatches.mockResolvedValue({ matches: [{ lineIndex: 0, ocr: {}, candidates: [{ drug: { ...cosglo, catalogIssues: [] }, score: 99 }], matchLabel: 'Same product', recommendedAction: 'MATCH_EXISTING' }] });
    renderSavedInvoice(cosgloInvoice);
    await screen.findByText('Products could not be checked.');
    expect(screen.queryByRole('checkbox', { name: /I verified the invoice/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry product check' })).toBeEnabled();
  });

  it('keeps the product name and the fields around it editable while the automatic product check runs', async () => {
    renderSavedInvoice(cosgloInvoice);
    await editSelectedInvoice();
    await reviewConfirmation();
    const checkWith = api.suggestPharmacyPurchaseMasterMatches.getMockImplementation()!;
    const releases: Array<() => void> = [];
    api.suggestPharmacyPurchaseMasterMatches.mockImplementation((request: any) => new Promise(resolve => { releases.push(() => resolve(checkWith(request))); }));
    const checksBefore = api.suggestPharmacyPurchaseMasterMatches.mock.calls.length;
    const user = userEvent.setup();
    showAllProducts();
    const product = screen.getByLabelText('Product');
    await user.click(product);
    await user.keyboard('A');
    await waitFor(() => expect(api.suggestPharmacyPurchaseMasterMatches).toHaveBeenCalledTimes(checksBefore + 1));
    expectPostingBlocked();
    expect(product).toBeEnabled();
    expect(product).toHaveFocus();
    await user.keyboard('bc');
    expect(product).toHaveValue('Cosglo New CreamAbc');
    expect(product).toHaveFocus();
    await user.tab();
    expect(screen.getByLabelText('Pack Size')).toHaveFocus();
    await user.keyboard('Z');
    expect(screen.getByLabelText('Pack Size')).toHaveValue('Z');
    expect(screen.getByLabelText('Goods Received')).toBeEnabled();
    await act(async () => { releases.splice(0).forEach(release => release()); });
    await waitFor(() => expect(api.suggestPharmacyPurchaseMasterMatches).toHaveBeenCalledTimes(checksBefore + 2));
    await act(async () => { releases.splice(0).forEach(release => release()); });
    await reviewConfirmation();
    expect(product).toHaveValue('Cosglo New CreamAbc');
    expect(api.createPharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
    expect(api.updatePharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
  }, 20000);

  it('keeps the product kind choice usable while the automatic product check runs', async () => {
    mockPurchaseAccess = { ...mockPurchaseAccess, catalogDetails: true } as typeof mockPurchaseAccess;
    renderSavedInvoice(cosgloInvoice);
    await editSelectedInvoice();
    await reviewConfirmation();
    const checkWith = api.suggestPharmacyPurchaseMasterMatches.getMockImplementation()!;
    const releases: Array<() => void> = [];
    api.suggestPharmacyPurchaseMasterMatches.mockImplementation((request: any) => new Promise(resolve => { releases.push(() => resolve(checkWith(request))); }));
    const checksBefore = api.suggestPharmacyPurchaseMasterMatches.mock.calls.length;
    const user = userEvent.setup();
    await user.click(await screen.findByText('Create new item', { selector: 'summary' }));
    const kind = within(screen.getByRole('region', { name: 'New product details' })).getByLabelText('Product kind');
    await user.selectOptions(kind, 'MEDICINE');
    await waitFor(() => expect(api.suggestPharmacyPurchaseMasterMatches).toHaveBeenCalledTimes(checksBefore + 1));
    expectPostingBlocked();
    expect(kind).toBeEnabled();
    await user.selectOptions(kind, 'COSMETIC');
    expect(kind).toHaveValue('COSMETIC');
    await act(async () => { releases.splice(0).forEach(release => release()); });
    await waitFor(() => expect(api.suggestPharmacyPurchaseMasterMatches).toHaveBeenCalledTimes(checksBefore + 2));
    await act(async () => { releases.splice(0).forEach(release => release()); });
  }, 20000);

  it('ignores a stale failed check after line identity changes and a newer check completes', async () => {
    let rejectOld!: (error: Error) => void;
    api.suggestPharmacyPurchaseMasterMatches.mockImplementationOnce(() => new Promise((_, reject) => { rejectOld = reject; })).mockResolvedValue(cosgloMatches());
    renderSavedInvoice(cosgloInvoice);
    await waitFor(() => expect(api.suggestPharmacyPurchaseMasterMatches).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByLabelText('Product'), { target: { value: 'Cosglo corrected name' } });
    await screen.findByText('Missing composition, category, dosage form, strength');
    await act(async () => { rejectOld(new Error('Old request failed')); });
    expect(screen.queryByText('Products could not be checked.')).not.toBeInTheDocument();
    expect(screen.getByText('Missing composition, category, dosage form, strength')).toBeInTheDocument();
    expect(screen.getByLabelText('Product')).toHaveValue('Cosglo corrected name');
  });

  it('keeps every typed field enabled while the automatic product check runs, so typing is not cut off after one letter', async () => {
    api.suggestPharmacyPurchaseMasterMatches.mockImplementation(() => new Promise(() => {}));
    renderSavedInvoice(draftInvoice);
    await waitFor(() => expect(api.suggestPharmacyPurchaseMasterMatches).toHaveBeenCalledTimes(1));
    const typed = ['Product', 'Pack Size', 'Stock unit', 'Batch', 'Paid Qty', 'Rate', 'MRP', 'Distributor', 'GSTIN', 'Invoice No.'];
    for (const label of typed) expect(screen.getByLabelText(label)).toBeEnabled();
    fireEvent.change(screen.getByLabelText('Stock unit'), { target: { value: 'Tube' } });
    await waitFor(() => expect(api.suggestPharmacyPurchaseMasterMatches).toHaveBeenCalledTimes(2));
    for (const label of typed) expect(screen.getByLabelText(label)).toBeEnabled();
    expect(screen.getByLabelText('Stock unit')).toHaveValue('Tube');
    expectPostingBlocked();
  });

  it('lets staff pick the stock unit from a list and marks it Verified only once a real unit is chosen', async () => {
    const flagged = { ...draftInvoice, status: 'OCR_REVIEW_REQUIRED', unresolvedOcrFlags: 1,
      items: [{ ...draftInvoice.items[0], packUnitType: '', ocrFlags: ['missing_packUnitType'] }] };
    renderSavedInvoice(flagged);
    const unit = await screen.findByRole('combobox', { name: 'Stock unit' });
    expect(within(unit).getAllByRole('option').map(option => option.textContent)).toEqual(expect.arrayContaining(['Strip', 'Bottle', 'Tube']));
    expect(unit).toHaveValue('');
    const status = () => document.getElementById(unit.getAttribute('aria-describedby') || 'none');
    expect(status()?.textContent).not.toBe('Verified');
    fireEvent.change(unit, { target: { value: 'Bottle' } });
    expect(unit).toHaveValue('Bottle');
    expect(status()).toHaveTextContent('Verified');
  });

  it.each([['STRIPS', 'Strip'], ['bottles', 'Bottle'], ['Tablet', 'Piece']])('shows the unit read from the invoice as %p already selected as %p', async (read, shown) => {
    renderSavedInvoice({ ...draftInvoice, items: [{ ...draftInvoice.items[0], packUnitType: read }] });
    fireEvent.click(await screen.findByRole('button', { name: 'Show product' }));
    expect(screen.getByRole('combobox', { name: 'Stock unit' })).toHaveValue(shown);
  });

  it('shows a unit read from the invoice that is not a stock unit as a missing choice, never as Verified', async () => {
    renderSavedInvoice({ ...draftInvoice, status: 'OCR_REVIEW_REQUIRED', unresolvedOcrFlags: 1,
      items: [{ ...draftInvoice.items[0], packUnitType: 'b', ocrFlags: ['uncertain_packUnitType'] }] });
    const unit = await screen.findByRole('combobox', { name: 'Stock unit' });
    expect(unit).toHaveValue('');
    expect(unit).toBeInvalid();
    expect(document.getElementById(unit.getAttribute('aria-describedby') || 'none')).toHaveTextContent('Needs correction');
  });

  it('lets staff go back to no unit after choosing one, and a blank unit reads Needs correction', async () => {
    const user = userEvent.setup();
    renderSavedInvoice({ ...draftInvoice, status: 'OCR_REVIEW_REQUIRED', unresolvedOcrFlags: 1,
      items: [{ ...draftInvoice.items[0], packUnitType: 'Strip', ocrFlags: ['uncertain_packUnitType'] }] });
    const unit = await screen.findByRole('combobox', { name: 'Stock unit' });
    const status = () => document.getElementById(unit.getAttribute('aria-describedby') || 'none');
    await user.selectOptions(unit, 'Tube');
    expect(status()).toHaveTextContent('Verified');
    await user.selectOptions(unit, 'Choose a unit');
    expect(unit).toHaveValue('');
    expect(unit).toBeInvalid();
    expect(status()).toHaveTextContent('Needs correction');
  });

  it.each([['ML', 'ML'], ['b', 'b'], ['syrup', 'Bottle'], ['STRIPS', 'Strip']])('shows the stored unit %p of a stock-added bill read-only as %p', async (stored, shown) => {
    renderSavedInvoice({ ...draftInvoice, status: 'STOCK_COMMITTED', stockCommittedAt: '2026-11-03T00:00:00Z', items: [{ ...draftInvoice.items[0], packUnitType: stored }] });
    await screen.findByRole('status', { name: 'Stock status' });
    const unit = screen.getByLabelText('Stock unit');
    expect(unit).toBeDisabled();
    expect(unit).toHaveValue(shown);
    expect(unit.tagName === 'SELECT' ? (unit as HTMLSelectElement).selectedOptions[0].textContent : (unit as HTMLInputElement).value).toBe(shown);
  });

  it('offers the stock unit correction once when a saved bill has an unusable unit', async () => {
    renderSavedInvoice({ ...draftInvoice, status: 'RECONCILIATION_FAILED',
      reconciliationIssues: ['Line 1: packUnitType must be a stock unit: Strip, Bottle, Tube, Vial, Ampoule, Syringe, Box, Pack, Kit, Piece'],
      items: [{ ...draftInvoice.items[0], packUnitType: 'Jar' }] });
    await editSelectedInvoice();
    const row = rowOf('Line 1 · Stock unit');
    expect(within(row).getAllByRole('button')).toHaveLength(1);
    expect(within(row).getByRole('button', { name: 'Accept Line 1 Stock unit' })).toBeEnabled();
    expect(within(row).getByText('Strip')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Correct line 1 stock unit' })).not.toBeInTheDocument();
  });

  it('opens a scanned bill with the stock unit the scan judged most likely ready to accept', async () => {
    const invoice = { ...draftInvoice, status: 'OCR_REVIEW_REQUIRED', unresolvedOcrFlags: 1,
      items: [{ ...draftInvoice.items[0], productName: 'Lacto Calamine Lotion', packSize: '120 ML', packUnitType: '', likelyPackUnitType: 'Bottle', ocrFlags: ['missing_packUnitType'] }] };
    api.getPharmacyPurchaseInvoices.mockResolvedValue({ data: [invoice] });
    renderSavedInvoice(invoice);
    await editSelectedInvoice();
    expect(within(rowOf('Line 1 · Stock unit')).getByText('Bottle')).toBeInTheDocument();
    fireEvent.click(await within(table()).findByRole('button', { name: 'Accept 1 suggested' }));
    expect(await screen.findByText('1 fix applied. Stock has not changed.')).toBeInTheDocument();
    expect(screen.getByLabelText('Stock unit')).toHaveValue('Bottle');
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
  });

  it('stops offering to accept the scanned stock unit once staff change the pack it was judged from', async () => {
    const invoice = { ...draftInvoice, status: 'OCR_REVIEW_REQUIRED', unresolvedOcrFlags: 1,
      items: [{ ...draftInvoice.items[0], productName: 'Lacto Calamine Lotion', packSize: '120 ML', packUnitType: '', likelyPackUnitType: 'Bottle', ocrFlags: ['missing_packUnitType'] }] };
    api.getPharmacyPurchaseInvoices.mockResolvedValue({ data: [invoice] });
    renderSavedInvoice(invoice);
    await editSelectedInvoice();
    expect(within(table()).getByRole('button', { name: 'Accept 1 suggested' })).toBeEnabled();
    fireEvent.change(screen.getByLabelText('Pack Size'), { target: { value: '1 Jar' } });
    await waitFor(() => expect(within(table()).queryByRole('button', { name: 'Accept 1 suggested' })).not.toBeInTheDocument());
    expect(screen.getByLabelText('Stock unit')).toHaveValue('');
  });

  it('ignores a stale product save after switching invoices without changing notice or focus', async () => {
    mockPurchaseAccess = { ...mockPurchaseAccess, catalogDetails: true, editProduct: true } as typeof mockPurchaseAccess;
    let finishSave!: (product: unknown) => void;
    api.patch.mockImplementation(() => new Promise(resolve => { finishSave = resolve; }));
    api.suggestPharmacyPurchaseMasterMatches.mockResolvedValue(cosgloMatches());
    const view = renderSavedInvoice(cosgloInvoice);
    fireEvent.click(await screen.findByRole('button', { name: 'Add details for Line 1' }));
    const form = screen.getByRole('region', { name: 'Edit saved product details' });
    fireEvent.change(within(form).getByLabelText('Product kind'), { target: { value: 'COSMETIC' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save details and recheck invoice' }));
    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1));
    const other = { ...draftInvoice, id: 'invoice-b', invoiceNumber: 'OTHER-002' };
    api.getPharmacyPurchaseInvoiceById.mockResolvedValue(other);
    api.suggestPharmacyPurchaseMasterMatches.mockResolvedValue({ matches: [{ lineIndex: 0, ocr: {}, candidates: [], recommendedAction: 'REVIEW_MATCHES', catalogueResolution: { state: 'ready', product: { id: 'other-product', name: 'Azithral 500 Tablet' } } }] });
    view.rerender(<PurchaseInvoiceWorkbench invoiceId="invoice-b" />);
    await screen.findByDisplayValue('OTHER-002');
    await act(async () => { finishSave({ ...cosglo, productKind: 'COSMETIC' }); });
    expect(screen.queryByText(/Product details saved/)).not.toBeInTheDocument();
    expect(screen.getByDisplayValue('OTHER-002')).toBeInTheDocument();
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
  });

  it.each(['review', 'review-and-commit'])('ignores an obsolete %s failure after a newer invoice edit', async mode => {
    let rejectReview!: (error: Error) => void;
    api.reviewPharmacyPurchaseInvoice.mockImplementation(() => new Promise((_, reject) => { rejectReview = reject; }));
    const view = renderSavedInvoice();
    await reviewConfirmation();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm reviewed values & add stock' }));
    await waitFor(() => expect(api.reviewPharmacyPurchaseInvoice).toHaveBeenCalledTimes(1));
    if (mode === 'review-and-commit') {
      api.getPharmacyPurchaseInvoiceById.mockResolvedValue({ ...draftInvoice, id: 'invoice-b', invoiceNumber: 'OTHER-002' });
      view.rerender(<PurchaseInvoiceWorkbench invoiceId="invoice-b" />);
      await screen.findByDisplayValue('OTHER-002');
    }
    const batch = screen.getByLabelText('Batch');
    fireEvent.change(batch, { target: { value: 'CORRECTED-BATCH' } });
    await reviewConfirmation();
    const checks = api.suggestPharmacyPurchaseMasterMatches.mock.calls.length;
    act(() => batch.focus());
    await act(async () => { rejectReview(Object.assign(new Error('Old catalogue failure'), { body: { code: 'PURCHASE_CATALOG_REVIEW_REQUIRED' } })); });
    expect(api.suggestPharmacyPurchaseMasterMatches).toHaveBeenCalledTimes(checks);
    expect(batch).toHaveValue('CORRECTED-BATCH');
    expect(batch).toHaveFocus();
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
  });

  it('keeps a newer review busy when an earlier review rejects', async () => {
    let rejectOld!: (error: Error) => void;
    let finishCurrent!: (value: unknown) => void;
    api.reviewPharmacyPurchaseInvoice
      .mockImplementationOnce(() => new Promise((_, reject) => { rejectOld = reject; }))
      .mockImplementationOnce(() => new Promise(resolve => { finishCurrent = resolve; }));
    api.getPharmacyPurchaseInvoiceById.mockResolvedValue({ ...draftInvoice, status: 'STOCK_COMMITTED', stockCommittedAt: '2026-11-03T00:00:00Z', stockCommitReference: 'CURRENT-REVIEW' });
    renderSavedInvoice();
    await reviewConfirmation();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm reviewed values & add stock' }));
    await waitFor(() => expect(api.reviewPharmacyPurchaseInvoice).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByLabelText('Batch'), { target: { value: 'CORRECTED-BATCH' } });
    await reviewConfirmation();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm reviewed values & add stock' }));
    await waitFor(() => expect(api.reviewPharmacyPurchaseInvoice).toHaveBeenCalledTimes(2));
    await act(async () => { rejectOld(Object.assign(new Error('Old catalogue failure'), { body: { code: 'PURCHASE_CATALOG_REVIEW_REQUIRED' } })); });
    expectPostingBlocked();
    expect(screen.getByRole('button', { name: 'Confirm reviewed values & add stock' })).toHaveAttribute('aria-busy', 'true');
    await act(async () => { finishCurrent({ ...draftInvoice, status: 'REVIEWED' }); });
    await waitFor(() => expect(screen.getByRole('status', { name: 'Stock status' })).toHaveTextContent('CURRENT-REVIEW'));
    expect(api.commitPharmacyPurchaseInvoiceStock).toHaveBeenCalledTimes(1);
  });

  it('retains entered product details and suppresses stale save feedback after another invoice correction', async () => {
    mockPurchaseAccess = { ...mockPurchaseAccess, catalogDetails: true, editProduct: true } as typeof mockPurchaseAccess;
    let finishSave!: (product: unknown) => void;
    api.patch.mockImplementation(() => new Promise(resolve => { finishSave = resolve; }));
    api.suggestPharmacyPurchaseMasterMatches.mockResolvedValue(cosgloMatches());
    renderSavedInvoice(cosgloInvoice);
    fireEvent.click(await screen.findByRole('button', { name: 'Add details for Line 1' }));
    const form = screen.getByRole('region', { name: 'Edit saved product details' });
    fireEvent.change(within(form).getByLabelText('Product kind'), { target: { value: 'COSMETIC' } });
    fireEvent.change(within(form).getByLabelText('Category (required)'), { target: { value: 'Verified skin care' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save details and recheck invoice' }));
    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByDisplayValue('SB-26-56319'), { target: { value: 'SB-CORRECTED' } });
    await act(async () => { finishSave({ ...cosglo, productKind: 'COSMETIC', category: 'Verified skin care' }); });
    expect(within(form).getByLabelText('Category (required)')).toHaveValue('Verified skin care');
    expect(screen.queryByText(/Product details saved/)).not.toBeInTheDocument();
    expect(screen.getByDisplayValue('SB-CORRECTED')).toBeInTheDocument();
  });

  it('copies an unsaved product handoff without inventing an invoice URL', async () => {
    const writeText = jest.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    api.suggestPharmacyPurchaseMasterMatches.mockResolvedValue(cosgloMatches());
    render(<PurchaseInvoiceWorkbench importedDraft={{ draft: cosgloInvoice }} />);
    await screen.findByText('Missing composition, category, dosage form, strength');
    fireEvent.click(screen.getByRole('button', { name: 'Copy handoff details' }));
    await waitFor(() => expect(writeText).toHaveBeenCalled());
    expect(writeText.mock.calls[0][0]).toContain('product-edit permission');
    expect(writeText.mock.calls[0][0]).not.toContain('/dashboard/inventory');
    expect(writeText.mock.calls[0][0]).not.toContain('open this link');
  });

  it('removes confirmed OCR warnings from the scan summary and keeps them cleared after restoring intake', async () => {
    const extraction = { fileName: 'approval.pdf', flags: ['uncertain_bill_type'] };
    (global.fetch as jest.Mock).mockResolvedValue({ ok: true, json: async () => ({
      draft: { ...draftInvoice, invoiceDate: '2026-05-01', goodsReceivedDate: '2026-05-02', ocrFlags: extraction.flags }, extraction,
    }) });
    const view = render(<PurchaseInvoiceWorkbench />);
    fireEvent.change(screen.getByLabelText('Upload invoice PDF or image'), { target: { files: [new File(['test'], 'approval.pdf', { type: 'application/pdf' })] } });
    fireEvent.click(screen.getByRole('button', { name: 'Scan bill' }));
    await screen.findByDisplayValue('APX-001');
    expect(within(table()).getByText('Bill · Payment')).toBeInTheDocument();
    const scrollIntoView = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = jest.fn();
    try {
      fireEvent.keyDown(screen.getByLabelText('Bill Type'), { key: 'ArrowDown' });
      fireEvent.click(await screen.findByRole('option', { name: 'Cash' }));
    } finally {
      HTMLElement.prototype.scrollIntoView = scrollIntoView;
    }
    expect(screen.queryByRole('button', { name: 'Confirm bill type checked' })).not.toBeInTheDocument();
    expect(screen.queryByText('Bill · Payment')).not.toBeInTheDocument();
    const recovered = JSON.parse(sessionStorage.getItem('purchase-intake:branch-1:user-1:new')!);
    expect(recovered.ocrSummary.flags).toEqual(['uncertain_bill_type']);
    expect(recovered.headerFlags).toBe('');
    view.unmount();
    render(<PurchaseInvoiceWorkbench />);
    await screen.findByDisplayValue('APX-001');
    expect(screen.queryByText('Bill · Payment')).not.toBeInTheDocument();
    saveCurrentInvoice();
    await waitFor(() => expect(api.createPharmacyPurchaseInvoiceDraft).toHaveBeenCalledWith(expect.objectContaining({ billType: 'CASH', ocrFlags: [] })));
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
  });

  it.each([
    ['PURCHASE_DUPLICATE_INVOICE', 'LSS7809', 'REVIEWED', 'Ready to add stock', 'An invoice with this supplier GSTIN and invoice number is already saved.'],
    ['PURCHASE_SOURCE_ALREADY_LINKED', 'A003906', 'DRAFT', 'Draft', 'This PDF or image is already attached to an existing invoice.'],
  ])('shows the actual %s blocker and saved status before opening the invoice', async (code, invoiceNumber, status, label, message) => {
    const existing = { ...draftInvoice, id: 'existing-1', invoiceNumber, status };
    api.updatePharmacyPurchaseInvoiceDraft.mockRejectedValueOnce(Object.assign(new Error(message), { status: 409, body: { code, message, existingInvoiceId: existing.id, existingInvoice: { id: existing.id, invoiceNumber, distributorName: existing.distributorName, status, workflowReceiptId: null } } }));
    renderSavedInvoice(); await editSelectedInvoice();
    fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'My correction' } });
    saveCurrentInvoice();
    const panel = await screen.findByRole('region', { name: 'Finish this purchase' });
    expect(within(panel).getByText(message)).toBeInTheDocument();
    expect(within(panel).getByText(`Existing invoice: ${invoiceNumber}`)).toBeInTheDocument();
    expect(within(panel).getByText(`Status: ${label}`)).toBeInTheDocument();
    const actions = screen.getByRole('region', { name: 'Invoice actions' });
    expect(within(actions).getByRole('alert')).toHaveTextContent(`Nothing addedAlready on ${invoiceNumber} · ${label}`);
    expect(within(actions).queryByRole('button', { name: 'Confirm reviewed values & add stock' })).not.toBeInTheDocument();
    expect(within(actions).queryByRole('button', { name: 'Save draft' })).not.toBeInTheDocument();
    expect(within(panel).queryByText(/then choose Confirm reviewed values/)).not.toBeInTheDocument();
    api.getPharmacyPurchaseInvoiceById.mockResolvedValueOnce(existing);
    fireEvent.click(within(actions).getByRole('button', { name: 'Open existing invoice' }));
    await screen.findByText('Compare with saved invoice');
    expect(api.getPharmacyPurchaseInvoiceById).toHaveBeenLastCalledWith(existing.id);
    expect(screen.getByLabelText('Notes')).toHaveValue('My correction');
    expect(api.updatePharmacyPurchaseInvoiceDraft).toHaveBeenCalledTimes(1);
    expect(api.createPharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
  });

  it('keeps local values when opening a duplicate and adopts only the explicitly selected editable record', async () => {
    const existing = { ...draftInvoice, id: 'existing-1', invoiceNumber: 'EXISTING', updatedAt: '2026-10-19T00:00:00Z', handwrittenNotes: 'Saved notes' };
    api.updatePharmacyPurchaseInvoiceDraft.mockRejectedValueOnce(Object.assign(new Error('Invoice already exists'), { status:409, requestId:'96bd0ce3-0000-4000-8000-000000000000', body:{ code:'PURCHASE_DUPLICATE_INVOICE', existingInvoiceId:'existing-1' } }));
    renderSavedInvoice(); await editSelectedInvoice();
    fireEvent.change(screen.getByLabelText('Notes'),{target:{value:'My correction'}});
    saveCurrentInvoice();
    await screen.findByRole('button',{name:'Open existing invoice'});
    api.getPharmacyPurchaseInvoiceById.mockResolvedValueOnce(existing);
    fireEvent.click(screen.getByRole('button',{name:'Open existing invoice'}));
    await screen.findByRole('button',{name:'Apply my corrections to this invoice'});
    expect(screen.getByLabelText('Notes')).toHaveValue('My correction');
    expect(api.updatePharmacyPurchaseInvoiceDraft).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button',{name:'Apply my corrections to this invoice'}));
    expect(screen.getByLabelText('Invoice No.')).toHaveValue('EXISTING');
    expect(screen.getByLabelText('Notes')).toHaveValue('My correction');
    expect(screen.queryByRole('checkbox', { name: /I verified the invoice/ })).not.toBeInTheDocument();
    saveCurrentInvoice();
    await waitFor(()=>expect(api.updatePharmacyPurchaseInvoiceDraft).toHaveBeenLastCalledWith('existing-1',expect.objectContaining({expectedUpdatedAt:existing.updatedAt,invoiceNumber:'EXISTING',handwrittenNotes:'My correction'})));
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
  });

  it('keeps draft saves clickable while the automatic product check that follows applying corrections is still running', async () => {
    const existing = { ...draftInvoice, id: 'existing-1', invoiceNumber: 'EXISTING', updatedAt: '2026-10-19T00:00:00Z', handwrittenNotes: null };
    api.updatePharmacyPurchaseInvoiceDraft.mockRejectedValueOnce(Object.assign(new Error('Invoice already exists'), { status:409, body:{ code:'PURCHASE_DUPLICATE_INVOICE', existingInvoiceId:'existing-1' } }));
    renderSavedInvoice(); await editSelectedInvoice();
    fireEvent.change(screen.getByLabelText('Notes'),{target:{value:'My correction'}});
    saveCurrentInvoice();
    await screen.findByRole('button',{name:'Open existing invoice'});
    api.getPharmacyPurchaseInvoiceById.mockResolvedValueOnce(existing);
    fireEvent.click(screen.getByRole('button',{name:'Open existing invoice'}));
    await screen.findByRole('button',{name:'Apply my corrections to this invoice'});
    api.suggestPharmacyPurchaseMasterMatches.mockImplementation(() => new Promise(() => {}));
    const checksBefore = api.suggestPharmacyPurchaseMasterMatches.mock.calls.length;
    fireEvent.click(screen.getByRole('button',{name:'Apply my corrections to this invoice'}));
    await waitFor(() => expect(api.suggestPharmacyPurchaseMasterMatches.mock.calls.length).toBeGreaterThan(checksBefore));
    expectPostingBlocked();
    expect(screen.getByRole('button',{name:'Save draft'})).toBeEnabled();
    api.updatePharmacyPurchaseInvoiceDraft.mockResolvedValueOnce({ ...existing, handwrittenNotes: 'My correction', updatedAt: '2026-10-19T00:00:01Z' });
    saveCurrentInvoice();
    await waitFor(()=>expect(api.updatePharmacyPurchaseInvoiceDraft).toHaveBeenLastCalledWith('existing-1',expect.objectContaining({expectedUpdatedAt:existing.updatedAt,invoiceNumber:'EXISTING',handwrittenNotes:'My correction'})));
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
  });

  it.each(['edit', 'remove'])('discards a comparison response after an ordinary local %s', async action => {
    renderSavedInvoice({...draftInvoice,items:[...draftInvoice.items,{...draftInvoice.items[0],id:'line-2',lineNumber:2}]}); await editSelectedInvoice();
    api.updatePharmacyPurchaseInvoiceDraft.mockRejectedValueOnce(Object.assign(new Error('Invoice changed'),{status:409,body:{code:'PURCHASE_STALE_REVISION'}}));
    saveCurrentInvoice();
    await screen.findAllByRole('button',{name:'Compare with saved version'});
    let resolve!: (value: unknown)=>void;
    api.getPharmacyPurchaseInvoiceById.mockImplementationOnce(()=>new Promise(r=>{resolve=r;}));
    fireEvent.click(screen.getAllByRole('button',{name:'Compare with saved version'})[0]);
    if(action==='edit') fireEvent.change(screen.getByLabelText('Notes'),{target:{value:'New correction'}});
    else { showAllProducts(); fireEvent.click(screen.getByRole('button',{name:'Remove line 2'})); }
    await act(async()=>resolve({...draftInvoice,updatedAt:'2026-10-19T00:00:00Z'}));
    expect(screen.queryByRole('button',{name:'Use saved values'})).not.toBeInTheDocument();
    if(action==='edit') expect(screen.getByLabelText('Notes')).toHaveValue('New correction');
    else expect(screen.queryByRole('button',{name:'Remove line 2'})).not.toBeInTheDocument();
    expect(api.updatePharmacyPurchaseInvoiceDraft).toHaveBeenCalledTimes(1);
  });

  it('keeps the saved-version comparison open while typing the reason to reopen a reviewed bill', async () => {
    renderSavedInvoice(); await editSelectedInvoice();
    api.updatePharmacyPurchaseInvoiceDraft.mockRejectedValueOnce(Object.assign(new Error('Invoice changed'),{status:409,body:{code:'PURCHASE_STALE_REVISION'}}));
    saveCurrentInvoice();
    api.getPharmacyPurchaseInvoiceById.mockResolvedValueOnce({...draftInvoice,status:'REVIEWED',updatedAt:'2026-10-19T00:00:00Z'});
    fireEvent.click((await screen.findAllByRole('button',{name:'Compare with saved version'}))[0]);
    const reason = await screen.findByLabelText('Reason to reopen saved review');
    fireEvent.change(reason,{target:{value:'Wrong batch'}});
    expect(screen.getByLabelText('Compare with saved invoice')).toBeInTheDocument();
    expect(screen.getByLabelText('Reason to reopen saved review')).toHaveValue('Wrong batch');
  }, 20000);

  it('shows the invoice progress and bill total comparison while the bill is still being reviewed', async () => {
    renderSavedInvoice(); await editSelectedInvoice();
    const progress = screen.getByRole('region', { name: 'Invoice progress' });
    expect(within(progress).getByText('3. Add stock')).toBeInTheDocument();
    expect(within(table()).getByText(/^Bill total ₹112\.00 · matches within ₹1$/)).toBeInTheDocument();
    expect(within(progress).queryByText('Calculated total')).not.toBeInTheDocument();
  });

  it('focuses the goods receipt date from a structured review rejection', async () => {
    mockPurchaseAccess = {...mockPurchaseAccess,commit:false};
    api.reviewPharmacyPurchaseInvoice.mockRejectedValue(Object.assign(new Error('Goods received date cannot be before invoice date'),{status:400,body:{code:'PURCHASE_REVIEW_REQUIRED',issues:[{message:'Goods received date cannot be before invoice date',field:'goodsReceivedDate'}]}}));
    renderSavedInvoice(); await editSelectedInvoice();
    fireEvent.click(await reviewOnlyConfirmation());
    fireEvent.click(await screen.findByRole('button',{name:'Correct goods received date'}));
    await waitFor(()=>expect(screen.getByLabelText('Goods Received')).toHaveFocus());
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
  });

  it.each(['failed','wrong-id','malformed'])('keeps stock outcome unknown after apparent success and %s readback', async mode => {
    const posted = {...draftInvoice,status:'STOCK_COMMITTED',stockCommittedAt:'2026-10-19T00:00:00Z'};
    renderSavedInvoice({...draftInvoice,status:'REVIEWED'});
    const commit = await screen.findByRole('button',{name:'Add stock'});
    api.commitPharmacyPurchaseInvoiceStock.mockResolvedValue(posted);
    if(mode==='failed') api.getPharmacyPurchaseInvoiceById.mockRejectedValue(new Error('Read unavailable'));
    else api.getPharmacyPurchaseInvoiceById.mockResolvedValue(mode==='wrong-id'? {...posted,id:'other'}:{...posted,stockCommittedAt:'invalid'});
    fireEvent.click(commit);
    await waitFor(()=>expect(screen.getByRole('status',{name:'Stock status'})).toHaveTextContent('Stock status unknown'));
    await waitFor(()=>expect(api.getPharmacyPurchaseInvoiceById).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('button',{name:'Add stock'})).not.toBeInTheDocument();
    expect(screen.queryByRole('button',{name:'Save draft'})).not.toBeInTheDocument();
    expect(api.commitPharmacyPurchaseInvoiceStock).toHaveBeenCalledTimes(1);
  });

  it('says stock is being added, not interrupted, while the stock request runs', async () => {
    renderSavedInvoice(); await editSelectedInvoice();
    let finish: (value: unknown) => void = () => {};
    api.processPharmacyPurchaseInvoice.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    processCurrentInvoice();
    await waitFor(() => expect(screen.getByRole('status', { name: 'Stock status' })).toHaveTextContent('Adding stock…'));
    expect(screen.queryByText(/request was interrupted/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Stock status unknown/)).not.toBeInTheDocument();
    api.getPharmacyPurchaseInvoiceById.mockResolvedValue(draftInvoice);
    await act(async () => { finish({ invoice: draftInvoice, automation: { status: 'SAVED_FOR_REVIEW', issues: [] } }); });
    await waitFor(() => expect(screen.getByRole('status', { name: 'Stock status' })).not.toHaveTextContent('Adding stock…'));
  });

  it('does not show automatic stock success when saved readback remains uncommitted', async () => {
    renderSavedInvoice(); await editSelectedInvoice();
    api.processPharmacyPurchaseInvoice.mockResolvedValue({invoice:{...draftInvoice,status:'STOCK_COMMITTED',stockCommittedAt:'2026-10-19T00:00:00Z'},automation:{status:'STOCK_COMMITTED',issues:[]}});
    api.getPharmacyPurchaseInvoiceById.mockResolvedValue(draftInvoice);
    processCurrentInvoice();
    await waitFor(()=>expect(api.getPharmacyPurchaseInvoiceById).toHaveBeenCalledTimes(2));
    expect(screen.getByRole('status',{name:'Stock status'})).toHaveTextContent('Stock not added');
    expect(screen.queryByText(/stock added automatically/)).not.toBeInTheDocument();
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
  });

  it.each(['edit', 'remove', 'refresh'])('invalidates product acknowledgement after %s', async action => {
    const drug = {id:'catalogue-1',name:'Different cream',manufacturerName:'Saved manufacturer',packSizeLabel:'20 g',price:1};
    api.suggestPharmacyPurchaseMasterMatches.mockResolvedValue({matches:[{lineIndex:0,ocr:{},candidates:[{drug,score:50,confidence:'LOW'}],recommendedAction:'REVIEW_MATCHES'}]});
    api.confirmPharmacyPurchaseMaster.mockRejectedValue(Object.assign(new Error('Different products'),{status:409,body:{code:'PURCHASE_PRODUCT_MISMATCH',mismatches:['Names differ']}}));
    renderSavedInvoice({...draftInvoice,items:[...draftInvoice.items,{...draftInvoice.items[0],id:'line-2',lineNumber:2}]}); await editSelectedInvoice();
    fireEvent.click(await screen.findByRole('button',{name:'Confirm Match'}));
    await screen.findByRole('button',{name:'Confirm this match'});
    if(action==='edit') fireEvent.change(screen.getAllByLabelText('Product')[0],{target:{value:'Corrected cream'}});
    else if(action==='remove') { showAllProducts(); fireEvent.click(screen.getByRole('button',{name:'Remove line 1'})); }
    else fireEvent.click(screen.getByRole('button',{name:'Retry product check'}));
    expect(screen.queryByRole('button',{name:'Confirm this match'})).not.toBeInTheDocument();
    expect(api.confirmPharmacyPurchaseMaster).toHaveBeenCalledTimes(1);
  });

  it('reports clipboard failure with copyable handoff and the rejected request reference', async () => {
    mockPurchaseAccess = {...mockPurchaseAccess,commit:false};
    const reference='96bd0ce3-0000-4000-8000-000000000000';
    api.reviewPharmacyPurchaseInvoice.mockRejectedValue(Object.assign(new Error('Review permission required'),{status:403,requestId:reference}));
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:jest.fn().mockRejectedValue(new Error('Unavailable'))}});
    renderSavedInvoice(); await editSelectedInvoice();
    fireEvent.click(await reviewOnlyConfirmation());
    await screen.findByText(`Reference: ${reference}`);
    fireEvent.click(screen.getByRole('button',{name:'Copy handoff details'}));
    expect(await screen.findByText(/Could not copy. Select and copy/)).toHaveTextContent(reference);
    expect(screen.queryByText('Handoff details copied.')).not.toBeInTheDocument();
  });

  it('scans and saves for human checking without invoking automatic processing or changing stock', async () => {
    (global.fetch as jest.Mock).mockResolvedValue({ ok: true, json: async () => ({ draft: { ...draftInvoice, invoiceDate: '2026-05-01', goodsReceivedDate: '2026-05-02' } }) });
    render(<PurchaseInvoiceWorkbench />);
    expect(screen.queryByLabelText('Distributor')).not.toBeInTheDocument();
    expect(screen.getByText('Automatic import')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Import & Add Stock' })).not.toBeVisible();
    fireEvent.change(screen.getByLabelText('Received on'), { target: { value: '2026-10-02' } });
    fireEvent.change(screen.getByLabelText('Upload invoice PDF or image'), { target: { files: [new File(['test'], 'invoice.jpg', { type: 'image/jpeg' })] } });
    fireEvent.click(screen.getByRole('button', { name: 'Scan bill' }));
    await screen.findByDisplayValue('APX-001');
    expect(global.fetch).toHaveBeenCalledWith('/api/pharmacy/purchase-invoices/ocr/extract', expect.any(Object));
    saveCurrentInvoice();
    await waitFor(() => expect(api.createPharmacyPurchaseInvoiceDraft).toHaveBeenCalledWith(expect.objectContaining({ goodsReceivedDate: '2026-10-02' })));
    expect(api.processPharmacyPurchaseInvoice).not.toHaveBeenCalled();
    expect(api.reviewPharmacyPurchaseInvoice).not.toHaveBeenCalled();
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
  });

  it('shows which step a running scan has reached, never steps back, and clears when the scan ends', async () => {
    let finish!: (value: unknown) => void;
    const replies = [{ ok: true, json: async () => ({ stage: 'reading' }) }, { ok: true, json: async () => ({ stage: 'matching' }) }];
    (global.fetch as jest.Mock).mockImplementation((url: string) => url.includes('/ocr/progress/')
      ? Promise.resolve(replies.shift() ?? { ok: false, status: 404, json: async () => ({}) })
      : new Promise(resolve => { finish = resolve; }));
    render(<PurchaseInvoiceWorkbench />);
    fireEvent.change(screen.getByLabelText('Received on'), { target: { value: '2026-10-02' } });
    fireEvent.change(screen.getByLabelText('Upload invoice PDF or image'), { target: { files: [new File(['test'], 'invoice.jpg', { type: 'image/jpeg' })] } });
    fireEvent.click(screen.getByRole('button', { name: 'Scan bill' }));

    const bar = screen.getByRole('progressbar', { name: 'Bill scan' });
    expect(bar).toHaveAttribute('aria-valuetext', 'Step 1 of 4: Uploading');
    await waitFor(() => expect(bar).toHaveAttribute('aria-valuetext', 'Step 2 of 4: Reading the bill'), { timeout: 2500 });
    await waitFor(() => expect(bar).toHaveAttribute('aria-valuetext', 'Step 4 of 4: Matching products'), { timeout: 2500 });
    await new Promise(resolve => setTimeout(resolve, 1100));
    expect(bar).toHaveAttribute('aria-valuetext', 'Step 4 of 4: Matching products');

    const calls = (global.fetch as jest.Mock).mock.calls as [string, RequestInit?][];
    const [, upload] = calls.find(([url]) => url === '/api/pharmacy/purchase-invoices/ocr/extract')!;
    const scanId = (upload!.headers as Record<string, string>)['X-Scan-Id'];
    expect(calls.filter(([url]) => url.includes('/ocr/progress/')).map(([url]) => url))
      .toEqual(expect.arrayContaining([`/api/pharmacy/purchase-invoices/ocr/progress/${scanId}`]));

    finish({ ok: true, json: async () => ({ draft: { ...draftInvoice, invoiceDate: '2026-05-01', goodsReceivedDate: '2026-05-02' } }) });
    await screen.findByDisplayValue('APX-001');
    expect(screen.queryByRole('progressbar', { name: 'Bill scan' })).not.toBeInTheDocument();
  }, 10000);

  it('keeps the bill on screen and asks to sign in again when the scan upload gets a 401', async () => {
    const { subscribeToSessionRecovery, getSessionState } = jest.requireActual('@/lib/authRedirect');
    const unsubscribe = subscribeToSessionRecovery(() => {});
    const before = window.location.href;
    (global.fetch as jest.Mock).mockResolvedValue({ ok: false, status: 401, json: async () => ({}) });
    render(<PurchaseInvoiceWorkbench />);
    fireEvent.change(screen.getByLabelText('Upload invoice PDF or image'), { target: { files: [new File(['test'], 'invoice.jpg', { type: 'image/jpeg' })] } });
    fireEvent.click(screen.getByRole('button', { name: 'Scan bill' }));
    expect(await screen.findByText('Your session expired. Sign in again, then retry the upload.')).toBeVisible();
    expect(window.location.href).toBe(before);
    expect(getSessionState()).toBe('expired');
    unsubscribe();
  });

  it('keeps printed corrections independent and blocks unreconciled final submission', async () => {
    renderSavedInvoice();
    await editSelectedInvoice();
    expect(screen.getByLabelText('Batch')).not.toHaveClass('border-success');
    fireEvent.change(screen.getByLabelText('Reported Net payable'), { target: { value: '130' } });
    await waitFor(() => expectPostingBlocked());
    await waitFor(() => expect(document.getElementById('purchase-posting-guidance')).toHaveTextContent('1 left to fix above.'));
    const total = rowOf('Bill · Bill total');
    expect(total).toHaveTextContent('₹130.00 printed');
    expect(total).toHaveTextContent('Lines add up to ₹112.00, ₹18.00 short of the bill.');
    expect(within(total).getByRole('button', { name: 'Edit amounts Bill Bill total' })).toBeEnabled();
    expect(screen.getByLabelText('Reported Net payable')).toHaveValue(130);
    fireEvent.click(nextStepButton()!);
    expect(api.updatePharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
  });

  describe('a bill that prints only a combined GST total', () => {
    // Shaped like a combined-GST% distributor bill: rows 9% + 9%, footer prints GST but no CGST/SGST/IGST,
    // which the scan and the saved invoice store as 0.
    const combinedGstBill = {
      ...draftInvoice, totalGst: 18, netPayable: 118, totalCgst: 0, totalSgst: 0, totalIgst: 0,
      items: [{ ...draftInvoice.items[0], cgstPercent: 9, sgstPercent: 9, gstAmount: 18, lineTotal: 118 }],
    };

    it('confirms without treating the unprinted CGST, SGST and IGST as printed 0', async () => {
      renderSavedInvoice(combinedGstBill);
      await editSelectedInvoice();
      fireEvent.click(await reviewConfirmation());
      await waitFor(() => expect(api.updatePharmacyPurchaseInvoiceDraft).toHaveBeenCalled());
      expect(screen.queryByText(/Printed (?:CGST|SGST|IGST) differs/)).not.toBeInTheDocument();
      // The split stays unprinted (0) so a reopened draft does not treat a calculated split as printed.
      expect(api.updatePharmacyPurchaseInvoiceDraft).toHaveBeenCalledWith('pinv-1', expect.objectContaining({ totalCgst: 0, totalSgst: 0, totalIgst: 0, totalGst: 18 }));
    });

    it.each(['gst_amount_disagrees_with_rate', 'gst_rate_not_standard_slab'])('clears %s once staff correct the row rate and confirm', async (flag) => {
      renderSavedInvoice({ ...combinedGstBill, unresolvedOcrFlags: 1,
        items: [{ ...combinedGstBill.items[0], cgstPercent: 6, sgstPercent: 6, ocrFlags: [flag] }] });
      await editSelectedInvoice();
      fireEvent.change(screen.getByLabelText('CGST %'), { target: { value: '9' } });
      fireEvent.change(screen.getByLabelText('SGST %'), { target: { value: '9' } });
      fireEvent.click(await reviewConfirmation());
      await waitFor(() => expect(api.updatePharmacyPurchaseInvoiceDraft).toHaveBeenCalled());
      const saved = api.updatePharmacyPurchaseInvoiceDraft.mock.calls[0][1] as any;
      expect(saved.items[0]).toMatchObject({ cgstPercent: 9, sgstPercent: 9 });
      expect(saved.items[0].ocrFlags).not.toContain(flag);
    });

    describe('a row whose GST rate must be set before it can be confirmed', () => {
      // A free-only row has taxable 0, so every amount check passes at any rate.
      const freeRow = (flag: string) => ({ ...combinedGstBill.items[0], id: 'line-2', lineNumber: 2, productName: 'Azithral Free Pack', batchNumber: 'AZT2402',
        quantityPurchased: 0, freeQuantity: 5, taxableAmount: 0, cgstPercent: 0, sgstPercent: 0, gstAmount: 0, lineTotal: 0, ocrFlags: [flag] });
      const withFreeRow = (flag: string) => ({ ...combinedGstBill, unresolvedOcrFlags: 1, items: [combinedGstBill.items[0], freeRow(flag)] });
      const submitted = () => api.updatePharmacyPurchaseInvoiceDraft.mock.calls[0][1] as any;

      it('does not clear a non-standard rate on a free-only row by confirming without a rate', async () => {
        renderSavedInvoice(withFreeRow('gst_rate_not_standard_slab'));
        await editSelectedInvoice();
        await waitFor(() => expectPostingBlocked());
        expect(rowOf('Line 2 · GST rate')).toHaveTextContent('The GST rate read from this product is not a standard GST rate, so it was left at 0%.');
        fireEvent.click(nextStepButton()!);
        expect(api.updatePharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
      });

      it.each(['gst_rate_not_standard_slab', 'gst_rate_missing'])('clears %s once a standard rate is set', async (flag) => {
        renderSavedInvoice(withFreeRow(flag));
        await editSelectedInvoice();
        fireEvent.change(screen.getAllByLabelText('CGST %')[1], { target: { value: '9' } });
        fireEvent.change(screen.getAllByLabelText('SGST %')[1], { target: { value: '9' } });
        fireEvent.click(await reviewConfirmation());
        await waitFor(() => expect(api.updatePharmacyPurchaseInvoiceDraft).toHaveBeenCalled());
        expect(submitted().items[1]).toMatchObject({ cgstPercent: 9, sgstPercent: 9 });
        expect(submitted().items[1].ocrFlags).not.toContain(flag);
      });

      it('clears the 0% tick when shared GST terms change the row, including on undo', async () => {
        renderSavedInvoice(withFreeRow('gst_rate_not_standard_slab'));
        await editSelectedInvoice();
        const zero = screen.getByRole('checkbox', { name: 'Line 2: this product is 0% GST' });
        fireEvent.click(zero);
        fireEvent.click(screen.getByText('Apply GST or discount to selected rows'));
        fireEvent.click(await screen.findByLabelText('Select line 2 for shared terms'));
        fireEvent.change(screen.getByLabelText('GST mode'), { target: { value: 'split' } });
        fireEvent.change(screen.getByLabelText('Total GST %'), { target: { value: '18' } });
        fireEvent.click(screen.getByRole('button', { name: 'Preview 1 selected rows' }));
        fireEvent.click(screen.getByRole('button', { name: 'Apply to 1 selected rows' }));
        expect(screen.getAllByLabelText('CGST %')[1]).toHaveValue(9);
        expect(zero).not.toBeChecked();
        fireEvent.click(zero);
        fireEvent.click(screen.getByRole('button', { name: 'Undo shared terms' }));
        expect(screen.getAllByLabelText('CGST %')[1]).toHaveValue(0);
        expect(zero).not.toBeChecked();
        expectPostingBlocked();
        expect(api.updatePharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
      });

      it('clears a non-standard rate at 0% from the table row, without opening the line editor', async () => {
        renderSavedInvoice(withFreeRow('gst_rate_not_standard_slab'));
        await editSelectedInvoice();
        await waitFor(() => expectPostingBlocked());
        expect(rowOf('Line 2 · GST rate')).toHaveTextContent('This product is 0% GST');
        fireEvent.click(within(rowOf('Line 2 · GST rate')).getByRole('button', { name: 'Confirm 0% GST Line 2 GST rate' }));
        await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Line 2: this product is 0% GST' })).toBeChecked());
        await waitFor(() => expect(screen.queryByText('Line 2 · GST rate', { selector: '#purchase-review-checklist li div' })).toBeNull());
        fireEvent.click(await reviewConfirmation());
        await waitFor(() => expect(api.updatePharmacyPurchaseInvoiceDraft).toHaveBeenCalled());
        expect(submitted().items[1]).toMatchObject({ cgstPercent: 0, sgstPercent: 0, igstPercent: 0 });
        expect(submitted().items[1].ocrFlags).not.toContain('gst_rate_not_standard_slab');
      });

      it('clears it at 0% only after staff tick that the product is 0% GST, and a rate edit undoes the tick', async () => {
        renderSavedInvoice(withFreeRow('gst_rate_not_standard_slab'));
        await editSelectedInvoice();
        const zero = screen.getByRole('checkbox', { name: 'Line 2: this product is 0% GST' });
        fireEvent.click(zero);
        fireEvent.change(screen.getAllByLabelText('CGST %')[1], { target: { value: '5' } });
        expect(zero).not.toBeChecked();
        fireEvent.change(screen.getAllByLabelText('CGST %')[1], { target: { value: '0' } });
        fireEvent.click(zero);
        fireEvent.click(await reviewConfirmation());
        await waitFor(() => expect(api.updatePharmacyPurchaseInvoiceDraft).toHaveBeenCalled());
        expect(submitted().items[1]).toMatchObject({ cgstPercent: 0, sgstPercent: 0, igstPercent: 0 });
        expect(submitted().items[1].ocrFlags).not.toContain('gst_rate_not_standard_slab');
      });
    });

    it('keeps blocking a flagged row whose rate still disagrees with its printed GST amount', async () => {
      renderSavedInvoice({ ...combinedGstBill, unresolvedOcrFlags: 1,
        items: [{ ...combinedGstBill.items[0], cgstPercent: 6, sgstPercent: 6, ocrFlags: ['gst_amount_disagrees_with_rate'] }] });
      await editSelectedInvoice();
      await waitFor(() => expectPostingBlocked());
      await waitFor(() => expect(document.getElementById('purchase-posting-guidance')).toHaveTextContent('2 left to fix above.'));
      expect(rowOf('Bill · Bill total')).toHaveTextContent('Lines add up to ₹112.00, ₹6.00 short of the bill.');
      expect(rowOf('Line 1 · Printed amounts')).toHaveTextContent('Printed GST differs from the calculated amount');
      fireEvent.click(nextStepButton()!);
      expect(api.updatePharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
    });

    it('still blocks a printed CGST and SGST that differ from the calculated amounts', async () => {
      renderSavedInvoice({ ...combinedGstBill, totalCgst: 4, totalSgst: 14 });
      await editSelectedInvoice();
      await waitFor(() => expectPostingBlocked());
      await waitFor(() => expect(document.getElementById('purchase-posting-guidance')).toHaveTextContent('1 left to fix above.'));
      expect(rowOf('Bill · Bill total')).toHaveTextContent('₹118.00 printed');
      fireEvent.click(nextStepButton()!);
      expect(api.updatePharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
    });
  });

  it('does not infer global verification after removing a product line', async () => {
    renderSavedInvoice({ ...draftInvoice, items: [...draftInvoice.items, { ...draftInvoice.items[0], id: 'line-2', lineNumber: 2 }] });
    await editSelectedInvoice();
    const remove = screen.getByRole('button', { name: 'Remove line 2', hidden: true });
    fireEvent.click(remove);
    expect(screen.getAllByLabelText('Product')).toHaveLength(1);
    expect(screen.getByLabelText('Batch')).not.toHaveClass('border-success');
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
  });

  it('explains the recent supplier, catalogue and confidence blockers without enabling stock approval', async () => {
    const invoice = { ...draftInvoice, status: 'RECONCILIATION_FAILED', reconciliationIssues: [
      'AUTO: Supplier GSTIN does not match the saved supplier (36AAYCV6140M1ZW). Check the original and select the correct saved supplier.',
      'AUTO: Line 1: product master is incomplete for Moisturex Hydra Gel Cream; missing composition1, strength',
      'AUTO: Line 1: OCR confidence must be at least 98% for automatic stock intake; review this line manually.',
    ], items: [{ ...draftInvoice.items[0], packUnitType: 'Tube', ocrConfidence: 0.97 }] };
    api.getPharmacyPurchaseInvoices.mockResolvedValue({ data: [invoice] });
    renderSavedInvoice(invoice);
    await editSelectedInvoice();
    expect(screen.getAllByText('Needs corrections').length).toBeGreaterThan(0);
    expect(rowOf('Bill · Supplier GSTIN')).toHaveTextContent('Invoice GSTIN differs from the saved supplier.');
    expect(rowOf('Line 1 · Product details')).toHaveTextContent('Saved product is missing composition, strength.');
    expect(table()).toHaveTextContent('Line 1 read at 97% confidence; automatic import needs 98%');
    expectPostingBlocked();
    expect(screen.queryByRole('checkbox', { name: /I verified the invoice against the original/ })).not.toBeInTheDocument();
    expect(api.processPharmacyPurchaseInvoice).not.toHaveBeenCalled();
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
  });

  it('explains a reviewed linked receipt using the Post bill action and no additional stock', async () => {
    renderSavedInvoice({ ...draftInvoice, status: 'REVIEWED', workflowReceiptId: 'receipt-1' });
    await screen.findByRole('button', { name: 'Post bill' });
    expect(screen.getByText('These goods were received earlier. Choose Post bill to record this invoice. No additional stock will be added.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Post bill' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Add stock' })).not.toBeInTheDocument();
    expect(screen.queryByText('Review complete. Choose Add stock when ready.')).not.toBeInTheDocument();
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
  });

  it('offers historical stock reconciliation and a copyable invoice handoff without promising supplier accounting', async () => {
    const writeText = jest.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    renderSavedInvoice({ ...draftInvoice, status: 'RECONCILIATION_FAILED', reconciliationIssues: [
      'This historical invoice predates the stock snapshot. Its stock may already be included in the inventory backfill.',
    ] });
    await editSelectedInvoice();
    const recovery = screen.getByRole('region', { name: 'Historical stock recovery' });
    expect(within(recovery).getByRole('link', { name: 'Open Stock counts' })).toHaveAttribute('href', '/dashboard/inventory?area=stock&view=COUNT');
    expect(within(recovery).getByText(/Supplier accounting remains separate/)).toBeVisible();
    expect(within(recovery).getByText(/inventory administrator.*physical count/i)).toBeVisible();
    fireEvent.click(within(recovery).getByRole('button', { name: 'Copy historical stock handoff' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const copied = writeText.mock.calls[0][0];
    expect(copied).toContain('Exact invoice: pinv-1');
    expect(copied).toContain('/dashboard/inventory?area=stock&view=COUNT');
    expect(copied).toContain('Supplier accounting remains separate');
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
  });

  it('opens the bill total under a saved GST subtotal error even when the net payable matches', async () => {
    renderSavedInvoice({ ...draftInvoice, totalGst: 15, status: 'RECONCILIATION_FAILED', reconciliationIssues: [
      'Header GST mismatch: CGST+SGST+IGST is 12, supplied total GST is 15',
    ] });
    await editSelectedInvoice();
    const totals = document.getElementById('purchase-totals') as HTMLDetailsElement;
    expect(totals.open).toBe(true);
    expect(totals.querySelector('summary')).not.toHaveTextContent('Totals match');
    expect(totals.querySelector('summary')).toHaveTextContent('Amounts need checking');
  });

  it('gives historical invoices a stock-backfill check instead of retry instructions', async () => {
    renderSavedInvoice({ ...draftInvoice, status: 'RECONCILIATION_FAILED', reconciliationIssues: [
      'This historical invoice predates the 14-Sep-2026 eVitalRx stock snapshot. Its stock may already be included in the inventory backfill.',
    ], items: [{ ...draftInvoice.items[0], packUnitType: 'Tube' }], distributorDlNo: 'verified-license' });
    await editSelectedInvoice();
    expect(screen.getByText('Historical stock check')).toBeVisible();
    expect(rowOf('Bill · Historical stock')).toHaveTextContent('This invoice may already be included in opening stock.');
    expect(within(screen.getByRole('region', { name: 'Historical stock recovery' })).getByText(/do not add it as a new receipt/)).toBeVisible();
    expect(within(table()).queryByText('Correct, then Save & Process.')).not.toBeInTheDocument();
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
  });

  it.each([false, true])('CR-15: no-match state hides legacy Abzorb suggestion and manual mismatch requires acknowledgement (%s)', async (acknowledge) => {
    mockPurchaseAccess = { ...mockPurchaseAccess, catalogDetails: true } as typeof mockPurchaseAccess;
    const invoice = { ...draftInvoice, items: [{ ...draftInvoice.items[0], productName: 'Moisturex Hydra Gel Cream', packSize: '50 ml' }] };
    const drug = { id: 'abzorb', name: 'Abzorb 1% Cream', manufacturerName: 'Sun Pharma', packSizeLabel: 'tube of 15 gm Cream', productKind: 'MEDICINE', price: 429 };
    api.suggestPharmacyPurchaseMasterMatches.mockResolvedValue({ matches: [{ lineIndex: 0, ocr: {}, candidates: [{ drug, score: 36.79, confidence: 'LOW', reasons: ['manufacturer match'] }], recommendedAction: 'CREATE_NEW', matchLabel: 'Not in inventory' }] });
    api.get.mockImplementation(async url => url === '/pharmacy/purchase-invoices/master-products' ? [drug] : []);
    const mismatch = Object.assign(new Error('These look like different products. Confirm anyway?'), { status: 409, body: { code: 'PURCHASE_PRODUCT_MISMATCH', mismatches: ['Product names differ', 'Product kinds differ', 'Pack sizes or types differ'] } });
    api.confirmPharmacyPurchaseMaster.mockRejectedValueOnce(mismatch).mockResolvedValueOnce({ action: 'MATCH_EXISTING', drug, linePatch: { productName: drug.name } });
    window.confirm = jest.fn(() => acknowledge);
    renderSavedInvoice(invoice); await editSelectedInvoice();
    expect(await screen.findByText('Not in inventory')).toBeInTheDocument();
    expect(screen.queryByText('Abzorb 1% Cream')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Confirm Match' })).not.toBeInTheDocument();
    expect(screen.queryByText(/LOW|36.79/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create new item' })).toHaveClass('bg-primary');
    fireEvent.change(screen.getByLabelText('Product kind'), { target: { value: 'COSMETIC' } });
    fireEvent.change(screen.getByLabelText('Search saved products'), { target: { value: 'Abzorb' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Match Abzorb 1% Cream' }));
    const comparison = await screen.findByRole('region', { name: 'Compare products' });
    expect(within(comparison).getByText('Moisturex Hydra Gel Cream')).toBeVisible();
    expect(within(comparison).getByText('Abzorb 1% Cream')).toBeVisible();
    expect(window.confirm).not.toHaveBeenCalled();
    expect(api.confirmPharmacyPurchaseMaster).toHaveBeenNthCalledWith(1, expect.not.objectContaining({ mismatchAcknowledged: true }));
    if (acknowledge) {
      fireEvent.click(within(comparison).getByRole('button', { name: 'Confirm this match' }));
      await waitFor(() => expect(api.confirmPharmacyPurchaseMaster).toHaveBeenCalledTimes(2));
      expect(api.confirmPharmacyPurchaseMaster).toHaveBeenLastCalledWith(expect.objectContaining({ mismatchAcknowledged: true, item: expect.objectContaining({ productKind: 'COSMETIC' }) }));
      expect(await screen.findByDisplayValue('Abzorb 1% Cream')).toBeInTheDocument();
    } else {
      fireEvent.click(within(comparison).getByRole('button', { name: 'Correct invoice details' }));
      expect(api.confirmPharmacyPurchaseMaster).toHaveBeenCalledTimes(1);
      expect(screen.getByDisplayValue('Moisturex Hydra Gel Cream')).toBeInTheDocument();
    }
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
  });

  describe('a saved product with the bill line\'s name that is not its exact match (#316, #318)', () => {
    const regaInvoice = { ...draftInvoice, items: [{ ...draftInvoice.items[0], productName: 'REGA-NP SERUM', manufacturer: '', packSize: '30ML', packUnitType: 'Bottle' }] };
    const rega = (overrides: any = {}) => ({ id: 'rega', name: 'REGA-NP SERUM', manufacturerName: 'Rega Pharma', packSizeLabel: '60 ml', productKind: 'COSMETIC', type: 'cosmetic', price: 559, ...overrides });
    const missingWith = (candidates: any[]) => ({ matches: [{ lineIndex: 0, ocr: {}, candidates, recommendedAction: candidates.length ? 'REVIEW_MATCHES' : 'CREATE_NEW', catalogueResolution: { state: 'missing' } }] });
    const sameName = (differences: string[], drug = rega()) => ({ drug, score: 64, confidence: 'LOW', sameName: true, differences, mismatches: [] });
    const productRow = () => findRow('Line 1 · Product');
    const useSaved = (row: HTMLElement) => fireEvent.click(within(row).getByRole('button', { name: /^Use saved product/ }));

    it('shows the product and what differs instead of saying none exists, and uses it in one click', async () => {
      const blank = rega({ packSizeLabel: '' });
      api.suggestPharmacyPurchaseMasterMatches.mockResolvedValue(missingWith([sameName(['Pack: saved product has none recorded, bill says 30ML'], blank)]));
      api.confirmPharmacyPurchaseMaster.mockResolvedValue({ action: 'MATCH_EXISTING', drug: rega({ packSizeLabel: '30ML' }), linePatch: { productName: 'REGA-NP SERUM', manufacturer: 'Rega Pharma', packSize: '30ML' } });
      renderSavedInvoice(regaInvoice); await editSelectedInvoice();
      const row = await productRow();
      expect(row).not.toHaveTextContent(/No exact active product matches/);
      expect(row).toHaveTextContent('REGA-NP SERUM → REGA-NP SERUM · Rega Pharma');
      expect(row).toHaveTextContent('Pack: saved product has none recorded, bill says 30ML');
      expect(screen.queryByRole('button', { name: /^Accept \d+ suggested$/ })).not.toBeInTheDocument();
      expect(api.confirmPharmacyPurchaseMaster).not.toHaveBeenCalled();
      useSaved(row);
      await waitFor(() => expect(api.confirmPharmacyPurchaseMaster).toHaveBeenCalledTimes(1));
      expect(api.confirmPharmacyPurchaseMaster).toHaveBeenCalledWith(expect.objectContaining({ action: 'MATCH_EXISTING', drugId: 'rega', item: expect.objectContaining({ productName: 'REGA-NP SERUM', packSize: '30ML' }) }));
      expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
    });

    describe('with no pack recorded on it', () => {
      const blank = rega({ packSizeLabel: '' });
      const chosenPatch = { productName: 'REGA-NP SERUM', manufacturer: 'Rega Pharma', packSize: '30ML', recordPackOnProduct: 'rega' };
      const arrange = () => {
        api.suggestPharmacyPurchaseMasterMatches.mockImplementation(async ({ items }: any) => items[0].recordPackOnProduct
          ? { matches: [{ lineIndex: 0, ocr: {}, candidates: [], recommendedAction: 'REVIEW_MATCHES', catalogueResolution: { state: 'ready', product: blank } }] }
          : missingWith([sameName(['Pack: saved product has none recorded, bill says 30ML'], blank)]));
        api.confirmPharmacyPurchaseMaster.mockResolvedValue({ action: 'MATCH_EXISTING', drug: blank, linePatch: chosenPatch, message: 'Matched REGA-NP SERUM to REGA-NP SERUM. Saving the bill records pack 30ML on this product.' });
      };
      const choose = async () => {
        renderSavedInvoice(regaInvoice); await editSelectedInvoice();
        useSaved(await productRow());
        await waitFor(() => expect(api.suggestPharmacyPurchaseMasterMatches).toHaveBeenLastCalledWith(expect.objectContaining({ items: [expect.objectContaining({ recordPackOnProduct: 'rega' })] })));
        await waitFor(() => expect(within(table()).queryByText('Line 1 · Product')).not.toBeInTheDocument());
      };

      it('sends the choice with the product check and with the bill save, and only then', async () => {
        arrange();
        await choose();
        expect(api.updatePharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
        fireEvent.click(await screen.findByRole('button', { name: 'Save draft' }));
        await waitFor(() => expect(api.updatePharmacyPurchaseInvoiceDraft).toHaveBeenCalledWith('pinv-1', expect.objectContaining({ items: [expect.objectContaining({ productName: 'REGA-NP SERUM', packSize: '30ML', recordPackOnProduct: 'rega' })] })));
      });

      it('drops the choice when the line\'s name, maker or pack is edited afterwards', async () => {
        arrange();
        await choose();
        fireEvent.change(screen.getByLabelText('Pack Size'), { target: { value: '60ML' } });
        await waitFor(() => expect(api.suggestPharmacyPurchaseMasterMatches).toHaveBeenLastCalledWith(expect.objectContaining({ items: [expect.objectContaining({ packSize: '60ML', recordPackOnProduct: undefined })] })));
        fireEvent.click(await screen.findByRole('button', { name: 'Save draft' }));
        await waitFor(() => expect(api.updatePharmacyPurchaseInvoiceDraft).toHaveBeenCalledTimes(1));
        expect((api.updatePharmacyPurchaseInvoiceDraft.mock.calls[0] as any[])[1].items[0].recordPackOnProduct).toBeUndefined();
      });
    });

    it('does not accept a different pack silently: the difference shows beside both products before the one confirmation', async () => {
      api.suggestPharmacyPurchaseMasterMatches.mockResolvedValue(missingWith([{ ...sameName(['Pack: bill 30ML, saved 60 ml']), mismatches: ['Pack sizes or types differ'] }]));
      api.confirmPharmacyPurchaseMaster.mockResolvedValue({ action: 'MATCH_EXISTING', drug: rega(), linePatch: { productName: 'REGA-NP SERUM', packSize: '60 ml' } });
      renderSavedInvoice(regaInvoice); await editSelectedInvoice();
      const row = await productRow();
      expect(row).toHaveTextContent('REGA-NP SERUM → REGA-NP SERUM · 60 ml · Rega Pharma');
      expect(row).toHaveTextContent('Pack sizes or types differ');
      expect(row).toHaveTextContent('Pack: bill 30ML, saved 60 ml');
      expect(api.confirmPharmacyPurchaseMaster).not.toHaveBeenCalled();
      expect(screen.queryByRole('button', { name: /^Accept \d+ suggested$/ })).not.toBeInTheDocument();
      useSaved(row);
      await waitFor(() => expect(api.confirmPharmacyPurchaseMaster).toHaveBeenCalledTimes(1));
      expect(api.confirmPharmacyPurchaseMaster).toHaveBeenLastCalledWith(expect.objectContaining({ drugId: 'rega', mismatchAcknowledged: true }));
      expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
    });

    it('lets the reviewer go to the line\'s own product search beside the candidate, without applying the candidate', async () => {
      api.suggestPharmacyPurchaseMasterMatches.mockResolvedValue(missingWith([{ ...sameName(['Pack: bill 30ML, saved 60 ml']), mismatches: ['Pack sizes or types differ'] }]));
      renderSavedInvoice(regaInvoice); await editSelectedInvoice();
      const row = await productRow();
      expect(within(row).getByRole('button', { name: /^Use saved product/ })).toBeEnabled();
      fireEvent.click(within(row).getByRole('button', { name: /^Search saved products/ }));
      expect(document.getElementById('purchase-product-search-1')).toHaveFocus();
      expect(api.confirmPharmacyPurchaseMaster).not.toHaveBeenCalled();
      expect(screen.getByDisplayValue('REGA-NP SERUM')).toBeInTheDocument();
      expect(rowOf('Line 1 · Product')).toBe(row);
    });

    it('offers the closest saved product when none has the bill\'s name, and confirms nothing until asked', async () => {
      api.suggestPharmacyPurchaseMasterMatches.mockResolvedValue(missingWith([{ drug: rega({ name: 'REGA-NP SERUM PLUS' }), score: 40, confidence: 'LOW', sameName: false, differences: [], mismatches: ['Product names differ'] }]));
      renderSavedInvoice(regaInvoice); await editSelectedInvoice();
      const row = await productRow();
      expect(row).toHaveTextContent('REGA-NP SERUM → REGA-NP SERUM PLUS · 60 ml · Rega Pharma');
      expect(row).toHaveTextContent('Product names differ');
      expect(api.confirmPharmacyPurchaseMaster).not.toHaveBeenCalled();
    });

    it('matches a product and takes a second read, keeping both', async () => {
      const invoice = { ...regaInvoice, items: [{ ...regaInvoice.items[0], ocrFlags: ['independent_read_disagrees_batchNumber=AZT2402'] }] };
      const plus = rega({ name: 'REGA-NP SERUM PLUS' });
      api.suggestPharmacyPurchaseMasterMatches.mockResolvedValue(missingWith([{ drug: plus, score: 40, confidence: 'LOW', sameName: false, differences: [], mismatches: ['Product names differ'] }]));
      api.confirmPharmacyPurchaseMaster.mockResolvedValue({ action: 'MATCH_EXISTING', drug: plus, linePatch: { productName: 'REGA-NP SERUM PLUS', manufacturer: 'Rega Pharma', packSize: '60 ml' } });
      renderSavedInvoice(invoice); await editSelectedInvoice();
      useSaved(await productRow());
      await waitFor(() => expect(screen.getByDisplayValue('REGA-NP SERUM PLUS')).toBeInTheDocument());
      fireEvent.click(within(await findRow('Line 1 · Batch')).getByRole('button', { name: 'Read again as AZT2402' }));
      await waitFor(() => expect(screen.getByDisplayValue('AZT2402')).toBeInTheDocument());
      expect(screen.getByDisplayValue('REGA-NP SERUM PLUS')).toBeInTheDocument();
      expect(api.confirmPharmacyPurchaseMaster).toHaveBeenCalledTimes(1);
      expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
      expect(api.reviewPharmacyPurchaseInvoice).not.toHaveBeenCalled();
    });

    it('suggests only spelling differences, and matches every suggested line in one step', async () => {
      const twoLines = { ...regaInvoice, items: [regaInvoice.items[0], { ...regaInvoice.items[0], id: 'item-2', serialNumber: 2, productName: 'DOLO 650 TAB 15S', packSize: '15', packUnitType: 'Strip' }, { ...regaInvoice.items[0], id: 'item-3', serialNumber: 3, productName: 'CETAPHIL CLNSR', packSize: '125ML' }] };
      const dolo = rega({ id: 'dolo', name: 'Dolo 650 Tablet', packSizeLabel: '15', manufacturerName: 'Micro Labs', productKind: 'MEDICINE', type: 'allopathy' });
      const ceta = rega({ id: 'ceta', name: 'Cetaphil Gentle Skin Cleanser', packSizeLabel: '125 ml', manufacturerName: 'Galderma' });
      const candidate = (drug: any) => ({ drug, score: 40, confidence: 'LOW', sameName: false, differences: [], mismatches: ['Product names differ'] });
      api.suggestPharmacyPurchaseMasterMatches.mockResolvedValue({ matches: [sameName(['Pack: bill 30ML, saved 60 ml']), candidate(dolo), candidate(ceta)].map((c, lineIndex) => ({ lineIndex, ocr: {}, candidates: [c], recommendedAction: 'REVIEW_MATCHES', catalogueResolution: { state: 'missing' } })) });
      api.confirmPharmacyPurchaseMaster.mockImplementation(async ({ drugId }: any) => ({ action: 'MATCH_EXISTING', drug: { rega: rega(), dolo, ceta }[drugId as 'rega'], linePatch: {} }));
      renderSavedInvoice(twoLines); await editSelectedInvoice();
      await findRow('Line 3 · Product');
      fireEvent.click(await screen.findByRole('button', { name: 'Accept 2 suggested' }));
      await waitFor(() => expect(api.confirmPharmacyPurchaseMaster).toHaveBeenCalledTimes(2));
      expect(api.confirmPharmacyPurchaseMaster.mock.calls.map(([body]: any[]) => [body.drugId, body.item.productName, body.mismatchAcknowledged]))
        .toEqual([['dolo', 'DOLO 650 TAB 15S', true], ['ceta', 'CETAPHIL CLNSR', true]]);
      expect(await screen.findByText('2 fixes applied. Stock has not changed.')).toBeInTheDocument();
      expect(await findRow('Line 1 · Product')).toBeInTheDocument();
      expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
    });
  });

  describe('suggested fixes for every mismatch that has a second value', () => {
    const flagged = (flags: string[], extra: any = {}) => ({ ...draftInvoice, status: 'OCR_REVIEW_REQUIRED', unresolvedOcrFlags: flags.length, ...extra, items: [{ ...draftInvoice.items[0], ocrFlags: flags, ...extra.item }] });
    const chip = (row: HTMLElement, name: string | RegExp) => within(row).getByRole('button', { name });
    const savedSuppliers = (rows: any[]) => api.get.mockImplementation(async (url: string) => (url === '/pharmacy/purchase-invoices/suppliers' ? rows : []));
    const learned = { field: 'product', from: 'AZITHRAL 500', to: 'Azithral 500 Tablet', support: 3, tier: 'APPLY', restore: { productName: 'AZITHRAL 500' }, applied: { productName: 'Azithral 500 Tablet' }, restoreFlags: [] };
    const noInvoiceWrites = () => {
      expect(api.reviewPharmacyPurchaseInvoice).not.toHaveBeenCalled();
      expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
      expect(api.processPharmacyPurchaseInvoice).not.toHaveBeenCalled();
      expect(api.updatePharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
    };
    const applied = async (count = 1) => expect(await screen.findByText(`${count} ${count === 1 ? 'fix' : 'fixes'} applied. Stock has not changed.`)).toBeInTheDocument();

    it('shows the bill value beside the second read, starts with neither chosen, and puts the second read in the field', async () => {
      renderSavedInvoice(flagged(['independent_read_disagrees_batchNumber=AZT2402']));
      await editSelectedInvoice();
      const row = await findRow('Line 1 · Batch');
      expect(row).toHaveTextContent('AZT2401');
      expect(chip(row, 'Keep AZT2401')).not.toHaveAttribute('data-suggested');
      expect(chip(row, 'Read again as AZT2402')).not.toHaveAttribute('data-suggested');
      expect(screen.queryByRole('button', { name: /^Accept \d+ suggested$/ })).not.toBeInTheDocument();
      await waitFor(() => leftToFix(0));
      fireEvent.click(chip(row, 'Read again as AZT2402'));
      await applied();
      expect(screen.getByDisplayValue('AZT2402')).toBeInTheDocument();
      await waitFor(() => expect(within(table()).queryByText('Line 1 · Batch')).not.toBeInTheDocument());
      expect(await within(table()).findByText('Done (1)')).toBeInTheDocument();
      expect(table()).toHaveTextContent('Line 1 · Batch · Read again as AZT2402');
      noInvoiceWrites();
    });

    it('keeps the bill value and clears its check when the bill is the one chosen', async () => {
      renderSavedInvoice(flagged(['independent_read_disagrees_batchNumber=AZT2402']));
      await editSelectedInvoice();
      fireEvent.click(chip(await findRow('Line 1 · Batch'), 'Keep AZT2401'));
      await applied();
      expect(screen.getByDisplayValue('AZT2401')).toBeInTheDocument();
      await waitFor(() => expect(within(table()).queryByText('Line 1 · Batch')).not.toBeInTheDocument());
      noInvoiceWrites();
    });

    it('starts the round-off suggested, and puts it in the rounding field without touching stock', async () => {
      renderSavedInvoice({ ...draftInvoice, netPayable: 112.4 });
      await editSelectedInvoice();
      const row = await findRow('Bill · Rounding');
      expect(row).toHaveTextContent('Rounding 0.40');
      expect(row).toHaveTextContent('Printed total Rs 112.40, lines add up to Rs 112.00');
      fireEvent.click(screen.getByRole('button', { name: 'Accept 1 suggested' }));
      await applied();
      expect((document.getElementById('rounding') as HTMLInputElement).value).toBe('0.4');
      noInvoiceWrites();
    });

    it('applies only what is suggested in one click, and each chosen second read on its own click', async () => {
      renderSavedInvoice(flagged(['independent_read_disagrees_batchNumber=AZT2402', 'independent_read_disagrees_mrp=125'], { netPayable: 112.4 }));
      await editSelectedInvoice();
      fireEvent.click(screen.getByRole('button', { name: 'Accept 1 suggested' }));
      await applied();
      expect((document.getElementById('rounding') as HTMLInputElement).value).toBe('0.4');
      expect(screen.getByDisplayValue('AZT2401')).toBeInTheDocument();
      fireEvent.click(chip(await findRow('Line 1 · Batch'), 'Read again as AZT2402'));
      await waitFor(() => expect(screen.getByDisplayValue('AZT2402')).toBeInTheDocument());
      fireEvent.click(chip(await findRow('Line 1 · MRP'), 'Read again as 125'));
      await waitFor(() => expect(screen.getByDisplayValue('125')).toBeInTheDocument());
      noInvoiceWrites();
    });

    it('puts the second read of the printed total in the reported amounts and clears that check', async () => {
      renderSavedInvoice({ ...draftInvoice, unresolvedOcrFlags: 1, ocrFlags: ['independent_read_disagrees_netPayable=130'] });
      await editSelectedInvoice();
      const row = await findRow('Bill · Net payable');
      expect(row).toHaveTextContent('112');
      fireEvent.click(chip(row, 'Read again as 130'));
      await applied();
      expect((document.getElementById('invoice-reported-netPayable') as HTMLInputElement).value).toBe('130');
      await waitFor(() => expect(within(table()).queryByText('Bill · Net payable')).not.toBeInTheDocument());
      noInvoiceWrites();
    });

    it('stops offering a second read once the field it was read for is typed over', async () => {
      renderSavedInvoice(flagged(['independent_read_disagrees_batchNumber=AZT2402']));
      await editSelectedInvoice();
      await findRow('Line 1 · Batch');
      fireEvent.change(screen.getByDisplayValue('AZT2401'), { target: { value: 'AZT2499' } });
      await waitFor(() => expect(within(table()).queryByText('Line 1 · Batch')).not.toBeInTheDocument());
      expect(screen.getByDisplayValue('AZT2499')).toBeInTheDocument();
    });

    it('suggests a learned product at its trusted tier, and restores the first read when that is chosen instead', async () => {
      renderSavedInvoice(flagged(['learned_product_needs_confirmation'], { item: { learnedCorrections: [learned] } }));
      await editSelectedInvoice();
      const row = await findRow('Line 1 · Product');
      expect(chip(row, 'Learned: Azithral 500 Tablet')).toHaveAttribute('data-suggested', 'true');
      fireEvent.click(chip(row, 'First read: AZITHRAL 500'));
      await applied();
      expect(screen.getByDisplayValue('AZITHRAL 500')).toBeInTheDocument();
      noInvoiceWrites();
    });

    it('confirms the learned product without changing it when the learned name is kept', async () => {
      renderSavedInvoice(flagged(['learned_product_needs_confirmation'], { item: { learnedCorrections: [learned] } }));
      await editSelectedInvoice();
      fireEvent.click(chip(await findRow('Line 1 · Product'), 'Learned: Azithral 500 Tablet'));
      await applied();
      expect(screen.getByDisplayValue('Azithral 500 Tablet')).toBeInTheDocument();
      await waitFor(() => expect(within(table()).queryByText('Line 1 · Product')).not.toBeInTheDocument());
    });

    it('suggests the saved supplier with the same GSTIN and uses its spelling', async () => {
      savedSuppliers([{ id: 's1', name: 'Apex Distributors Pvt Ltd', gstNumber: '36ABCDE1234F1Z5' }]);
      renderSavedInvoice(); await editSelectedInvoice();
      const row = await findRow('Bill · Supplier');
      expect(row).toHaveTextContent('Apex Distributors Pvt Ltd · 36ABCDE1234F1Z5');
      fireEvent.click(screen.getByRole('button', { name: 'Accept 1 suggested' }));
      await waitFor(() => expect((document.getElementById('distributor-name') as HTMLInputElement).value).toBe('Apex Distributors Pvt Ltd'));
      await waitFor(() => expect(within(table()).queryByText('Bill · Supplier')).not.toBeInTheDocument());
      noInvoiceWrites();
    });

    it('leaves a saved supplier with a different GSTIN unsuggested and says so', async () => {
      savedSuppliers([{ id: 's1', name: 'Apex Distributors', gstNumber: '36ABCDE1234F2Z5' }]);
      renderSavedInvoice(); await editSelectedInvoice();
      const row = await findRow('Bill · Supplier');
      expect(row).toHaveTextContent('GSTIN differs from the saved supplier');
      expect(row).toHaveTextContent('Apex Distributors · 36ABCDE1234F2Z5');
      expect(chip(row, 'Use saved supplier Bill Supplier')).toBeEnabled();
      expect(screen.queryByRole('button', { name: /^Accept \d+ suggested$/ })).not.toBeInTheDocument();
    });

    it('offers to save an unknown supplier and saves it only when accepted', async () => {
      mockPurchaseAccess = { ...mockPurchaseAccess, saveSupplier: true } as typeof mockPurchaseAccess;
      savedSuppliers([{ id: 's2', name: 'Zenith Pharma', gstNumber: '36ZZZZZ9999Z1Z1' }]);
      api.post.mockImplementation(async (url: string, body: any) => (url === '/pharmacy/purchase-invoices/suppliers' ? { id: 's3', ...body } : {}));
      renderSavedInvoice({ ...draftInvoice, distributorGstin: '36ABCDE1234F1Z1' }); await editSelectedInvoice();
      const row = await findRow('Bill · Supplier');
      const supplierSaves = () => api.post.mock.calls.filter(([url]: [string]) => url === '/pharmacy/purchase-invoices/suppliers');
      expect(row).toHaveTextContent('Apex Distributors · 36ABCDE1234F1Z1 · not saved yet');
      expect(supplierSaves()).toEqual([]);
      fireEvent.click(within(row).getByRole('button', { name: 'Save supplier Bill Supplier' }));
      await applied();
      expect(supplierSaves()).toHaveLength(1);
      expect(api.post).toHaveBeenCalledWith('/pharmacy/purchase-invoices/suppliers', { name: 'Apex Distributors', gstNumber: '36ABCDE1234F1Z1', verified: true });
      noInvoiceWrites();
    });

    it('does not offer to save a supplier whose GSTIN fails the check digit, and says so in the row and the supplier section', async () => {
      mockPurchaseAccess = { ...mockPurchaseAccess, saveSupplier: true } as typeof mockPurchaseAccess;
      savedSuppliers([{ id: 's2', name: 'Zenith Pharma', gstNumber: '36ZZZZZ9999Z1Z1' }]);
      renderSavedInvoice(); await editSelectedInvoice();
      const row = await findRow('Bill · Supplier GSTIN');
      expect(row).toHaveTextContent('fails the GSTIN check');
      expect(within(row).queryByRole('button', { name: /Save supplier/ })).not.toBeInTheDocument();
      expect(screen.getByText(/This GSTIN fails its check digit/)).toBeInTheDocument();
      expect(screen.getByRole('checkbox', { name: /I checked the supplier name and GSTIN/ })).toBeDisabled();
      expect(api.post.mock.calls.filter(([url]: [string]) => url === '/pharmacy/purchase-invoices/suppliers')).toEqual([]);
    });

    const failingSupplierSave = async () => {
      mockPurchaseAccess = { ...mockPurchaseAccess, saveSupplier: true } as typeof mockPurchaseAccess;
      savedSuppliers([{ id: 's2', name: 'Zenith Pharma', gstNumber: '36ZZZZZ9999Z1Z1' }]);
      api.post.mockImplementation(async (url: string) => { if (url === '/pharmacy/purchase-invoices/suppliers') throw new Error('A supplier with this name or GSTIN already exists.'); return {}; });
      renderSavedInvoice({ ...draftInvoice, distributorGstin: '36AERFS5763B1Z0' }); await editSelectedInvoice();
      return findRow('Bill · Supplier');
    };

    it('keeps the bill GSTIN when saving the supplier fails and the GSTIN repair was not accepted', async () => {
      const row = await failingSupplierSave();
      fireEvent.click(within(row).getByRole('button', { name: /^Save supplier/ }));
      expect(await screen.findByText(/A supplier with this name or GSTIN already exists/)).toBeInTheDocument();
      expect(screen.getByLabelText('GSTIN')).toHaveValue('36AERFS5763B1Z0');
      noInvoiceWrites();
    });

    it('still repairs the GSTIN, which is its own row, when saving the supplier under it fails', async () => {
      const row = await failingSupplierSave();
      fireEvent.click(screen.getByRole('button', { name: /^Accept \d+ suggested$/ }));
      await waitFor(() => expect(screen.getByLabelText('GSTIN')).toHaveValue('36AERFS5763B1ZO'));
      fireEvent.click(within(await findRow('Bill · Supplier')).getByRole('button', { name: /^Save supplier/ }));
      expect(await screen.findByText(/A supplier with this name or GSTIN already exists/)).toBeInTheDocument();
      expect(screen.getByLabelText('GSTIN')).toHaveValue('36AERFS5763B1ZO');
      expect(row).toBeDefined();
      noInvoiceWrites();
    });

    it('does not offer to save a supplier without permission', async () => {
      savedSuppliers([{ id: 's2', name: 'Zenith Pharma', gstNumber: '36ZZZZZ9999Z1Z1' }]);
      renderSavedInvoice(); await editSelectedInvoice();
      expect(await screen.findByText('No saved supplier matches these details.')).toBeInTheDocument();
      expect(within(table()).queryByRole('button', { name: /Save supplier/ })).not.toBeInTheDocument();
    });
  });

  describe('what the table takes over from the rest of the page', () => {
    const learned = { field: 'product', from: 'AZITHRAL 500', to: 'Azithral 500 Tablet', support: 3, tier: 'APPLY', restore: { productName: 'AZITHRAL 500' }, applied: { productName: 'Azithral 500 Tablet' }, restoreFlags: [] };
    const billOf = (flags: string[], item: any = {}) => ({ ...draftInvoice, status: 'OCR_REVIEW_REQUIRED', unresolvedOcrFlags: flags.length, items: [{ ...draftInvoice.items[0], ocrFlags: flags, ...item }] });
    const stateOf = (label: string) => document.getElementById(`${(screen.getByLabelText(label) as HTMLElement).id}-review-state`);

    describe('on the line', () => {
      const flags = ['independent_read_disagrees_batchNumber=AZT2402', 'learned_product_needs_confirmation', 'uncertain_hsnCode'];
      const arrange = async () => { renderSavedInvoice(billOf(flags, { learnedCorrections: [learned] })); await editSelectedInvoice(); await findRow('Line 1 · Batch'); };

      it('shows no Needs checking badge, check chip or learned chip for a field the table offers, and keeps them for one it does not', async () => {
        await arrange();
        expect(stateOf('Batch')).toBeNull();
        expect(stateOf('Product')).toBeNull();
        expect(stateOf('HSN')).toHaveTextContent('Needs checking');
        expect(screen.queryByRole('list', { name: 'Line 1 learned corrections' })).not.toBeInTheDocument();
      });

      it('keeps the learned chip when its correction has no row in the table', async () => {
        renderSavedInvoice(billOf([], { learnedCorrections: [learned] })); await editSelectedInvoice();
        expect(await screen.findByRole('list', { name: 'Line 1 learned corrections' })).toBeInTheDocument();
        expect(within(table()).queryByText('Line 1 · Product')).not.toBeInTheDocument();
      });

      it('keeps a row\'s field covered while it is left alone, and shows only what is still open once the others are applied', async () => {
        renderSavedInvoice(billOf(['independent_read_disagrees_batchNumber=AZT2402', 'independent_read_disagrees_mrp=125'])); await editSelectedInvoice();
        fireEvent.click(within(await findRow('Line 1 · Batch')).getByRole('button', { name: 'Read again as AZT2402' }));
        expect(await screen.findByText('1 fix applied. Stock has not changed.')).toBeInTheDocument();
        expect(stateOf('Batch')).toHaveTextContent('Verified');
        expect(stateOf('MRP')).toBeNull();
        expect(await findRow('Line 1 · MRP')).toBeVisible();
      });

      it('still marks a covered field red when its value is invalid', async () => {
        renderSavedInvoice(billOf(['independent_read_disagrees_batchNumber=AZT2402'], { batchNumber: '' })); await editSelectedInvoice();
        await findRow('Line 1 · Batch');
        expect(stateOf('Batch')).toHaveTextContent('Needs correction');
      });
    });

    describe('in the page chrome', () => {
      it('tells the page a bill is in review while the table shows, and that it ended on unmount, leaving out the recent list and the stand-alone guide', async () => {
        const onReviewFocus = jest.fn();
        api.getPharmacyPurchaseInvoiceById.mockResolvedValueOnce(billOf(['independent_read_disagrees_batchNumber=AZT2402']));
        const view = render(<PurchaseInvoiceWorkbench invoiceId={draftInvoice.id} onReviewFocus={onReviewFocus} />);
        await editSelectedInvoice();
        await findRow('Line 1 · Batch');
        expect(onReviewFocus).toHaveBeenLastCalledWith(true);
        expect(screen.queryByText('Recent invoices')).not.toBeInTheDocument();
        expect(screen.getAllByText('Review status guide')).toHaveLength(1);
        view.unmount();
        expect(onReviewFocus).toHaveBeenLastCalledWith(false);
      });

      it('keeps the browser from re-anchoring the scroll position when the bill swaps to its posted view, so the page does not jolt on Confirm', async () => {
        renderSavedInvoice(billOf(['independent_read_disagrees_batchNumber=AZT2402'])); await editSelectedInvoice();
        await findRow('Line 1 · Batch');
        expect(table().closest('.\\[overflow-anchor\\:none\\]')).not.toBeNull();
      });

      it('keeps the focused page for a bill whose stock is already added, so the posted message stays on screen without a scroll', async () => {
        const onReviewFocus = jest.fn();
        api.getPharmacyPurchaseInvoiceById.mockResolvedValueOnce({ ...draftInvoice, status: 'STOCK_COMMITTED', stockCommittedAt: '2026-11-03T00:00:00Z', stockCommitReference: 'DONE' });
        render(<PurchaseInvoiceWorkbench invoiceId={draftInvoice.id} onReviewFocus={onReviewFocus} />);
        await screen.findByRole('status', { name: 'Stock status' });
        expect(screen.queryByRole('region', { name: 'Check before adding stock' })).not.toBeInTheDocument();
        expect(onReviewFocus).toHaveBeenLastCalledWith(true);
        expect(screen.queryByText('Recent invoices')).not.toBeInTheDocument();
      });

      it('does not ask for the focused page on the intake home, where no bill is open', async () => {
        const onReviewFocus = jest.fn();
        render(<PurchaseInvoiceWorkbench onReviewFocus={onReviewFocus} />);
        await screen.findByRole('heading', { name: 'Scan or enter bill' });
        expect(onReviewFocus).not.toHaveBeenCalledWith(true);
      });
    });

    describe('in the counts', () => {
      it('counts what is left at the top of the table, and beside Confirm, and drops it as a row is filled in', async () => {
        renderSavedInvoice({ ...draftInvoice, distributorDlNo: '' }); await editSelectedInvoice();
        const row = await findRow('Bill · Drug licence no.');
        await waitFor(() => leftToFix(1));
        expectPostingBlocked();
        expect(document.getElementById('purchase-posting-guidance')).toHaveTextContent('1 left to fix above.');
        fireEvent.change(within(row).getByLabelText('Drug licence no.'), { target: { value: '20B-TS/HYD/2023-1' } });
        fireEvent.keyDown(within(row).getByLabelText('Drug licence no.'), { key: 'Enter' });
        await waitFor(() => leftToFix(0));
        expect(screen.queryByRole('navigation', { name: 'Invoice checks' })).not.toBeInTheDocument();
      });

      it('keeps the actions pinned while rows wait', async () => {
        renderSavedInvoice(billOf(['independent_read_disagrees_batchNumber=AZT2402'])); await editSelectedInvoice();
        await findRow('Line 1 · Batch');
        expect(screen.getByRole('region', { name: 'Invoice actions' })).toHaveClass('sticky');
      });
    });

    describe('in the product matching', () => {
      const rega = { id: 'rega', name: 'REGA-NP SERUM PLUS', manufacturerName: 'Rega Pharma', packSizeLabel: '60 ml', productKind: 'COSMETIC', type: 'cosmetic', price: 559 };
      const near = { drug: rega, score: 40, confidence: 'LOW', sameName: false, differences: [], mismatches: ['Product names differ'], reasons: ['part of the name matches'] };
      const matches = (...rows: [any[], string][]) => ({ matches: rows.map(([candidates, state], lineIndex) => ({ lineIndex, ocr: {}, candidates, recommendedAction: candidates.length ? 'REVIEW_MATCHES' : 'CREATE_NEW', matchLabel: 'Possible match', catalogueResolution: { state } })) });
      const linesOf = (...names: string[]) => ({ ...draftInvoice, items: names.map((name, index) => ({ ...draftInvoice.items[0], id: `item-${index}`, productName: name, batchNumber: `B${index}` })) });
      const section = () => within(document.getElementById('purchase-master-matching') as HTMLElement);
      const detailsOf = () => (document.getElementById('purchase-master-matching') as HTMLElement).closest('details') as HTMLDetailsElement;

      beforeEach(() => { mockPurchaseAccess = { ...mockPurchaseAccess, catalogDetails: true } as typeof mockPurchaseAccess; });

      it('drops the candidate and Confirm Match for a line with a row, and starts the section closed', async () => {
        api.suggestPharmacyPurchaseMasterMatches.mockResolvedValue(matches([[near], 'missing']));
        renderSavedInvoice(linesOf('REGA NP SERUM')); await editSelectedInvoice();
        const row = await findRow('Line 1 · Product');
        expect(row).toHaveTextContent('REGA NP SERUM → REGA-NP SERUM PLUS · 60 ml · Rega Pharma');
        expect(screen.queryByRole('region', { name: 'Invoice product checks' })).not.toBeInTheDocument();
        expect(section().queryByRole('button', { name: 'Confirm Match' })).not.toBeInTheDocument();
        expect(section().queryByText('part of the name matches')).not.toBeInTheDocument();
        expect(section().queryByText(/Possible match/)).not.toBeInTheDocument();
        expect(section().queryByText(/REGA-NP SERUM PLUS/)).not.toBeInTheDocument();
        expect(section().getByLabelText('Search saved products')).toBeInTheDocument();
        expect(detailsOf().open).toBe(false);
      });

      it('keeps every product that has no saved-product row in the matching section, with its candidate and Confirm Match', async () => {
        api.suggestPharmacyPurchaseMasterMatches.mockResolvedValue(matches([[near], 'missing'], [[], 'missing'], [[near], 'ambiguous']));
        renderSavedInvoice(linesOf('REGA NP SERUM', 'UNKNOWN CREAM', 'REGA NP SERUM B')); await editSelectedInvoice();
        await findRow('Line 1 · Product');
        expect(table()).toHaveTextContent('More than one saved product matches. Ask a catalogue editor.');
        expect(detailsOf().open).toBe(false);
        expect(section().getAllByRole('button', { name: 'Confirm Match' })).toHaveLength(1);
        expect(section().getAllByLabelText('Search saved products')).toHaveLength(3);
        expectPostingBlocked();
      });
    });

    describe('in the supplier section', () => {
      const savedSuppliers = (rows: any[]) => api.get.mockImplementation(async (url: string) => (url === '/pharmacy/purchase-invoices/suppliers' ? rows : []));
      const warning = /A saved supplier has this name or GSTIN with different details/;

      it('drops the warning while the table has a Supplier row, and keeps the saved supplier list', async () => {
        savedSuppliers([{ id: 's1', name: 'Apex Distributors Pvt Ltd', gstNumber: '36ABCDE1234F1Z5' }]);
        renderSavedInvoice(); await editSelectedInvoice();
        expect(await findRow('Bill · Supplier')).toBeVisible();
        expect(screen.queryByText(warning)).not.toBeInTheDocument();
        expect(screen.getByLabelText('Saved supplier')).toBeEnabled();
      });

      it('keeps the warning when the table has no Supplier row', async () => {
        savedSuppliers([{ id: 's1', name: 'Other One', gstNumber: '36ABCDE1234F1Z5' }, { id: 's2', name: 'Other Two', gstNumber: '36ABCDE1234F1Z5' }]);
        renderSavedInvoice(); await editSelectedInvoice();
        expect(await screen.findByText(warning)).toBeInTheDocument();
        expect(within(table()).queryByText('Bill · Supplier')).not.toBeInTheDocument();
      });
    });
  });

  it('offers inline catalogue recovery after a review rejection without committing stock', async () => {
    mockPurchaseAccess = { ...mockPurchaseAccess, catalogDetails: true } as typeof mockPurchaseAccess;
    api.reviewPharmacyPurchaseInvoice.mockRejectedValue(Object.assign(new Error('Line 1 needs a catalogue product.'), {
      status: 400, body: { code: 'PURCHASE_CATALOG_REVIEW_REQUIRED', reason: 'missing', lineNumber: 1 },
    }));
    api.suggestPharmacyPurchaseMasterMatches.mockResolvedValueOnce({ matches: [{ lineIndex: 0, ocr: {}, candidates: [], recommendedAction: 'REVIEW_MATCHES', catalogueResolution: { state: 'ready', product: { id: 'ready', name: 'Azithral 500 Tablet' } } }] }).mockResolvedValue({ matches: [{ lineIndex: 0, ocr: {}, candidates: [], recommendedAction: 'CREATE_NEW' }] });
    renderSavedInvoice(); await editSelectedInvoice();
    await reviewConfirmation();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm reviewed values & add stock' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Fix products on this invoice' }));
    await waitFor(() => expect(screen.getByText('Create new item', { selector: 'summary' })).toBeVisible());
    expect(screen.getByLabelText('Search saved products')).toBeVisible();
    fireEvent.change(screen.getByLabelText('Product'), { target: { value: 'Corrected tablet' } });
    await waitFor(() => expect(api.suggestPharmacyPurchaseMasterMatches).toHaveBeenLastCalledWith({ items: [expect.objectContaining({ productName: 'Corrected tablet', batchNumber: 'AZT2401', quantityPurchased: 1, taxableAmount: 100 })], supplierGstin: '36ABCDE1234F1Z5' }));
    expect(api.confirmPharmacyPurchaseMaster).not.toHaveBeenCalled();
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
    expect(screen.queryByRole('checkbox', { name: /I verified the invoice/ })).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save draft' })).toBeEnabled());
    saveCurrentInvoice();
    await waitFor(() => expect(api.updatePharmacyPurchaseInvoiceDraft).toHaveBeenLastCalledWith('pinv-1', expect.objectContaining({ items: [expect.objectContaining({ productName: 'Corrected tablet', batchNumber: 'AZT2401', quantityPurchased: 1, taxableAmount: 100 })] })));
  });

  it('reopens a reviewed unposted bill and offers add, match and name correction in place', async () => {
    mockPurchaseAccess = { ...mockPurchaseAccess, catalogDetails: true, reopenReview: true } as typeof mockPurchaseAccess;
    api.reopenPharmacyPurchaseInvoiceReview.mockResolvedValue({ ...draftInvoice, updatedAt: '2026-10-15T08:00:00.000Z' });
    api.suggestPharmacyPurchaseMasterMatches.mockResolvedValue({ matches: [{ lineIndex: 0, ocr: {}, candidates: [], recommendedAction: 'CREATE_NEW' }] });
    renderSavedInvoice({ ...draftInvoice, status: 'REVIEWED' });
    fireEvent.change(await screen.findByLabelText('Reason to reopen review'), { target: { value: 'Correct product identity against invoice' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Reopen review and fix products' }));
    expect(await screen.findByText('Create new item', { selector: 'summary' })).toBeVisible();
    expect(api.reopenPharmacyPurchaseInvoiceReview).toHaveBeenCalledWith('pinv-1', draftInvoice.updatedAt, 'Correct product identity against invoice');
    expect(screen.getByLabelText('Product')).toBeEnabled();
    expect(screen.getByLabelText('Search saved products')).toBeVisible();
    expect(screen.queryByRole('checkbox', { name: /I verified the invoice/ })).not.toBeInTheDocument();
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
    expect(api.createPharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
    saveCurrentInvoice();
    await waitFor(() => expect(api.updatePharmacyPurchaseInvoiceDraft).toHaveBeenCalledWith('pinv-1', expect.objectContaining({ expectedUpdatedAt: '2026-10-15T08:00:00.000Z' })));
  });

  it('keeps a reviewed bill locked when reopening fails and offers a saved-status reload', async () => {
    mockPurchaseAccess = { ...mockPurchaseAccess, catalogDetails: true, reopenReview: true } as typeof mockPurchaseAccess;
    api.reopenPharmacyPurchaseInvoiceReview.mockRejectedValue(new Error('Invoice changed. Reload the saved invoice.'));
    renderSavedInvoice({ ...draftInvoice, status: 'REVIEWED' });
    fireEvent.change(await screen.findByLabelText('Reason to reopen review'), { target: { value: 'Correct product identity against invoice' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Reopen review and fix products' }));
    expect(await screen.findByText('Invoice changed. Reload the saved invoice.')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Create new item' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Compare with saved version' })).toBeEnabled();
    expect(api.suggestPharmacyPurchaseMasterMatches).not.toHaveBeenCalled();
    expect(api.updatePharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
  });

  it.each([
    { status: 'STOCK_COMMITTED', stockCommittedAt: '2026-10-19T00:00:00Z', reopenReview: true, create: true, review: true },
    { status: 'REVIEWED', reopenReview: false, create: true, review: true },
    { status: 'REVIEWED', reopenReview: true, create: false, review: true },
    { status: 'REVIEWED', reopenReview: true, create: true, review: false },
  ])('does not offer reopening without eligibility: %p', async ({ status, ...access }) => {
    mockPurchaseAccess = { ...mockPurchaseAccess, ...access } as typeof mockPurchaseAccess;
    renderSavedInvoice({ ...draftInvoice, status, ...(status === 'STOCK_COMMITTED' ? {stockCommittedAt:'2026-10-19T00:00:00Z'} : {}) });
    await screen.findByRole('status', { name: 'Stock status' });
    expect(screen.queryByRole('button', { name: 'Reopen review and fix products' })).not.toBeInTheDocument();
  });

  it('summarizes paid plus free stock units and tax-exclusive indicative margin without pack multiplication', async () => {
    const invoice = { ...draftInvoice, items: [{ ...draftInvoice.items[0], packSize: 'Strip of 10', packUnitType: 'STRIPS', quantityPurchased: 2, freeQuantity: 1, mrp: 112, purchaseRate: 75, cgstPercent: 6, sgstPercent: 6, taxableAmount: 150, gstAmount: 18, lineTotal: 168 }], taxableAmount: 150, totalGst: 18, netPayable: 168 };
    renderSavedInvoice(invoice); await editSelectedInvoice();
    const summary = screen.getByLabelText('Receipt quantity and margin summary');
    for (const [label, value] of [['Paid stock units', '2'], ['Free stock units', '1'], ['Received stock units', '3'], ['Indicative margin at MRP', '50.00%']]) {
      expect(within(within(summary).getByText(label).parentElement!).getByText(value)).toBeInTheDocument();
    }
    fireEvent.change(screen.getByLabelText('MRP'), { target: { value: '0' } });
    expect(within(summary).getByText('Unknown')).toBeInTheDocument();
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
  });

  it('saves a new cosmetic through the invoice page with blank clinical fields', async () => {
    mockPurchaseAccess = { ...mockPurchaseAccess, catalogDetails: true } as typeof mockPurchaseAccess;
    api.getPharmacyPurchaseInvoices.mockResolvedValue({ data: [draftInvoice] });
    api.suggestPharmacyPurchaseMasterMatches.mockResolvedValue({ matches: [{ lineIndex: 0, ocr: {}, candidates: [], recommendedAction: 'CREATE_NEW' }] });
    api.confirmPharmacyPurchaseMaster.mockResolvedValue({ action: 'CREATE_NEW', drug: { id: 'cosmetic', name: 'Example cosmetic', productKind: 'COSMETIC', requiresPrescription: false, catalogIssues: [] }, linePatch: {} });
    renderSavedInvoice(draftInvoice); await editSelectedInvoice();
    fireEvent.click(await screen.findByText('Create new item', { selector: 'summary' }));
    fireEvent.change(screen.getByLabelText('Product kind'), { target: { value: 'COSMETIC' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create new item' }));
    await waitFor(() => expect(api.confirmPharmacyPurchaseMaster).toHaveBeenCalledWith(expect.objectContaining({ action: 'CREATE_NEW', catalog: { productKind: 'COSMETIC', category: 'Cosmetic', composition1: '', dosageForm: '', strength: '', requiresPrescription: false } })));
    expect(await screen.findByText('Created Example cosmetic')).toBeInTheDocument();
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
  });

  it('starts the new product form with no kind chosen and blocks creation until staff choose one', async () => {
    mockPurchaseAccess = { ...mockPurchaseAccess, catalogDetails: true } as typeof mockPurchaseAccess;
    api.getPharmacyPurchaseInvoices.mockResolvedValue({ data: [draftInvoice] });
    api.suggestPharmacyPurchaseMasterMatches.mockResolvedValue({ matches: [{ lineIndex: 0, ocr: {}, candidates: [], recommendedAction: 'CREATE_NEW' }] });
    api.confirmPharmacyPurchaseMaster.mockResolvedValue({ action: 'CREATE_NEW', drug: { id: 'cosmetic', name: 'Example cosmetic', productKind: 'COSMETIC', requiresPrescription: false, catalogIssues: [] }, linePatch: {} });
    renderSavedInvoice(draftInvoice); await editSelectedInvoice();
    fireEvent.click(await screen.findByText('Create new item', { selector: 'summary' }));
    expect(screen.getByLabelText('Product kind')).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Create new item' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Product kind'), { target: { value: 'COSMETIC' } });
    expect(screen.getByLabelText('Category (required)')).toHaveValue('Cosmetic');
    fireEvent.click(screen.getByRole('button', { name: 'Create new item' }));
    await waitFor(() => expect(api.confirmPharmacyPurchaseMaster).toHaveBeenCalledWith(expect.objectContaining({ action: 'CREATE_NEW', catalog: { productKind: 'COSMETIC', category: 'Cosmetic', composition1: '', dosageForm: '', strength: '', requiresPrescription: false } })));
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
  });

  it('keeps the new product kind editable and blank until staff confirm one', async () => {
    mockPurchaseAccess = { ...mockPurchaseAccess, catalogDetails: true } as typeof mockPurchaseAccess;
    api.getPharmacyPurchaseInvoices.mockResolvedValue({ data: [draftInvoice] });
    api.suggestPharmacyPurchaseMasterMatches.mockResolvedValue({ matches: [{ lineIndex: 0, ocr: {}, candidates: [], recommendedAction: 'CREATE_NEW' }] });
    renderSavedInvoice(draftInvoice); await editSelectedInvoice();
    fireEvent.click(await screen.findByText('Create new item', { selector: 'summary' }));
    fireEvent.change(screen.getByLabelText('Product kind'), { target: { value: 'COSMETIC' } });
    expect(screen.getByRole('button', { name: 'Create new item' })).toBeEnabled();
    fireEvent.change(screen.getByLabelText('Product kind'), { target: { value: 'CONSUMABLE' } });
    expect(screen.getByLabelText('Product kind')).toHaveValue('CONSUMABLE');
    fireEvent.change(screen.getByLabelText('Product kind'), { target: { value: '' } });
    expect(screen.getByLabelText('Product kind')).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Create new item' })).toBeDisabled();
    expect(api.confirmPharmacyPurchaseMaster).not.toHaveBeenCalled();
  });

  it.each([true, false])('enforces saved product edit capability (%s) on the invoice screen', async editProduct => {
    mockPurchaseAccess = { ...mockPurchaseAccess, catalogDetails: true, editProduct } as typeof mockPurchaseAccess;
    api.getPharmacyPurchaseInvoices.mockResolvedValue({ data: [draftInvoice] });
    const drug = { id: 'legacy', name: 'Example cosmetic', type: 'allopathy', category: 'Uncategorized', dosageForm: 'Tablet', strength: 'Review strength', catalogIssues: ['category', 'strength'] };
    api.suggestPharmacyPurchaseMasterMatches.mockResolvedValue({ matches: [{ lineIndex: 0, ocr: {}, candidates: [{ drug, score: 99, confidence: 'HIGH' }], recommendedAction: 'MATCH_EXISTING' }] });
    api.patch.mockResolvedValue({ ...drug, productKind: 'COSMETIC', type: 'cosmetic', category: 'Cosmetic', composition1: null, dosageForm: null, strength: null, requiresPrescription: false, catalogIssues: [] });
    renderSavedInvoice(draftInvoice); await editSelectedInvoice();
    await screen.findByText('Check or correct saved product details');
    if (!editProduct) {
      expect(screen.queryByRole('button', { name: 'Save details and recheck invoice' })).not.toBeInTheDocument();
      expect(screen.getByText(/Staff with product-edit permission/)).toBeInTheDocument();
      return;
    }
    const form = screen.getByRole('region', { name: 'Edit saved product details' });
    fireEvent.change(within(form).getByLabelText('Product kind'), { target: { value: 'COSMETIC' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save details and recheck invoice' }));
    await waitFor(() => expect(api.patch).toHaveBeenCalledWith('/pharmacy/purchase-invoices/master-records/legacy', expect.objectContaining({ productKind: 'COSMETIC', dosageForm: '', strength: '', requiresPrescription: false })));
    expect(screen.getByRole('button', { name: 'Save & Process' })).toBeEnabled();
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
  });

  it('keeps Save & Process as the action when product records still block intake', async () => {
    api.getPharmacyPurchaseInvoices.mockResolvedValue({ data: [draftInvoice] });
    api.updatePharmacyPurchaseInvoiceDraft.mockResolvedValue(draftInvoice);
    api.processPharmacyPurchaseInvoice.mockResolvedValue({ invoice: { ...draftInvoice, status: 'RECONCILIATION_FAILED' }, automation: { status: 'SAVED_FOR_REVIEW', issues: ['Line 1: product master is missing or inactive.'] } });
    renderSavedInvoice(draftInvoice); await editSelectedInvoice();
    processCurrentInvoice();
    await waitFor(() => expect(api.processPharmacyPurchaseInvoice).toHaveBeenCalled());
    expect(await screen.findByText(/saved for correction/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save & Process' })).toBeEnabled();
    expectPostingBlocked();
  });

  it('saves a verified supplier in the checklist without changing stock and restores Save & Process', async () => {
    mockPurchaseAccess = { ...mockPurchaseAccess, saveSupplier: true } as typeof mockPurchaseAccess;
    const invoice = { ...draftInvoice, status: 'RECONCILIATION_FAILED', distributorGstin: '36ABCDE1234F1Z1',
      reconciliationIssues: ['AUTO: Automatic intake requires one active saved supplier with matching name and GSTIN. Select a saved supplier or review manually.'] };
    api.getPharmacyPurchaseInvoices.mockResolvedValue({ data: [invoice] });
    api.post.mockResolvedValue({ id: 'supplier-1', name: invoice.distributorName, gstNumber: invoice.distributorGstin });
    renderSavedInvoice(invoice);
    await editSelectedInvoice();
    expect(screen.getByLabelText('Distributor')).toHaveValue(invoice.distributorName);
    expect(await reviewConfirmation()).toBeEnabled();
    await waitFor(() => expect(screen.getByRole('checkbox', { name: /I checked the supplier name and GSTIN/ })).toBeEnabled());
    fireEvent.click(screen.getByRole('checkbox', { name: /I checked the supplier name and GSTIN/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Save verified supplier' }));
    await screen.findByText(/Supplier saved. Stock has not changed/);
    expect(api.post).toHaveBeenCalledWith('/pharmacy/purchase-invoices/suppliers', {
      name: invoice.distributorName, gstNumber: invoice.distributorGstin, verified: true,
    });
    expect(screen.getByRole('button', { name: 'Save & Process' })).toBeEnabled();
    expect(api.updatePharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
    expect(api.processPharmacyPurchaseInvoice).not.toHaveBeenCalled();
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
  });

  it('disables stock actions for create-only staff and does not fetch forbidden lists', async () => {
    mockPurchaseAccess = { read: false, create: true, review: false, commit: false, automate: false };
    render(<PurchaseInvoiceWorkbench />);
    fireEvent.change(screen.getByLabelText('Upload invoice PDF or image'), { target: { files: [new File(['test'], 'invoice.jpg', {type:'image/jpeg'})] } });
    expect(screen.queryByRole('button', {name:'Import & Add Stock'})).not.toBeInTheDocument();
    expect(screen.getByRole('button', {name:'Scan bill'})).toBeEnabled();
    expect(api.getPharmacyPurchaseInvoices).not.toHaveBeenCalled();
    expect(api.getUnlinkedPurchaseDocuments).not.toHaveBeenCalled();
    await act(async () => {});
  });

  it('keeps read-only invoice users from editing or saving', async () => {
    mockPurchaseAccess = { read: true, create: false, review: false, commit: false, automate: false };
    api.getPharmacyPurchaseInvoices.mockResolvedValue({ data: [draftInvoice] });
    renderSavedInvoice(draftInvoice);
    await editSelectedInvoice();
    expect(screen.queryByRole('button', { name:'Save draft' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name:'Import & Add Stock' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Distributor')).toBeDisabled();
    await act(async () => {});
  });

  it('links the archived original when a preview is saved, and shows the download on the saved invoice', async () => {
    const document = { id: 'document-1', fileName: 'original.pdf', mimeType: 'application/pdf', sizeBytes: 1024 };
    (global.fetch as jest.Mock).mockResolvedValue({ ok: true, json: async () => ({ draft: { ...draftInvoice, invoiceDate: '2026-05-01', goodsReceivedDate: '2026-05-02' }, sourceDocument: document }) });
    api.createPharmacyPurchaseInvoiceDraft.mockResolvedValue({ ...draftInvoice, documents: [document] });
    render(<PurchaseInvoiceWorkbench />);
    fireEvent.change(screen.getByLabelText('Upload invoice PDF or image'), { target: { files: [new File(['synthetic'], 'original.pdf', { type: 'application/pdf' })] } });
    fireEvent.click(screen.getByRole('button', { name: 'Scan bill' }));
    const link = await screen.findByRole('link', { name: /Download original: original.pdf/ });
    expect(link).toHaveAttribute('href', '/api/pharmacy/purchase-invoices/documents/document-1');
    saveCurrentInvoice();
    await waitFor(() => expect(api.createPharmacyPurchaseInvoiceDraft).toHaveBeenCalledWith(expect.objectContaining({ sourceDocumentId: 'document-1' })));
    expect(await screen.findByText('Original documents')).toBeInTheDocument();
  });

  it('retains a saved original after OCR failure and recovers its link on remount', async () => {
    const document = { id: 'failed-ocr-document', fileName: 'unreadable.jpg', mimeType: 'image/jpeg', sizeBytes: 3000 };
    (global.fetch as jest.Mock).mockResolvedValue({ ok: false, status: 503, json: async () => ({ message: 'Extraction unavailable', sourceDocument: document }) });
    const first = render(<PurchaseInvoiceWorkbench />);
    fireEvent.change(screen.getByLabelText('Upload invoice PDF or image'), { target: { files: [new File(['synthetic'], 'unreadable.jpg', { type: 'image/jpeg' })] } });
    importAutomatically();
    expect(await screen.findByText(/Stock status unknown. Check the saved purchase/)).toBeVisible();
    expect(await screen.findByRole('link', { name: /Download original: unreadable.jpg/ })).toBeInTheDocument();
    expect(api.createPharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
    first.unmount();
    render(<PurchaseInvoiceWorkbench />);
    expect(await screen.findByRole('link', { name: /Download original: unreadable.jpg/ })).toHaveAttribute('href', '/api/pharmacy/purchase-invoices/documents/failed-ocr-document');
    expect(screen.getByText(/Stock status unknown. Check the saved purchase/)).toBeVisible();
  });

  it('recovers a missing invoice opened directly and retains an inventory reconciliation path', async () => {
    api.getPharmacyPurchaseInvoiceById.mockRejectedValue(Object.assign(new Error('Invoice not found'), { status: 404 }));
    api.post.mockImplementation(async (url, body: any) => {
      expect(url).toBe('/pharmacy/purchase-invoices/ocr/recover-unlinked');
      expect(body).toEqual(expect.objectContaining({ legacy: true, invoiceId: 'missing-invoice', reason: 'Missing saved invoice opened from handoff' }));
      expect(JSON.parse(sessionStorage.getItem('purchase-intake:branch-1:user-1:missing-invoice')!).unlinkedRecoveryId).toBe(body.recoveryId);
      return { attemptId: body.recoveryId, outcome: 'RETRY_REJECTED', stockOutcome: 'UNVERIFIED', invoiceId: 'missing-invoice' } as any;
    });
    render(<PurchaseInvoiceWorkbench invoiceId="missing-invoice" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Recover legacy or missing invoice' }));
    await giveRecoveryReason('Missing saved invoice opened from handoff');
    expect(await screen.findByRole('region', { name: 'Rejected uncertain import' })).toHaveTextContent('does not mean no stock was posted');
    expect(screen.getByRole('link', { name: /Reconcile physical inventory/ })).toHaveAttribute('href', '/dashboard/inventory?area=stock&view=COUNT');
    expect(api.createPharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
  });

  it('opens interrupted import recovery from a fresh intake without browser draft state', async () => {
    render(<PurchaseInvoiceWorkbench />);
    const recoveryButton = await screen.findByRole('button', { name: 'Recover interrupted import' });
    expect(recoveryButton).toBeVisible();
    fireEvent.click(recoveryButton);
    const input = screen.getByRole('textbox', { name: 'Import attempt ID' });
    fireEvent.change(input, { target: { value: 'ec73be65-0152-4bb1-8be6-399d78901a57' } });
    expect(input).toHaveValue('ec73be65-0152-4bb1-8be6-399d78901a57');
    expect(api.createPharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
  });

  it('ignores a late product match after delegated recovery locks the invoice', async () => {
    const attemptId = 'ec73be65-0152-4bb1-8be6-399d78901a57';
    const drug = { id: 'catalogue-1', name: 'Azithral 500mg Tablet', price: 120 };
    const message = 'Matched the invoice product to the catalogue';
    const confirmation = {
      action: 'MATCH_EXISTING',
      drug,
      linePatch: { productName: drug.name },
      message,
    };
    let resolveConfirmation!: (result: typeof confirmation) => void;
    api.confirmPharmacyPurchaseMaster.mockReturnValue(new Promise<typeof confirmation>(resolve => {
      resolveConfirmation = resolve;
    }));
    api.suggestPharmacyPurchaseMasterMatches.mockResolvedValue({
      matches: [{ lineIndex: 0, ocr: {}, candidates: [{ drug, score: 95, confidence: 'HIGH' }], recommendedAction: 'REVIEW_MATCHES' }],
    });
    api.post.mockRejectedValue(new Error('Recovery is temporarily unavailable'));
    renderSavedInvoice();
    await editSelectedInvoice();

    fireEvent.click(screen.getByRole('button', { name: 'Recover interrupted import' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Import attempt ID' }), { target: { value: attemptId } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Recovery reason' }), { target: { value: 'Check the interrupted import' } });
    expect(screen.getByLabelText('Product')).toHaveValue(draftInvoice.items[0].productName);
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm Match' }));
    expect(api.confirmPharmacyPurchaseMaster).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Recover import outcome' }));
    expect(api.post).toHaveBeenCalledWith('/pharmacy/purchase-invoices/ocr/recover-delegated', expect.objectContaining({ attemptId }));
    expect(await screen.findByText('Recovery is temporarily unavailable')).toBeVisible();
    expect(screen.getByText(/Stock status unknown. Check the saved purchase/)).toBeVisible();

    await act(async () => { resolveConfirmation(confirmation); });

    expect(screen.getByText(/Stock status unknown. Check the saved purchase/)).toBeVisible();
    expect(screen.getByLabelText('Product')).toHaveValue(draftInvoice.items[0].productName);
    expect(screen.queryByText(message)).not.toBeInTheDocument();
  });

  it('recovers a colleague handoff through a durable matching no-stock result', async () => {
    const id = 'ec73be65-0152-4bb1-8be6-399d78901a57';
    const key = `purchase-intake:branch-1:user-1:${id}`;
    api.post.mockImplementation(async (url, body: any) => {
      expect(url).toBe('/pharmacy/purchase-invoices/ocr/recover-delegated');
      expect(body).toEqual({ attemptId: id, originalActorId: 'original-operator', reason: 'Continue the interrupted shift', sourceDocumentIds: ['source-1'] });
      const saved = JSON.parse(sessionStorage.getItem(key)!);
      expect(saved.importAttemptId).toBe(id);
      expect(saved.unknownStockInvoiceId).toBe('unconfirmed-import');
      expect(saved.delegatedRecovery.originalActorId).toBe('original-operator');
      return { attemptId: id, outcome: 'NO_STOCK_WRITTEN', invoiceId: null, message: 'Stopped safely before invoice creation.' } as any;
    });
    const first = render(<PurchaseInvoiceWorkbench recoveryAttemptId={id} recoveryActorId="original-operator" recoverySourceIds={['source-1']} />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Recovery reason' }), { target: { value: 'Continue the interrupted shift' } });
    fireEvent.click(screen.getByRole('button', { name: 'Recover import outcome' }));
    expect(await screen.findByText(/This import is stopped. It created no invoice or stock/)).toBeVisible();
    await waitFor(() => expect(JSON.parse(sessionStorage.getItem(key)!).unknownStockInvoiceId).toBeNull());
    first.unmount();
    render(<PurchaseInvoiceWorkbench recoveryAttemptId={id} recoveryActorId="original-operator" />);
    expect(screen.queryByText(/Stock status unknown. Check the saved purchase/)).not.toBeInTheDocument();
    expect(api.createPharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
  });

  it('keeps delegated missing-invoice rejection locked and offers physical reconciliation', async () => {
    const id = 'ec73be65-0152-4bb1-8be6-399d78901a57';
    api.post.mockResolvedValue({ attemptId: id, outcome: 'RETRY_REJECTED', stockOutcome: 'UNVERIFIED', invoiceId: 'missing-invoice' } as any);
    render(<PurchaseInvoiceWorkbench recoveryAttemptId={id} invoiceId="missing-invoice" />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Recovery reason' }), { target: { value: 'Saved invoice is missing' } });
    fireEvent.click(screen.getByRole('button', { name: 'Recover import outcome' }));
    expect(await screen.findByRole('region', { name: 'Rejected uncertain import' })).toHaveTextContent('does not mean no stock was posted');
    expect(screen.getByRole('link', { name: /Reconcile physical inventory/ })).toHaveAttribute('href', '/dashboard/inventory?area=stock&view=COUNT');
    expect(api.getPharmacyPurchaseInvoiceById).not.toHaveBeenCalled();
    expect(api.createPharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
  });

  it('opens only the exact invoice returned by delegated recovery', async () => {
    const id = 'ec73be65-0152-4bb1-8be6-399d78901a57';
    api.post.mockResolvedValue({ attemptId: id, outcome: 'DRAFT_SAVED', invoiceId: 'pinv-1' } as any);
    render(<PurchaseInvoiceWorkbench recoveryAttemptId={id} />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Recovery reason' }), { target: { value: 'Find the invoice already saved' } });
    fireEvent.click(screen.getByRole('button', { name: 'Recover import outcome' }));
    await waitFor(() => expect(screen.getByLabelText('Invoice No.')).toHaveValue('APX-001'));
    expect(api.getPharmacyPurchaseInvoiceById).toHaveBeenCalledWith('pinv-1');
    expect(screen.queryByText(/Stock status unknown. Check the saved purchase/)).not.toBeInTheDocument();
    expect(api.createPharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
  });

  it('keeps safe-stop stock outcome and usable next steps when the backend supplies only a diagnostic', async () => {
    const document = { id: 'stopped-document', fileName: 'supplier.jpg', mimeType: 'image/jpeg', sizeBytes: 3000 };
    (global.fetch as jest.Mock).mockResolvedValue({ ok: false, status: 503, json: async () => ({ message: 'Extraction unavailable', sourceDocument: document }) });
    api.post.mockImplementation(async (url: any) => ({ attemptId: String(url).split('/').at(-2), outcome: 'NO_STOCK_WRITTEN', invoiceId: null, message: 'Interrupted import stopped safely before invoice creation.' }) as any);
    render(<PurchaseInvoiceWorkbench />);
    fireEvent.change(screen.getByLabelText('Upload invoice PDF or image'), { target: { files: [new File(['synthetic'], 'supplier.jpg', { type: 'image/jpeg' })] } });
    importAutomatically();
    fireEvent.click(await screen.findByRole('button', { name: 'Resolve interrupted import' }));
    expect(await screen.findByText(/This import is stopped. It created no invoice or stock/)).toBeVisible();
    expect(screen.getByText(/Enter complete invoice manually/,{ selector: '[role="status"]' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Enter complete invoice manually' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Reject this upload' })).toBeEnabled();
    expect(screen.getByLabelText('Upload invoice PDF or image')).toBeEnabled();
    expect(api.createPharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
  });

  it.each(['failed', 'wrong-attempt', 'unknown', 'malformed-no-stock'])('retains the original lock after %s delegated recovery', async outcome => {
    const id = 'ec73be65-0152-4bb1-8be6-399d78901a57';
    if (outcome === 'failed') api.post.mockRejectedValue(new Error('Lost response'));
    else api.post.mockResolvedValue({ attemptId: outcome === 'wrong-attempt' ? 'different-attempt' : id,
      outcome: outcome === 'unknown' ? 'UNKNOWN' : 'NO_STOCK_WRITTEN', invoiceId: outcome === 'malformed-no-stock' ? 'invoice-unknown' : null } as any);
    render(<PurchaseInvoiceWorkbench recoveryAttemptId={id} recoveryActorId="original-operator" />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Recovery reason' }), { target: { value: 'Check the interrupted import' } });
    fireEvent.click(screen.getByRole('button', { name: 'Recover import outcome' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Recover import outcome' })).toBeEnabled());
    expect(screen.getByText(/Stock status unknown. Check the saved purchase/)).toBeVisible();
    expect(JSON.parse(sessionStorage.getItem(`purchase-intake:branch-1:user-1:${id}`)!).importAttemptId).toBe(id);
    expect(screen.queryByRole('link', { name: 'Open another recovery page' })).not.toBeInTheDocument();
    expect(api.createPharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
  });

  it('lets a malformed recovery reference be corrected before any dispatch', async () => {
    const id = 'ec73be65-0152-4bb1-8be6-399d78901a57';
    api.post.mockResolvedValue({ attemptId: id, outcome: 'NO_STOCK_WRITTEN', invoiceId: null, message: 'Corrected reference recovered safely.' } as any);
    render(<PurchaseInvoiceWorkbench recoveryAttemptId="mistyped-reference" />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Recovery reason' }), { target: { value: 'Recover the intended attempt' } });
    fireEvent.click(screen.getByRole('button', { name: 'Recover import outcome' }));
    expect(await screen.findByText('Enter a valid import attempt ID from the handoff.')).toBeVisible();
    expect(api.post).not.toHaveBeenCalled();
    const reference = screen.getByRole('textbox', { name: 'Import attempt ID' });
    expect(reference).toBeEnabled();
    fireEvent.change(reference, { target: { value: id } });
    fireEvent.click(screen.getByRole('button', { name: 'Recover import outcome' }));
    expect(await screen.findByText(/This import is stopped. It created no invoice or stock/)).toBeVisible();
    expect(api.post).toHaveBeenCalledTimes(1);
  });

  it('locks a malformed handoff invoice until exact readback and keeps the attempt reference editable', async () => {
    let finishRead!: (value: unknown) => void;
    api.getPharmacyPurchaseInvoiceById.mockImplementationOnce(() => new Promise(resolve => { finishRead = resolve; }));
    render(<PurchaseInvoiceWorkbench recoveryAttemptId="mistyped-reference" invoiceId="known-invoice" />);
    const reference = screen.getByRole('textbox', { name: 'Import attempt ID' });
    expect(reference).toBeEnabled();
    fireEvent.change(reference, { target: { value: 'ec73be65-0152-4bb1-8be6-399d78901a57' } });
    fireEvent.change(screen.getByLabelText('Upload invoice PDF or image'), { target: { files: [new File(['synthetic'], 'must-not-import.jpg', { type: 'image/jpeg' })] } });
    fireEvent.click(screen.getByText('Automatic import'));
    expect(screen.getByText(/Stock status unknown. Check the saved purchase/)).toBeVisible();
    const importButton = screen.queryByRole('button', { name: 'Import & Add Stock' });
    if (importButton) { expect(importButton).toBeDisabled(); fireEvent.click(importButton); }
    expect(global.fetch).not.toHaveBeenCalled();
    expect(api.createPharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
    await waitFor(() => expect(api.getPharmacyPurchaseInvoiceById).toHaveBeenCalledWith('known-invoice'));
    await act(async () => finishRead({ ...draftInvoice, id: 'known-invoice', invoiceNumber: 'KNOWN-001' }));
    await waitFor(() => expect(screen.getByLabelText('Invoice No.')).toHaveValue('KNOWN-001'));
    expect(screen.queryByText(/Stock status unknown. Check the saved purchase/)).not.toBeInTheDocument();
    expect(reference).toHaveValue('ec73be65-0152-4bb1-8be6-399d78901a57');
    expect(api.createPharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
  });

  it('persists fresh automatic retry attribution before dispatch after colleague recovery', async () => {
    const previousId = 'ec73be65-0152-4bb1-8be6-399d78901a57';
    const key = `purchase-intake:branch-1:user-1:${previousId}`;
    api.post.mockResolvedValue({ attemptId: previousId, outcome: 'NO_STOCK_WRITTEN', invoiceId: null, message: 'Previous attempt stopped safely.' } as any);
    render(<PurchaseInvoiceWorkbench recoveryAttemptId={previousId} recoveryActorId="previous-operator" recoverySourceIds={['previous-source']} />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Recovery reason' }), { target: { value: 'Recover the old interrupted attempt' } });
    fireEvent.click(screen.getByRole('button', { name: 'Recover import outcome' }));
    await screen.findByText(/This import is stopped. It created no invoice or stock/);
    await waitFor(() => expect(JSON.parse(sessionStorage.getItem(key)!).delegatedRecovery.originalActorId).toBe('previous-operator'));
    let persistedAtDispatch: any;
    let sentAttemptId: FormDataEntryValue | null = null;
    (global.fetch as jest.Mock).mockImplementation((_url, request) => {
      sentAttemptId = (request.body as FormData).get('attemptId');
      persistedAtDispatch = JSON.parse(sessionStorage.getItem(key)!);
      return Promise.reject(new Error('New response interrupted'));
    });
    fireEvent.change(screen.getByLabelText('Upload invoice PDF or image'), { target: { files: [new File(['synthetic'], 'new-attempt.jpg', { type: 'image/jpeg' })] } });
    importAutomatically();
    await screen.findByText(/The automatic import outcome could not be confirmed/);
    expect(sentAttemptId).not.toBe(previousId);
    expect(persistedAtDispatch.importAttemptId).toBe(sentAttemptId);
    expect(persistedAtDispatch.delegatedRecovery).toEqual({ attemptId: sentAttemptId, originalActorId: 'user-1', invoiceId: '', sourceDocumentIds: [], reason: '' });
    expect(persistedAtDispatch.unknownStockInvoiceId).toBe('unconfirmed-import');
  });

  it('keeps a rejected reference while opening a separate page for a correction', async () => {
    const id = 'ec73be65-0152-4bb1-8be6-399d78901a57';
    api.post.mockRejectedValue(Object.assign(new Error('Import attempt not found'), { status: 404 }));
    render(<PurchaseInvoiceWorkbench recoveryAttemptId={id} recoveryActorId="original-operator" />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Recovery reason' }), { target: { value: 'Check this handoff' } });
    fireEvent.click(screen.getByRole('button', { name: 'Recover import outcome' }));
    const separate = await screen.findByRole('link', { name: 'Open another recovery page' });
    expect(separate).toHaveAttribute('target', '_blank');
    expect(separate).toHaveAttribute('href', `/dashboard/inventory?area=purchases&view=intake&new=recovery-${id}`);
    expect(screen.getByText(/Stock status unknown. Check the saved purchase/)).toBeVisible();
    expect(JSON.parse(sessionStorage.getItem(`purchase-intake:branch-1:user-1:${id}`)!).importAttemptId).toBe(id);
  });

  it.each(['read', 'create', 'review'] as const)('offers copyable handoff without mutating when purchase %s access is absent', async missing => {
    mockPurchaseAccess[missing] = false;
    const id = 'ec73be65-0152-4bb1-8be6-399d78901a57';
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: jest.fn().mockRejectedValue(new Error('Clipboard blocked')) } });
    render(<PurchaseInvoiceWorkbench recoveryAttemptId={id} recoveryActorId="original-operator" invoiceId="missing-invoice" recoverySourceIds={['source-1', 'source-2']} />);
    expect(screen.queryByRole('button', { name: 'Recover import outcome' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Copy recovery handoff' }));
    const fallback = await screen.findByText(/Could not copy. Select and copy these details instead:/);
    expect(fallback).toHaveTextContent(`Import attempt: ${id}`);
    expect(fallback).toHaveTextContent('Original operator: original-operator');
    expect(fallback).toHaveTextContent('Exact invoice: missing-invoice');
    expect(fallback).toHaveTextContent('Original documents: source-1, source-2');
    expect(fallback).toHaveTextContent(`attempt=${id}&actor=original-operator&sources=source-1%2Csource-2`);
    expect(api.post).not.toHaveBeenCalled();
  });

  it('retains an interrupted import handoff link before an invoice exists', async () => {
    mockPurchaseAccess.read = false;
    const id = 'ec73be65-0152-4bb1-8be6-399d78901a57';
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: jest.fn().mockRejectedValue(new Error('Clipboard blocked')) } });
    render(<PurchaseInvoiceWorkbench recoveryAttemptId={id} recoveryActorId="original-operator" recoverySourceIds={['source-1', 'source-2']} />);
    fireEvent.click(screen.getByRole('button', { name: 'Copy recovery handoff' }));
    const fallback = await screen.findByText(/Could not copy. Select and copy these details instead:/);
    expect(fallback).toHaveTextContent(`/dashboard/inventory?area=purchases&view=intake&attempt=${id}&actor=original-operator&sources=source-1%2Csource-2`);
    expect(fallback).toHaveTextContent('A colleague with purchase read, create and review access can open this link to recover the import.');
    expect(fallback).not.toHaveTextContent('Exact invoice:');
    expect(api.post).not.toHaveBeenCalled();
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
  });

  it('recovers a legacy session without an attempt ID and persists rejection across reloads', async () => {
    (global.fetch as jest.Mock).mockRejectedValue(new Error('Lost response'));
    const first = render(<PurchaseInvoiceWorkbench />);
    fireEvent.change(screen.getByLabelText('Upload invoice PDF or image'), { target: { files: [new File(['synthetic'], 'legacy.jpg', { type: 'image/jpeg' })] } });
    importAutomatically();
    await screen.findByText(/Stock status unknown. Check the saved purchase/);
    first.unmount();
    const key = 'purchase-intake:branch-1:user-1:new';
    const old = JSON.parse(sessionStorage.getItem(key)!);
    delete old.importAttemptId;
    sessionStorage.setItem(key, JSON.stringify(old));
    const second = render(<PurchaseInvoiceWorkbench />);
    api.post.mockImplementation(async (url, body: any) => {
      expect(url).toBe('/pharmacy/purchase-invoices/ocr/recover-unlinked');
      expect(body.legacy).toBe(true);
      expect(JSON.parse(sessionStorage.getItem(key)!).unlinkedRecoveryId).toBe(body.recoveryId);
      return { attemptId: body.recoveryId, outcome: 'RETRY_REJECTED', stockOutcome: 'UNVERIFIED', invoiceId: null } as any;
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Recover legacy or missing invoice' }));
    await giveRecoveryReason('Legacy response lost');
    expect(await screen.findByRole('region', { name: 'Rejected uncertain import' })).toHaveTextContent('does not mean no stock was posted');
    second.unmount();
    render(<PurchaseInvoiceWorkbench />);
    expect(await screen.findByRole('region', { name: 'Rejected uncertain import' })).toBeVisible();
    expect(screen.getByRole('link', { name: /Reconcile physical inventory/ })).toHaveAttribute('href', '/dashboard/inventory?area=stock&view=COUNT');
    expect(screen.queryByRole('button', { name: 'Recover legacy or missing invoice' })).not.toBeInTheDocument();
    expect(api.createPharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
  });

  it.each(['wrong-id', 'missing-stock-qualification', 'failed'])('keeps an orphan import locked after %s recovery', async mode => {
    (global.fetch as jest.Mock).mockRejectedValue(new Error('Lost response'));
    render(<PurchaseInvoiceWorkbench />);
    fireEvent.change(screen.getByLabelText('Upload invoice PDF or image'), { target: { files: [new File(['synthetic'], 'orphan.jpg', { type: 'image/jpeg' })] } });
    importAutomatically();
    await screen.findByText(/Stock status unknown. Check the saved purchase/);
    api.post.mockImplementation(async (_url, body: any) => {
      if (mode === 'failed') throw new Error('Unavailable');
      return { attemptId: mode === 'wrong-id' ? 'foreign' : body.recoveryId, outcome: 'RETRY_REJECTED',
        stockOutcome: mode === 'missing-stock-qualification' ? undefined : 'UNVERIFIED' } as any;
    });
    fireEvent.click(screen.getByRole('button', { name: 'Recover legacy or missing invoice' }));
    await giveRecoveryReason('Linked invoice missing');
    await waitFor(() => expect(api.post).toHaveBeenCalled());
    expect(screen.queryByRole('region', { name: 'Rejected uncertain import' })).not.toBeInTheDocument();
    expect(screen.getByText(/Stock status unknown. Check the saved purchase/)).toBeVisible();
    expect(api.createPharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
  });

  it('resumes the exact recovered legacy invoice without creating another receipt', async () => {
    (global.fetch as jest.Mock).mockRejectedValue(new Error('Lost response'));
    render(<PurchaseInvoiceWorkbench />);
    fireEvent.change(screen.getByLabelText('Upload invoice PDF or image'), { target: { files: [new File(['synthetic'], 'legacy.jpg', { type: 'image/jpeg' })] } });
    importAutomatically();
    await screen.findByText(/Stock status unknown. Check the saved purchase/);
    api.post.mockImplementation(async (_url, body: any) => ({ attemptId: body.recoveryId, outcome: 'DRAFT_SAVED', invoiceId: draftInvoice.id }) as any);
    fireEvent.click(screen.getByRole('button', { name: 'Recover legacy or missing invoice' }));
    await giveRecoveryReason('Recover exact original');
    await waitFor(() => expect(api.getPharmacyPurchaseInvoiceById).toHaveBeenCalledWith(draftInvoice.id));
    await waitFor(() => expect(screen.queryByText(/Stock status unknown. Check the saved purchase/)).not.toBeInTheDocument());
    expect(api.createPharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
  });

  it('resolves an OCR failure without an invoice ID and unlocks retained-original manual recovery', async () => {
    const document = { id: 'failed-ocr-document', fileName: 'unreadable.jpg', mimeType: 'image/jpeg', sizeBytes: 3000 };
    (global.fetch as jest.Mock).mockResolvedValue({ ok: false, status: 503, json: async () => ({ message: 'Extraction unavailable', sourceDocument: document }) });
    api.post.mockImplementation(async (url: any) => ({ attemptId: String(url).split('/').at(-2), outcome: 'NO_STOCK_WRITTEN', invoiceId: null }) as any);
    render(<PurchaseInvoiceWorkbench />);
    fireEvent.change(screen.getByLabelText('Upload invoice PDF or image'), { target: { files: [new File(['synthetic'], 'unreadable.jpg', { type: 'image/jpeg' })] } });
    importAutomatically();
    fireEvent.click(await screen.findByRole('button', { name: 'Resolve interrupted import' }));
    await waitFor(() => expect(screen.queryByText(/Stock status unknown. Check the saved purchase/)).not.toBeInTheDocument());
    expect(screen.getByRole('link', { name: /Download original: unreadable.jpg/ })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Enter complete invoice manually' })).toBeEnabled();
    expect(api.createPharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
  });

  it.each(['failed', 'wrong-attempt', 'unknown', 'malformed-no-stock'])('keeps interrupted import locked after %s resolution', async mode => {
    (global.fetch as jest.Mock).mockRejectedValue(new Error('Lost response'));
    render(<PurchaseInvoiceWorkbench />);
    fireEvent.change(screen.getByLabelText('Upload invoice PDF or image'), { target: { files: [new File(['synthetic'], 'invoice.jpg', { type: 'image/jpeg' })] } });
    importAutomatically();
    const button = await screen.findByRole('button', { name: 'Resolve interrupted import' });
    api.post.mockImplementation(async (url: any) => {
      if (mode === 'failed') throw new Error('Still offline');
      return { attemptId: mode === 'wrong-attempt' ? 'foreign' : String(url).split('/').at(-2), outcome: mode === 'unknown' ? 'UNKNOWN' : 'NO_STOCK_WRITTEN' } as any;
    });
    fireEvent.click(button);
    await waitFor(() => expect(button).toBeEnabled());
    expect(screen.getByText(/Stock status unknown. Check the saved purchase/)).toBeVisible();
    expect(api.createPharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
  });

  it('persists the dispatched attempt across reload and recovers the exact committed invoice', async () => {
    (global.fetch as jest.Mock).mockRejectedValue(new Error('Lost response'));
    const first = render(<PurchaseInvoiceWorkbench />);
    fireEvent.change(screen.getByLabelText('Upload invoice PDF or image'), { target: { files: [new File(['synthetic'], 'invoice.jpg', { type: 'image/jpeg' })] } });
    importAutomatically();
    await screen.findByRole('button', { name: 'Resolve interrupted import' });
    const form = (global.fetch as jest.Mock).mock.calls[0][1].body as FormData;
    const id = form.get('attemptId');
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    first.unmount();
    api.post.mockResolvedValue({ attemptId: id, outcome: 'STOCK_COMMITTED', invoiceId: 'pinv-1' } as any);
    api.getPharmacyPurchaseInvoiceById.mockResolvedValue({ ...draftInvoice, status: 'STOCK_COMMITTED', stockCommittedAt: '2026-10-24T00:00:00Z' } as any);
    render(<PurchaseInvoiceWorkbench />);
    fireEvent.click(await screen.findByRole('button', { name: 'Resolve interrupted import' }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith(`/pharmacy/purchase-invoices/ocr/import-attempts/${id}/resolve`, {}));
    await waitFor(() => expect(screen.queryByText(/Stock status unknown. Check the saved purchase/)).not.toBeInTheDocument());
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it('replaces an incomplete OCR reading with blank manual fields while retaining its original', async () => {
    (global.fetch as jest.Mock).mockResolvedValue({ ok: true, json: async () => ({ draft: { ...draftInvoice, ocrFlags: ['document_completeness_unconfirmed'] }, sourceDocument: { id: 'doc-1', fileName: 'incomplete.pdf', mimeType: 'application/pdf', sizeBytes: 100 } }) });
    render(<PurchaseInvoiceWorkbench />);
    fireEvent.change(screen.getByLabelText('Upload invoice PDF or image'), { target: { files: [new File(['synthetic'], 'incomplete.pdf', { type: 'application/pdf' })] } });
    fireEvent.click(screen.getByRole('button', { name: 'Scan bill' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Enter complete invoice manually' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Discard the OCR reading?' });
    expect(screen.getByLabelText('Invoice No.')).not.toHaveValue('');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Enter manually' }));
    await waitFor(() => expect(screen.getByLabelText('Invoice No.')).toHaveValue(''));
    expect(screen.getByRole('link', { name: /Download original: incomplete.pdf/ })).toBeVisible();
    expect(api.createPharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
  });

  it('renders and saves all 20 OCR batch rows, including repeated products and a correction on the last row', async () => {
    const items = Array.from({ length: 20 }, (_, index) => ({
      ...draftInvoice.items[0], id: `line-${index + 1}`, lineNumber: index + 1, serialNumber: index + 1,
      productName: `Sample Cream ${index % 16 + 1}`, batchNumber: `BATCH-${index + 1}`,
      cgstPercent: 6, sgstPercent: 6,
    }));
    const invoice = { ...draftInvoice, invoiceDate: '2026-05-01', goodsReceivedDate: '2026-05-02',
      grossAmount: 2000, taxableAmount: 2000, totalCgst: 120, totalSgst: 120, totalGst: 240, netPayable: 2240, items };
    (global.fetch as jest.Mock).mockResolvedValue({ ok: true, json: async () => ({ draft: invoice }) });
    api.createPharmacyPurchaseInvoiceDraft.mockResolvedValue(invoice);
    const { container } = render(<PurchaseInvoiceWorkbench />);
    const extractButton = screen.getByRole('button', { name: 'Scan bill' });
    fireEvent.change(screen.getByLabelText('Upload invoice PDF or image'), {
      target: { files: [new File(['synthetic'], 'twenty-items.pdf', { type: 'application/pdf' })] },
    });
    await act(async () => { fireEvent.click(extractButton); });
    const rows = container.querySelectorAll<HTMLDetailsElement>('details[id$="-review"]');
    expect(rows).toHaveLength(20);
    rows.forEach(row => expect(row.closest('section')).not.toBeVisible());
    // Select the batch inputs directly; scanning every label is slow in JSDOM.
    const batchInputs = container.querySelectorAll<HTMLInputElement>('input[id$="-batch"]');
    expect(batchInputs).toHaveLength(20);
    expect(batchInputs[0]).toHaveAccessibleName('Batch');
    expect(batchInputs[0]).toHaveValue('BATCH-1');
    expect(batchInputs[19]).toHaveAccessibleName('Batch');
    expect(batchInputs[19]).toHaveValue('BATCH-20');
    fireEvent.click(screen.getByText('Show all 20 products'));
    expect(batchInputs[19]).toBeInTheDocument();
    fireEvent.change(batchInputs[19], { target: { value: 'CORRECTED-20' } });
    // A role query over twenty review rows costs seconds in JSDOM; find the button by its label.
    const saveDraft = screen.getByText('Save draft').closest('button')!;
    expect(saveDraft).toHaveAccessibleName('Save draft');
    fireEvent.click(saveDraft);
    await waitFor(() => expect(api.createPharmacyPurchaseInvoiceDraft).toHaveBeenCalled());
    const saved = api.createPharmacyPurchaseInvoiceDraft.mock.calls[0][0] as { items: typeof items; netPayable: number };
    expect(saved.items).toHaveLength(20);
    expect(saved.items.map(row => row.productName)).toEqual(items.map(row => row.productName));
    expect(saved.items[0].batchNumber).toBe('BATCH-1');
    expect(saved.items[19].batchNumber).toBe('CORRECTED-20');
    expect(saved.netPayable).toBe(2240);
  });

  it('lets staff attach a previously unlinked upload while correcting a saved draft', async () => {
    const document = { id: 'old-upload', fileName: 'earlier.jpg', mimeType: 'image/jpeg', sizeBytes: 3000 };
    api.getUnlinkedPurchaseDocuments.mockResolvedValue([document]);
    api.getPharmacyPurchaseInvoices.mockResolvedValue({ data: [draftInvoice] });
    api.updatePharmacyPurchaseInvoiceDraft.mockResolvedValue({ ...draftInvoice, documents: [document] });
    renderSavedInvoice(draftInvoice);
    await editSelectedInvoice();
    fireEvent.click(screen.getByText(/Saved uploads \(/));
    fireEvent.click(await screen.findByRole('button', { name: 'Use for this draft' }));
    saveCurrentInvoice();
    await waitFor(() => expect(api.updatePharmacyPurchaseInvoiceDraft).toHaveBeenCalledWith('pinv-1', expect.objectContaining({ sourceDocumentId: 'old-upload' })));
  });

  it('starts a new invoice without keeping the previous selection or committing stock', async () => {
    api.getPharmacyPurchaseInvoices.mockResolvedValue({ data: [draftInvoice] });
    renderSavedInvoice(draftInvoice);
    await screen.findByRole('heading', { name: 'Finish invoice review' });
    fireEvent.click(screen.getByRole('button', { name: 'Back to Invoice OCR' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'New invoice' })); });
    expect(screen.queryByRole('heading', { name: 'Finish invoice review' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Scan bill' })).toBeDisabled();
    expect(screen.getByLabelText('Invoice No.')).toHaveValue('');
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
  });

  it('shows a replacement extraction as a new unsaved draft instead of hiding it behind the old selection', async () => {
    api.getPharmacyPurchaseInvoices.mockResolvedValue({ data: [draftInvoice] });
    (global.fetch as jest.Mock).mockResolvedValue({ ok: true, json: async () => ({ draft: { ...draftInvoice, invoiceNumber: 'REPLACEMENT-002' } }) });
    renderSavedInvoice(draftInvoice);
    await editSelectedInvoice();
    fireEvent.click(screen.getByText('Replace invoice file'));
    fireEvent.change(screen.getByLabelText('Upload invoice PDF or image'), { target: { files: [new File(['synthetic'], 'replacement.pdf', { type: 'application/pdf' })] } });
    fireEvent.click(screen.getByRole('button', { name: 'Scan bill' }));
    expect(await screen.findByDisplayValue('REPLACEMENT-002')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Finish invoice review' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save draft' })).toBeEnabled();
    expect(api.updatePharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
  });

  it('blocks invalid purchase drafts before calling the API', async () => {
    render(<PurchaseInvoiceWorkbench />);

    saveCurrentInvoice();

    expect(await screen.findByText('Fix Required')).toBeInTheDocument();
    expect(screen.getByText('Distributor name is required')).toBeInTheDocument();
    expect(api.createPharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
  });

  it('provides a correction-to-commit path for an approval bill blocked by OCR and low confidence', async () => {
    const flags = ['Bill type is uncertain: invoice states APPROVAL BILLS but does not explicitly identify CASH or CREDIT.', 'independent_read_disagrees_distributorGstin'];
    const flagged = { ...draftInvoice, status: 'OCR_REVIEW_REQUIRED', unresolvedOcrFlags: 4,
      ocrFlags: flags, reconciliationIssues: [
        ...flags.map(flag => `OCR: ${flag}`), ...flags.map(flag => `AUTO: OCR: ${flag}`),
        'AUTO: Line 1: manufacturer is required before review', 'AUTO: Line 1: missing_manufacturer',
        'AUTO: Line 1: packUnitType is required before review',
        'AUTO: Line 1: OCR confidence must be at least 98% for automatic stock intake; review this line manually.',
      ], items: [{ ...draftInvoice.items[0], manufacturer: '', packUnitType: '', ocrConfidence: 0.95,
        ocrFlags: ['missing_manufacturer', 'missing_packUnitType'] }] };
    const clean = { ...draftInvoice, items: [{ ...draftInvoice.items[0], manufacturer: '', packUnitType: 'Strip', ocrConfidence: 0.95, ocrFlags: [] }] };
    let persisted: any = flagged;
    api.getPharmacyPurchaseInvoices.mockImplementation(async () => ({ data: [persisted] }));
    api.updatePharmacyPurchaseInvoiceDraft.mockImplementation(async () => { persisted = clean; return persisted; });
    api.processPharmacyPurchaseInvoice.mockImplementation(async () => {
      persisted = { ...clean, status: 'RECONCILIATION_FAILED', reconciliationIssues: ['AUTO: Line 1: OCR confidence must be at least 98% for automatic stock intake; review this line manually.'] };
      return { invoice: persisted, automation: { status: 'SAVED_FOR_REVIEW', issues: persisted.reconciliationIssues } };
    });
    api.reviewPharmacyPurchaseInvoice.mockImplementation(async () => { persisted = { ...clean, status: 'REVIEWED' }; return persisted; });
    api.commitPharmacyPurchaseInvoiceStock.mockImplementation(async () => { persisted = { ...clean, status: 'STOCK_COMMITTED', stockCommittedAt: '2026-10-19T00:00:00Z' }; return persisted; });
    api.getPharmacyPurchaseInvoiceById.mockImplementation(async () => persisted);
    renderSavedInvoice(flagged);
    expect(await screen.findByRole('heading', { name: 'Finish invoice review' })).toBeInTheDocument();
    expectPostingBlocked();
    expect(screen.queryByRole('button', { name: 'Add stock' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Manufacturer (optional)')).toHaveValue('');
    fireEvent.change(screen.getByLabelText('Stock unit'), { target: { value: 'Strip' } });
    expect(screen.queryByRole('button', { name: 'Confirm line 1 manufacturer checked' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save draft' })).toBeVisible();
    expect(screen.queryByText('More actions')).not.toBeInTheDocument();
    fireEvent.click(await reviewConfirmation());
    await waitFor(() => expect(api.commitPharmacyPurchaseInvoiceStock).toHaveBeenCalledWith('pinv-1'));
    expect(api.reviewPharmacyPurchaseInvoice.mock.invocationCallOrder[0]).toBeLessThan(api.commitPharmacyPurchaseInvoiceStock.mock.invocationCallOrder[0]);
    expect(await screen.findByRole('status', { name: 'Stock status' })).toHaveTextContent('Stock added');
    expect(api.processPharmacyPurchaseInvoice).not.toHaveBeenCalled();
    expect(api.updatePharmacyPurchaseInvoiceDraft).toHaveBeenCalledWith('pinv-1', expect.objectContaining({ ocrFlags: [], items: [expect.objectContaining({ packUnitType: 'Strip', ocrFlags: [] })] }));
  });

  it('imports and adds stock in one request, displaying the persisted result without an extra save or confirmation', async () => {
    (global.fetch as jest.Mock).mockResolvedValue({ ok: true, json: async () => ({
      draft: { ...draftInvoice, invoiceDate: '2026-05-01' },
      invoice: { ...draftInvoice, status: 'STOCK_COMMITTED', stockCommittedAt: '2026-10-19T00:00:00Z' },
      automation: { status: 'STOCK_COMMITTED', stockCommittedAt: '2026-10-19T00:00:00Z', issues: [] },
    }) });
    api.getPharmacyPurchaseInvoiceById.mockResolvedValue({ ...draftInvoice, status: 'STOCK_COMMITTED', stockCommittedAt: '2026-10-19T00:00:00Z' });
    render(<PurchaseInvoiceWorkbench />);
    const file = new File(['synthetic'], 'invoice.jpg', { type: 'image/jpeg' });
    fireEvent.change(screen.getByLabelText('Upload invoice PDF or image'), { target: { files: [file] } });
    fireEvent.change(screen.getByLabelText('Received on'), { target: { value: '2026-05-02' } });
    importAutomatically();
    expect(await screen.findByText(/APX-001 saved and stock added automatically/)).toBeInTheDocument();
    const [url, options] = (global.fetch as jest.Mock).mock.calls[0];
    expect(url).toBe('/api/pharmacy/purchase-invoices/ocr/import');
    expect(options.body.get('file')).toBe(file);
    expect(options.body.get('goodsReceivedDate')).toBe('2026-05-02');
    expect(api.createPharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
    expect(window.confirm).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Save draft' })).not.toBeInTheDocument();
  });

  it('retains a saved exception and updates that same invoice after correction', async () => {
    (global.fetch as jest.Mock).mockResolvedValue({ ok: true, json: async () => ({
      draft: draftInvoice,
      invoice: { ...draftInvoice, status: 'OCR_REVIEW_REQUIRED', ocrFlags: ['check_supplier'] },
      automation: { status: 'SAVED_FOR_REVIEW', issues: ['Check supplier details.'] },
    }) });
    api.updatePharmacyPurchaseInvoiceDraft.mockResolvedValue(draftInvoice);
    render(<PurchaseInvoiceWorkbench />);
    fireEvent.change(screen.getByLabelText('Upload invoice PDF or image'), {
      target: { files: [new File(['synthetic'], 'invoice.jpg', { type: 'image/jpeg' })] },
    });
    importAutomatically();
    expect(await screen.findByText(/saved for correction/)).toBeInTheDocument();
    expect(screen.getByText('Check supplier details.')).toBeInTheDocument();
    expect(screen.getByText('Product matching and details')).toBeInTheDocument();
    saveCurrentInvoice();
    await waitFor(() => expect(api.updatePharmacyPurchaseInvoiceDraft).toHaveBeenCalledWith('pinv-1', expect.any(Object)));
    expect(api.createPharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
  });

  it('keeps the active import isolated from a newly supplied draft while its response is pending', async () => {
    let finish!: (value: unknown) => void;
    (global.fetch as jest.Mock).mockImplementation(()=>new Promise(resolve=>{finish=resolve;}));
    const onImported = jest.fn();
    const view = render(<PurchaseInvoiceWorkbench onImported={onImported} />);
    fireEvent.change(screen.getByLabelText('Upload invoice PDF or image'),{target:{files:[new File(['synthetic'],'invoice.jpg',{type:'image/jpeg'})]}});
    importAutomatically();
    view.rerender(<PurchaseInvoiceWorkbench onImported={onImported} importedDraft={{draft:{...draftInvoice,invoiceNumber:'UNRELATED'}} as any} />);
    expect(screen.queryByDisplayValue('UNRELATED')).not.toBeInTheDocument();
    await act(async()=>finish({ok:true,json:async()=>({draft:draftInvoice,invoice:null,automation:{status:'NOT_SAVED',issues:['Needs correction']}})}));
    expect(await screen.findByDisplayValue('APX-001')).toBeInTheDocument();
    expect(onImported).not.toHaveBeenCalled();
    expect(screen.queryByText(/Stock status unknown/)).not.toBeInTheDocument();
  });

  it.each(['lost', 'failed', 'malformed'])('locks writes and offers handoff after a %s automatic import response', async outcome => {
    if (outcome === 'lost') (global.fetch as jest.Mock).mockRejectedValue(new Error('Connection lost'));
    else if (outcome === 'failed') (global.fetch as jest.Mock).mockResolvedValue({ok:false,status:500,json:async()=>({message:'Server response interrupted'})});
    else (global.fetch as jest.Mock).mockResolvedValue({ok:true,json:async()=>{throw new Error('Invalid response');}});
    render(<PurchaseInvoiceWorkbench />);
    fireEvent.change(screen.getByLabelText('Upload invoice PDF or image'),{target:{files:[new File(['synthetic'],'invoice.jpg',{type:'image/jpeg'})]}});
    importAutomatically();
    expect(await screen.findByText(/Stock status unknown. Check the saved purchase/)).toBeVisible();
    expect(await screen.findByText(/The automatic import outcome could not be confirmed/)).toBeVisible();
    expect(screen.getByRole('button',{name:'Copy handoff details'})).toBeVisible();
    const retry = screen.queryByRole('button',{name:'Import & Add Stock'});
    if (retry) { expect(retry).toBeDisabled(); fireEvent.click(retry); }
    screen.queryAllByRole('button',{name:'New invoice'}).forEach(button=>expect(button).toBeDisabled());
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(api.createPharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
  });

  it('offers handoff when automatic intake cannot read an existing saved invoice', async () => {
    mockPurchaseAccess = {...mockPurchaseAccess,read:false};
    (global.fetch as jest.Mock).mockResolvedValue({ok:true,json:async()=>({draft:draftInvoice,invoice:null,automation:{status:'NOT_SAVED',issues:['Read permission required to inspect the existing invoice.']}})});
    render(<PurchaseInvoiceWorkbench />);
    fireEvent.change(screen.getByLabelText('Upload invoice PDF or image'),{target:{files:[new File(['synthetic'],'invoice.jpg',{type:'image/jpeg'})]}});
    importAutomatically();
    expect(await screen.findByText(/Invoice was not saved/)).toBeVisible();
    expect(screen.getByRole('button',{name:'Copy handoff details'})).toBeVisible();
    expect(api.getPharmacyPurchaseInvoiceById).not.toHaveBeenCalled();
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
  });

  const respondWithAttempt = (body: (attemptId: string) => object) => (global.fetch as jest.Mock).mockImplementation(async (_url, options) => {
    const attemptId = options.body.get('attemptId');
    return { ok: true, json: async () => body(attemptId) };
  });

  it('offers the duplicate comparison when the server records the import against an existing invoice', async () => {
    const existing = { ...draftInvoice, id: 'existing-1', status: 'REVIEWED' };
    respondWithAttempt(attemptId => ({ draft: draftInvoice, invoice: existing, sourceDocument: { id: 'new-original', fileName: 'invoice.jpg', mimeType: 'image/jpeg', sizeBytes: 9 },
      automation: { status: 'DUPLICATE', issues: ['This invoice is already saved. Compare it before applying corrections. The new original remains unlinked.'] },
      importAttempt: { attemptId, outcome: 'DRAFT_SAVED', invoiceId: existing.id, message: null } }));
    api.getPharmacyPurchaseInvoiceById.mockResolvedValue(existing);
    render(<PurchaseInvoiceWorkbench />);
    fireEvent.change(screen.getByLabelText('Upload invoice PDF or image'), { target: { files: [new File(['synthetic'], 'invoice.jpg', { type: 'image/jpeg' })] } });
    importAutomatically();
    const message = await screen.findByText(/This invoice is already saved. Compare it before applying corrections/);
    expect(within(screen.getByRole('region', { name: 'Finish this purchase' })).getByText(message.textContent!)).toBeVisible();
    expect(screen.queryByText(/Stock status unknown/)).not.toBeInTheDocument();
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
  });

  it('shows why the server did not save an automatic import', async () => {
    const issue = 'Distributor GSTIN is unreadable.';
    respondWithAttempt(attemptId => ({ draft: { ...draftInvoice, distributorGstin: '' }, invoice: null,
      automation: { status: 'NOT_SAVED', issues: [issue] },
      importAttempt: { attemptId, outcome: 'NO_STOCK_WRITTEN', invoiceId: null, message: issue } }));
    render(<PurchaseInvoiceWorkbench />);
    fireEvent.change(screen.getByLabelText('Upload invoice PDF or image'), { target: { files: [new File(['synthetic'], 'invoice.jpg', { type: 'image/jpeg' })] } });
    importAutomatically();
    expect(await screen.findByText(`Invoice was not saved. ${issue}`)).toBeVisible();
    expect(screen.getByLabelText('Distributor')).toHaveValue('Apex Distributors');
    expect(screen.getByRole('button', { name: 'Save draft' })).toBeEnabled();
  });

  it('keeps the durable outcome authoritative when it disagrees with the live result', async () => {
    respondWithAttempt(attemptId => ({ draft: draftInvoice, invoice: null, automation: { status: 'NOT_SAVED', issues: ['Needs correction'] },
      importAttempt: { attemptId: '00000000-0000-4000-8000-000000000000', outcome: 'NO_STOCK_WRITTEN', invoiceId: null } }));
    render(<PurchaseInvoiceWorkbench />);
    fireEvent.change(screen.getByLabelText('Upload invoice PDF or image'), { target: { files: [new File(['synthetic'], 'invoice.jpg', { type: 'image/jpeg' })] } });
    importAutomatically();
    expect(await screen.findByText(/Stock status unknown. Check the saved purchase/)).toBeVisible();
    expect(screen.queryByText(/Invoice was not saved/)).not.toBeInTheDocument();
  });

  it('keeps unsaved OCR fields editable and clearly reports failure to save', async () => {
    (global.fetch as jest.Mock).mockResolvedValue({ ok: true, json: async () => ({
      draft: { ...draftInvoice, distributorGstin: '' }, invoice: null,
      automation: { status: 'NOT_SAVED', issues: ['Distributor GSTIN is unreadable.'] },
    }) });
    render(<PurchaseInvoiceWorkbench />);
    fireEvent.change(screen.getByLabelText('Upload invoice PDF or image'), {
      target: { files: [new File(['synthetic'], 'invoice.jpg', { type: 'image/jpeg' })] },
    });
    importAutomatically();
    expect(await screen.findByText(/Invoice was not saved/)).toBeInTheDocument();
    expect(screen.getByLabelText('Distributor')).toHaveValue('Apex Distributors');
    expect(screen.getByRole('button', { name: 'Save draft' })).toBeEnabled();
    expect(screen.queryByText(/saved and stock added/)).not.toBeInTheDocument();
  });

  it('saves corrections and then processes in one action without erasing reported totals', async () => {
    const flagged = { ...draftInvoice, netPayable: 120, status: 'RECONCILIATION_FAILED',
      reconciliationIssues: ['Printed total does not reconcile'], items: [{ ...draftInvoice.items[0], cgstPercent: 6, sgstPercent: 6, ocrConfidence: 0.979 }] };
    api.getPharmacyPurchaseInvoices.mockResolvedValue({ data: [flagged] });
    api.updatePharmacyPurchaseInvoiceDraft.mockResolvedValue(flagged);
    api.processPharmacyPurchaseInvoice.mockResolvedValue({ invoice: flagged,
      automation: { status: 'SAVED_FOR_REVIEW', issues: ['Printed total does not reconcile'] } });
    renderSavedInvoice(flagged);
    await editSelectedInvoice();
    expect(screen.getAllByRole('button', { name: 'Save & Process' })).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Save draft' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Save draft' })).toBeVisible();
    fireEvent.change(screen.getByLabelText('Manufacturer (optional)'), { target: { value: 'Corrected manufacturer' } });
    processCurrentInvoice();
    await waitFor(() => expect(api.processPharmacyPurchaseInvoice).toHaveBeenCalledWith('pinv-1'));
    expect(api.updatePharmacyPurchaseInvoiceDraft).toHaveBeenCalledWith('pinv-1', expect.objectContaining({
      netPayable: 120, items: [expect.objectContaining({ ocrConfidence: 0.979 })],
    }));
    expectPostingBlocked();
  });

  it('keeps a single save-only action for staff without automatic stock permissions', async () => {
    mockPurchaseAccess = { read: true, create: true, review: false, commit: false, automate: false };
    api.getPharmacyPurchaseInvoices.mockResolvedValue({ data: [draftInvoice] });
    api.updatePharmacyPurchaseInvoiceDraft.mockResolvedValue(draftInvoice);
    renderSavedInvoice(draftInvoice);
    await editSelectedInvoice();
    expect(screen.getAllByRole('button', { name: 'Save draft' })).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Save & Process' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(api.updatePharmacyPurchaseInvoiceDraft).toHaveBeenCalledTimes(1));
    expect(api.processPharmacyPurchaseInvoice).not.toHaveBeenCalled();
  });

  it('saves once before processing even when the button is clicked rapidly', async () => {
    let finishSave!: (invoice: typeof draftInvoice) => void;
    api.getPharmacyPurchaseInvoices.mockResolvedValue({ data: [draftInvoice] });
    api.updatePharmacyPurchaseInvoiceDraft.mockReturnValue(new Promise(resolve => { finishSave = resolve; }));
    api.processPharmacyPurchaseInvoice.mockResolvedValue({ invoice: { ...draftInvoice, status: 'STOCK_COMMITTED', stockCommittedAt: '2026-10-19T00:00:00Z' },
      automation: { status: 'STOCK_COMMITTED', stockCommittedAt: '2026-10-19T00:00:00Z', issues: [] } });
    api.getPharmacyPurchaseInvoiceById.mockResolvedValue({ ...draftInvoice, status: 'STOCK_COMMITTED', stockCommittedAt: '2026-10-19T00:00:00Z' });
    renderSavedInvoice(draftInvoice);
    await editSelectedInvoice();
    fireEvent.click(screen.queryByText('More options') || screen.getByText('Automatic processing'));
    const save = screen.getByRole('button', { name: 'Save & Process' });
    fireEvent.click(save);
    fireEvent.click(save);
    await waitFor(() => expect(api.updatePharmacyPurchaseInvoiceDraft).toHaveBeenCalledTimes(1));
    expect(api.processPharmacyPurchaseInvoice).not.toHaveBeenCalled();
    expect(save).toBeDisabled();
    expect(save).toHaveTextContent('Saving…');
    await act(async () => finishSave(draftInvoice));
    await screen.findByText(/stock added automatically/);
    expect(api.processPharmacyPurchaseInvoice).toHaveBeenCalledTimes(1);
    expect(api.updatePharmacyPurchaseInvoiceDraft.mock.invocationCallOrder[0]).toBeLessThan(api.processPharmacyPurchaseInvoice.mock.invocationCallOrder[0]);
  });

  it('returns to Save & Process when fields change after an automatic review exception', async () => {
    api.getPharmacyPurchaseInvoices.mockResolvedValue({ data: [draftInvoice] });
    api.updatePharmacyPurchaseInvoiceDraft.mockResolvedValue(draftInvoice);
    renderSavedInvoice(draftInvoice);
    await editSelectedInvoice();
    processCurrentInvoice();
    expect(await reviewConfirmation()).toBeEnabled();
    await reviewConfirmation();
    expect(screen.getByRole('button', { name: 'Confirm reviewed values & add stock' })).toBeEnabled();
    fireEvent.change(screen.getByLabelText('Batch'), { target: { value: 'NEW-BATCH' } });
    expect(await reviewConfirmation()).toBeEnabled();
    expect(screen.queryByRole('checkbox', { name: /I verified the invoice against the original/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save & Process' })).toBeEnabled();
  });

  it('saves current corrections before manually marking a draft reviewed', async () => {
    mockPurchaseAccess = { read: true, create: true, review: true, commit: false, automate: false };
    api.getPharmacyPurchaseInvoices.mockResolvedValue({ data:[draftInvoice] });
    api.updatePharmacyPurchaseInvoiceDraft.mockResolvedValue(draftInvoice);
    api.reviewPharmacyPurchaseInvoice.mockResolvedValue({...draftInvoice,status:'REVIEWED'});
    renderSavedInvoice(draftInvoice);
    await editSelectedInvoice();
    fireEvent.change(screen.getByLabelText('Batch'),{target:{value:'CORRECTED-BATCH'}});
    fireEvent.click(await reviewOnlyConfirmation());
    await waitFor(()=>expect(api.reviewPharmacyPurchaseInvoice).toHaveBeenCalled());
    expect(api.updatePharmacyPurchaseInvoiceDraft).toHaveBeenCalledWith('pinv-1',expect.objectContaining({items:[expect.objectContaining({batchNumber:'CORRECTED-BATCH'})]}));
    expect(api.updatePharmacyPurchaseInvoiceDraft.mock.invocationCallOrder[0]).toBeLessThan(api.reviewPharmacyPurchaseInvoice.mock.invocationCallOrder[0]);
  });

  it('keeps printed totals when a rate and a reported total are corrected together', async () => {
    const flagged = { ...draftInvoice, items: [{ ...draftInvoice.items[0], cgstPercent: 6, sgstPercent: 6 }] };
    api.getPharmacyPurchaseInvoices.mockResolvedValue({ data: [flagged] });
    api.updatePharmacyPurchaseInvoiceDraft.mockResolvedValue(flagged);
    renderSavedInvoice(flagged);
    await editSelectedInvoice();
    fireEvent.change(screen.getByLabelText('Rate'), { target: { value: '90' } });
    fireEvent.change(screen.getByLabelText('Reported Net payable'), { target: { value: '115' } });
    saveCurrentInvoice();
    await waitFor(() => expect(api.updatePharmacyPurchaseInvoiceDraft).toHaveBeenCalled());
    expect(api.updatePharmacyPurchaseInvoiceDraft).toHaveBeenCalledWith('pinv-1', expect.objectContaining({
      netPayable: 115, taxableAmount: 100,
      items: [expect.objectContaining({ purchaseRate: 90, taxableAmount: 100, lineTotal: 112 })],
    }));
  });

  it('processes the selected saved invoice and does not show committed stock as editable', async () => {
    api.getPharmacyPurchaseInvoices.mockResolvedValue({ data: [draftInvoice] });
    api.processPharmacyPurchaseInvoice.mockResolvedValue({
      invoice: { ...draftInvoice, status: 'STOCK_COMMITTED', stockCommittedAt: '2026-10-19T00:00:00Z' },
      automation: { status: 'STOCK_COMMITTED', stockCommittedAt: '2026-10-19T00:00:00Z', issues: [] },
    });
    api.getPharmacyPurchaseInvoiceById.mockResolvedValue({ ...draftInvoice, status: 'STOCK_COMMITTED', stockCommittedAt: '2026-10-19T00:00:00Z' });
    renderSavedInvoice(draftInvoice);
    await editSelectedInvoice();
    processCurrentInvoice();
    expect(await screen.findByText(/stock added automatically/)).toBeInTheDocument();
    expect(api.processPharmacyPurchaseInvoice).toHaveBeenCalledWith('pinv-1');
    expect(api.updatePharmacyPurchaseInvoiceDraft).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Save & Process' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Batch')).toBeDisabled();
  });

  it('lets staff correct a reported total before saving and processing, and rejects clearing it', async () => {
    const flagged = { ...draftInvoice, netPayable: 120, status: 'RECONCILIATION_FAILED',
      items: [{ ...draftInvoice.items[0], cgstPercent: 6, sgstPercent: 6 }] };
    api.getPharmacyPurchaseInvoices.mockResolvedValue({ data: [flagged] });
    api.updatePharmacyPurchaseInvoiceDraft.mockResolvedValue({ ...flagged, netPayable: 112 });
    api.processPharmacyPurchaseInvoice.mockResolvedValue({ invoice: { ...flagged, netPayable: 112, status: 'STOCK_COMMITTED', stockCommittedAt: '2026-10-19T00:00:00Z' },
      automation: { status: 'STOCK_COMMITTED', stockCommittedAt: '2026-10-19T00:00:00Z', issues: [] } });
    api.getPharmacyPurchaseInvoiceById.mockResolvedValue({ ...draftInvoice, status: 'STOCK_COMMITTED', stockCommittedAt: '2026-10-19T00:00:00Z' });
    renderSavedInvoice(flagged);
    await editSelectedInvoice();
    fireEvent.change(screen.getByLabelText('Reported Net payable'), { target: { value: '' } });
    processCurrentInvoice();
    expect(api.updatePharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
    expect(api.processPharmacyPurchaseInvoice).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save & Process' })).toBeEnabled());
    fireEvent.change(screen.getByLabelText('Reported Net payable'), { target: { value: '112' } });
    processCurrentInvoice();
    await waitFor(() => expect(api.processPharmacyPurchaseInvoice).toHaveBeenCalledWith('pinv-1'));
    expect(api.updatePharmacyPurchaseInvoiceDraft).toHaveBeenCalledWith('pinv-1', expect.objectContaining({ netPayable: 112 }));
    expect(await screen.findByText(/stock added automatically/)).toBeInTheDocument();
  });

  it('submits a valid draft with calculated line and header totals', async () => {
    api.createPharmacyPurchaseInvoiceDraft.mockResolvedValue(draftInvoice);

    render(<PurchaseInvoiceWorkbench />);
    fireEvent.click(screen.getByRole('link', { name: 'Type instead' }));

    fireEvent.change(screen.getByLabelText('Distributor'), {
      target: { value: 'Apex Distributors' },
    });
    fireEvent.change(screen.getByLabelText('GSTIN'), {
      target: { value: '36ABCDE1234F1Z5' },
    });
    fireEvent.change(screen.getByLabelText('DL No.'), {
      target: { value: 'TS/HYD/20B/12345' },
    });
    fireEvent.change(screen.getByLabelText('Invoice No.'), {
      target: { value: 'APX-001' },
    });
    fireEvent.change(screen.getByLabelText('Doctor / Reg. No. (optional)'), {
      target: { value: 'Dr. Shravya / TS-MC-12345' },
    });
    fireEvent.change(screen.getByLabelText('Product'), {
      target: { value: 'Azithral 500 Tablet' },
    });
    fireEvent.change(screen.getByLabelText('Manufacturer (optional)'), {
      target: { value: 'Alembic' },
    });
    fireEvent.change(screen.getByLabelText('Pack Size'), {
      target: { value: 'Strip of 3' },
    });
    fireEvent.change(screen.getByLabelText('HSN'), { target: { value: '3004' } });
    fireEvent.change(screen.getByLabelText('Batch'), {
      target: { value: 'AZT2401' },
    });

    fireEvent.change(screen.getByLabelText('Rate'), { target: { value: '100' } });
    fireEvent.change(screen.getByLabelText('MRP'), { target: { value: '120' } });
    saveCurrentInvoice();

    await waitFor(() => expect(api.createPharmacyPurchaseInvoiceDraft).toHaveBeenCalledTimes(1));
    expect(api.createPharmacyPurchaseInvoiceDraft).toHaveBeenCalledWith(
      expect.objectContaining({
        distributorName: 'Apex Distributors',
        distributorGstin: '36ABCDE1234F1Z5',
        invoiceNumber: 'APX-001',
        grossAmount: 100,
        taxableAmount: 100,
        totalCgst: 6,
        totalSgst: 6,
        totalGst: 12,
        netPayable: 112,
        items: [
          expect.objectContaining({
            productName: 'Azithral 500 Tablet',
            quantityPurchased: 1,
            purchaseRate: 100,
            taxableAmount: 100,
            gstAmount: 12,
            lineTotal: 112,
          }),
        ],
      }),
    );
    expect(await screen.findByText(/saved. Stock not added. Check the bill before adding stock/i)).toBeInTheDocument();
  });

  it('prefills purchase intake from invoice OCR before saving the reviewed draft', async () => {
    api.createPharmacyPurchaseInvoiceDraft.mockResolvedValue({
      ...draftInvoice,
      status: 'OCR_REVIEW_REQUIRED',
      unresolvedOcrFlags: 1,
    });
    (global.fetch as jest.Mock).mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        draft: {
          distributorName: 'Apex Distributors',
          distributorGstin: '36ABCDE1234F1Z5',
          distributorDlNo: 'TS/HYD/20B/12345',
          invoiceNumber: 'APX-001',
          invoiceDate: '2026-05-01',
          goodsReceivedDate: '2026-05-02',
          billType: 'CASH',
          doctorNameOrRegNo: 'Dr. Shravya / TS-MC-12345',
          source: 'OCR',
          items: [
            {
              productName: 'Azithral 500 Tablet',
              manufacturer: 'Alembic',
              packSize: 'Strip of 3',
              packUnitType: 'Tablet',
              hsnCode: '3004',
              batchNumber: 'AZT2401',
              expiryMonth: 12,
              expiryYear: 2027,
              quantityPurchased: 1,
              freeQuantity: 0,
              mrp: 120,
              purchaseRate: 100,
              discountPercent: 0,
              specialDiscountPercent: 0,
              cgstPercent: 6,
              sgstPercent: 6,
              igstPercent: 0,
              ocrConfidence: 0.86,
              ocrFlags: ['low_confidence_line'],
            },
          ],
        },
        extraction: {
          fileName: 'apex-invoice.pdf',
          pageCount: 1,
          includedPageCount: 1,
          flags: [],
        },
        masterMatches: {
          matches: [
            {
              lineIndex: 0,
              ocr: {
                productName: 'Azithral 500 Tablet',
                manufacturer: 'Alembic',
                packSize: 'Strip of 3',
                mrp: 120,
                purchaseRate: 100,
                batchNumber: 'AZT2401',
              },
              recommendedAction: 'MATCH_EXISTING',
              candidates: [
                {
                  drug: {
                    id: 'drug-1',
                    name: 'Azithral 500mg Tablet',
                    price: 125,
                    manufacturerName: 'Alembic Pharmaceuticals',
                    packSizeLabel: 'Strip of 3',
                    composition1: 'Azithromycin',
                    category: 'Antibiotic',
                    dosageForm: 'Tablet',
                    strength: '500mg',
                  },
                  score: 92,
                  confidence: 'HIGH',
                  reasons: ['name exact/near match', 'pack size match'],
                },
              ],
            },
          ],
        },
      }),
    });
    api.confirmPharmacyPurchaseMaster.mockResolvedValue({
      action: 'MATCH_EXISTING',
      drug: {
        id: 'drug-1',
        name: 'Azithral 500mg Tablet',
        price: 120,
        manufacturerName: 'Alembic Pharmaceuticals',
        packSizeLabel: 'Strip of 3',
        composition1: 'Azithromycin',
        category: 'Antibiotic',
        dosageForm: 'Tablet',
        strength: '500mg',
      },
      linePatch: {
        productName: 'Azithral 500mg Tablet',
        manufacturer: 'Alembic Pharmaceuticals',
        packSize: 'Strip of 3',
        mrp: 120,
        purchaseRate: 100,
      },
      message: 'Matched Azithral 500 Tablet to Azithral 500mg Tablet',
    });

    render(<PurchaseInvoiceWorkbench />);

    const file = new File(['pdf'], 'apex-invoice.pdf', {
      type: 'application/pdf',
    });
    fireEvent.change(screen.getByLabelText('Upload invoice PDF or image'), {
      target: { files: [file] },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Scan bill' }));

    expect(await screen.findByDisplayValue('Apex Distributors')).toBeInTheDocument();
    expect(screen.getByDisplayValue('APX-001')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Azithral 500 Tablet')).toBeInTheDocument();
    expect(screen.getByText('Azithral 500mg Tablet · Strip of 3 · Alembic Pharmaceuticals')).toBeInTheDocument();
    expect(screen.getByText(/Extracted 1 line item/i)).toBeInTheDocument();
    expect(screen.getByText(/Extracted 1 line item/i).textContent).not.toMatch(/\d+ OCR flags?/);
    expect(screen.getByText(/Extracted 1 line item/i).textContent).toMatch(/Fix the rows below/);

    fireEvent.click(screen.getByRole('button', { name: 'Confirm Match' }));

    await waitFor(() =>
      expect(api.confirmPharmacyPurchaseMaster).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'MATCH_EXISTING',
          drugId: 'drug-1',
          item: expect.objectContaining({
            productName: 'Azithral 500 Tablet',
            manufacturer: 'Alembic',
            mrp: 120,
          }),
        }),
      ),
    );
    expect(await screen.findByDisplayValue('Azithral 500mg Tablet')).toBeInTheDocument();

    saveCurrentInvoice();

    await waitFor(() =>
      expect(api.createPharmacyPurchaseInvoiceDraft).toHaveBeenCalledTimes(1),
    );
    expect(api.createPharmacyPurchaseInvoiceDraft).toHaveBeenCalledWith(
      expect.objectContaining({
        source: 'OCR',
        distributorName: 'Apex Distributors',
        invoiceNumber: 'APX-001',
        items: [
          expect.objectContaining({
            productName: 'Azithral 500mg Tablet',
            ocrConfidence: 0.86,
            ocrFlags: ['low_confidence_line'],
          }),
        ],
      }),
    );
  });

  it('saves OCR with missing descriptive fields and updates the same draft on a second save', async () => {
    api.createPharmacyPurchaseInvoiceDraft.mockResolvedValue(draftInvoice);
    api.updatePharmacyPurchaseInvoiceDraft.mockResolvedValue(draftInvoice);
    (global.fetch as jest.Mock).mockResolvedValue({
      ok: true,
      json: async () => ({ draft: {
        ...draftInvoice, invoiceDate: '2026-05-01', goodsReceivedDate: '2026-05-02',
        source: 'OCR', doctorNameOrRegNo: '', distributorDlNo: '',
        items: [{ ...draftInvoice.items[0], manufacturer: '', hsnCode: '', packUnitType: 'Tablet' }],
      }, extraction: { flags: ['check_supplier'] } }),
    });
    render(<PurchaseInvoiceWorkbench />);
    fireEvent.change(screen.getByLabelText('Upload invoice PDF or image'), {
      target: { files: [new File(['image'], 'invoice.png', { type: 'image/png' })] },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Scan bill' }));
    await screen.findByDisplayValue('APX-001');
    saveCurrentInvoice();
    await waitFor(() => expect(api.createPharmacyPurchaseInvoiceDraft).toHaveBeenCalledTimes(1));
    await screen.findByText(/saved. Stock not added. Check the bill before adding stock/i);
    fireEvent.change(screen.getByLabelText('Manufacturer (optional)'), { target: { value: 'Corrected manufacturer' } });
    saveCurrentInvoice();
    await waitFor(() => expect(api.updatePharmacyPurchaseInvoiceDraft).toHaveBeenCalledWith(
      'pinv-1', expect.objectContaining({ items: [expect.objectContaining({ manufacturer: 'Corrected manufacturer' })] }),
    ));
    expect(api.createPharmacyPurchaseInvoiceDraft).toHaveBeenCalledTimes(1);
  });

  it('reopens a saved draft with header flags and retains edits after a failed update', async () => {
    api.getPharmacyPurchaseInvoices.mockResolvedValue({ data: [{ ...draftInvoice, ocrFlags: ['check_supplier'] }] });
    api.updatePharmacyPurchaseInvoiceDraft.mockRejectedValueOnce(new Error('Connection interrupted'));
    renderSavedInvoice({ ...draftInvoice, ocrFlags: ['check_supplier'] });
    await editSelectedInvoice();
    fireEvent.change(screen.getByLabelText('Manufacturer (optional)'), { target: { value: 'Corrected manufacturer' } });
    saveCurrentInvoice();
    await screen.findByText('Connection interrupted');
    expect(api.processPharmacyPurchaseInvoice).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Manufacturer (optional)')).toHaveValue('Corrected manufacturer');
    expect(api.createPharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
    api.updatePharmacyPurchaseInvoiceDraft.mockResolvedValueOnce(draftInvoice);
    saveCurrentInvoice();
    await screen.findByText(/saved. Stock not added. Check the bill before adding stock/i);
    expect(api.updatePharmacyPurchaseInvoiceDraft).toHaveBeenCalledTimes(2);
    expect(api.updatePharmacyPurchaseInvoiceDraft.mock.calls.map(call => (call[1] as any).ocrFlags)).toEqual([['check_supplier'], ['check_supplier']]);
  });

  it('recovers unfinished OCR edits after remount without hiding them behind another recent invoice', async () => {
    api.getPharmacyPurchaseInvoices.mockResolvedValue({ data: [draftInvoice] });
    const view = render(<PurchaseInvoiceWorkbench />);
    fireEvent.click(screen.getByRole('link', { name: 'Type instead' }));
    fireEvent.change(screen.getByLabelText('Distributor'), { target: { value: 'Unsaved supplier' } });
    view.unmount();
    render(<PurchaseInvoiceWorkbench />);
    expect(await screen.findByDisplayValue('Unsaved supplier')).toBeVisible();
    await waitFor(() => expect(api.getPharmacyPurchaseInvoices).toHaveBeenCalled());
    expect(screen.queryByRole('heading', { name: 'Finish invoice review' })).not.toBeInTheDocument();
    expect(screen.getByText(/Restored your unfinished purchase draft/)).toBeInTheDocument();
    expect(api.createPharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
  });

  it('returns to Invoice OCR and resumes the same corrections without saving or processing', async () => {
    api.getPharmacyPurchaseInvoices.mockResolvedValue({ data: [draftInvoice] });
    renderSavedInvoice(draftInvoice);
    await editSelectedInvoice();
    fireEvent.change(screen.getByLabelText('Batch'), { target: { value: 'UNSAVED-CORRECTION' } });
    fireEvent.click(screen.getByRole('button', { name: 'Back to Invoice OCR' }));
    expect(screen.getByRole('heading', { name: 'Scan or enter bill' })).toBeVisible();
    expect(screen.getByLabelText('Upload invoice PDF or image')).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Finish invoice review' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Resume invoice' }));
    expect(screen.getByLabelText('Batch')).toHaveValue('UNSAVED-CORRECTION');
    expect(screen.getByRole('button', { name: 'Save draft' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Back to Invoice OCR' }));
    fireEvent.click(screen.getByRole('button', { name: /APX-001.*Apex Distributors/ }));
    expect(screen.getByLabelText('Batch')).toHaveValue('UNSAVED-CORRECTION');
    expect(screen.queryByRole('button', { name: 'Resume invoice' })).not.toBeInTheDocument();
    expect(api.updatePharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
    expect(api.processPharmacyPurchaseInvoice).not.toHaveBeenCalled();
  });

  it('opens only the product rows that still need a check, beside one review checklist', async () => {
    const invoice = { ...draftInvoice, status: 'OCR_REVIEW_REQUIRED', unresolvedOcrFlags: 2,
      ocrFlags: ['uncertain_bill_type'], items: [draftInvoice.items[0], { ...draftInvoice.items[0], id: 'line-2',
        lineNumber: 2, productName: 'Ceftriaxone Injection', packSize: '1 g', packUnitType: '', ocrFlags: ['missing_packUnitType'] }] };
    api.getPharmacyPurchaseInvoices.mockResolvedValue({ data: [invoice] });
    renderSavedInvoice(invoice);
    await editSelectedInvoice();
    const payment = await findRow('Bill · Payment');
    expect(within(payment).getByRole('button', { name: /^Credit, due/ })).toBeEnabled();
    expect(within(payment).getByRole('button', { name: 'Cash' })).toBeEnabled();
    expect(within(await findRow('Line 2 · 1 field empty: stock unit')).getByRole('button', { name: 'Go to line 2 Line 2 1 field empty: stock unit' })).toBeEnabled();
    const [first, second] = screen.getAllByLabelText('Product');
    expect((document.getElementById('purchase-all-details') as HTMLDetailsElement).open).toBe(false);
    (document.getElementById('purchase-all-details') as HTMLDetailsElement).open = true;
    expect(first).not.toBeVisible();
    expect(screen.queryByRole('region', { name: 'Product line 1' })).not.toBeInTheDocument();
    expect(second).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Show all 2 products' }));
    expect(first).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Show all 2 products' })).not.toBeInTheDocument();
    expect(screen.getByRole('status', { name: 'Stock status' })).toHaveTextContent('Stock not added');
  });

  it('restores manual review after reopening an invoice held only by supplier matching and OCR confidence', async () => {
    const invoice = { ...draftInvoice, status: 'RECONCILIATION_FAILED', ocrFlags: [], reconciliationIssues: [
      'AUTO: Automatic intake requires one active saved supplier with matching name and GSTIN. Select a saved supplier or review manually.',
      'AUTO: Line 1: OCR confidence must be at least 98% for automatic stock intake; review this line manually.',
    ] };
    api.getPharmacyPurchaseInvoices.mockResolvedValue({ data: [invoice] });
    const view = renderSavedInvoice(invoice);
    await editSelectedInvoice();
    view.unmount();
    renderSavedInvoice(invoice);
    expect(await reviewConfirmation()).toBeEnabled();
    expect(screen.getByRole('status', { name: 'Stock status' })).toHaveTextContent('Stock not added');
    expect(api.processPharmacyPurchaseInvoice).not.toHaveBeenCalled();
  });

  it.each(['lost', 'empty'])('checks saved stock status after a %s processing response instead of reporting stock was not added', async failure => {
    api.getPharmacyPurchaseInvoices.mockResolvedValue({ data: [draftInvoice] });
    api.updatePharmacyPurchaseInvoiceDraft.mockResolvedValue(draftInvoice);
    if (failure === 'lost') api.processPharmacyPurchaseInvoice.mockRejectedValueOnce(new Error('Connection interrupted'));
    else api.processPharmacyPurchaseInvoice.mockResolvedValueOnce({});
    api.getPharmacyPurchaseInvoiceById.mockResolvedValue({ ...draftInvoice, status: 'STOCK_COMMITTED', stockCommittedAt: '2026-10-19T00:00:00Z',
      stockCommittedAt: '2026-09-13T12:00:00Z', stockCommitReference: 'STOCK-APX-001' });
    renderSavedInvoice(draftInvoice);
    await editSelectedInvoice();
    processCurrentInvoice();
    await waitFor(() => expect(api.getPharmacyPurchaseInvoiceById).toHaveBeenCalledTimes(2));
    expect(api.getPharmacyPurchaseInvoiceById).toHaveBeenLastCalledWith('pinv-1');
    expect(await screen.findByRole('status', { name: 'Stock status' })).toHaveTextContent('Stock added');
    expect(screen.getByRole('status', { name: 'Stock status' })).toHaveTextContent('STOCK-APX-001');
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
  });

  it('does not claim stock is uncommitted when both processing and the status check fail', async () => {
    api.getPharmacyPurchaseInvoices.mockResolvedValue({ data: [draftInvoice] });
    api.updatePharmacyPurchaseInvoiceDraft.mockResolvedValue(draftInvoice);
    api.processPharmacyPurchaseInvoice.mockRejectedValueOnce(new Error('Connection interrupted'));
    renderSavedInvoice(draftInvoice);
    await editSelectedInvoice();
    api.getPharmacyPurchaseInvoiceById.mockRejectedValueOnce(new Error('Offline'));
    processCurrentInvoice();
    await waitFor(() => expect(screen.getByRole('status', { name: 'Stock status' })).toHaveTextContent('Stock status unknown'));
    expect(screen.getByRole('status', { name: 'Stock status' })).not.toHaveTextContent('Stock not added');
    expect(screen.getByRole('button', { name: 'Refresh stock status' })).toBeEnabled();
    api.getPharmacyPurchaseInvoiceById.mockResolvedValueOnce({ ...draftInvoice, status: 'STOCK_COMMITTED', stockCommittedAt: '2026-10-19T00:00:00Z', stockCommitReference: 'RETRY-STATUS' });
    fireEvent.click(screen.getByRole('button', { name: 'Refresh stock status' }));
    await waitFor(() => expect(screen.getByRole('status', { name: 'Stock status' })).toHaveTextContent('Stock added'));
    expect(api.processPharmacyPurchaseInvoice).toHaveBeenCalledTimes(1);
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
  });

  it('recovers the manual-review action when a lost response left a saved review exception', async () => {
    api.getPharmacyPurchaseInvoices.mockResolvedValue({ data: [draftInvoice] });
    api.updatePharmacyPurchaseInvoiceDraft.mockResolvedValue(draftInvoice);
    api.processPharmacyPurchaseInvoice.mockRejectedValueOnce(new Error('Response lost'));
    api.getPharmacyPurchaseInvoiceById.mockResolvedValue({ ...draftInvoice, status: 'RECONCILIATION_FAILED',
      reconciliationIssues: ['AUTO: Line 1: OCR confidence must be at least 98% for automatic stock intake; review this line manually.'] });
    renderSavedInvoice(draftInvoice);
    await editSelectedInvoice();
    processCurrentInvoice();
    expect(await reviewConfirmation()).toBeEnabled();
    expect(screen.getByRole('status', { name: 'Stock status' })).toHaveTextContent('Stock not added');
    expect(api.processPharmacyPurchaseInvoice).toHaveBeenCalledTimes(1);
  });

  it('keeps unknown automatic exceptions blocked instead of treating them as manual-review-only checks', async () => {
    const unreconciled = { ...draftInvoice, status: 'RECONCILIATION_FAILED', items: [{ ...draftInvoice.items[0], gstAmount: 20 }],
      reconciliationIssues: ['AUTO: Line GST sum does not match header GST'] };
    api.getPharmacyPurchaseInvoices.mockResolvedValue({ data: [unreconciled] });
    renderSavedInvoice(unreconciled);
    await editSelectedInvoice();
    expectPostingBlocked();
    const row = await findRow('Bill · Invoice totals');
    expect(row).toHaveTextContent('Line GST sum does not match header GST');
    expect(within(row).getByRole('button', { name: 'Edit Bill Invoice totals' })).toBeEnabled();
    fireEvent.click(nextStepButton()!);
    expect(api.updatePharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
  });

  it('confirms a successful commit from the server when the commit response is lost', async () => {
    api.getPharmacyPurchaseInvoices.mockResolvedValue({ data: [{ ...draftInvoice, status: 'REVIEWED' }] });
    api.commitPharmacyPurchaseInvoiceStock.mockRejectedValueOnce(new Error('Response lost'));
    api.getPharmacyPurchaseInvoiceById.mockResolvedValue({ ...draftInvoice, status: 'STOCK_COMMITTED', stockCommittedAt: '2026-10-19T00:00:00Z', stockCommitReference: 'RECOVERED-COMMIT' });
    renderSavedInvoice({ ...draftInvoice, status: 'REVIEWED' });
    fireEvent.click(await screen.findByRole('button', { name: 'Add stock' }));
    await waitFor(() => expect(screen.getByRole('status', { name: 'Stock status' })).toHaveTextContent('RECOVERED-COMMIT'));
    expect(api.commitPharmacyPurchaseInvoiceStock).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Add stock' })).not.toBeInTheDocument();
  });

  it('lists two batches of one product on the saved receipt without a duplicate-key warning', async () => {
    const committedItems = [1, 2].map(lineNumber => ({
      lineNumber, productName: 'Azithral 500 Tablet', inventoryItemId: 'inv-item-1', quantityCommitted: lineNumber, batchNumber: `AZT240${lineNumber}`, expiryDate: '2027-12-31T23:59:59.999Z',
    }));
    const committed = { ...draftInvoice, status: 'STOCK_COMMITTED', stockCommittedAt: '2026-10-19T00:00:00Z', stockCommitReference: 'PINV-APX-001-inv1', committedItems };
    api.getPharmacyPurchaseInvoices.mockResolvedValue({ data: [committed] });
    api.getPharmacyPurchaseInvoiceById.mockResolvedValue(committed);
    const errors = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    renderSavedInvoice(committed);
    const receipt = await screen.findByRole('region', { name: 'Confirmed receipt' });
    expect(within(receipt).getAllByRole('listitem')).toHaveLength(2);
    expect(errors.mock.calls.some(call => String(call[0]).includes('same key'))).toBe(false);
    errors.mockRestore();
  });

  it('reviews a clean draft and commits reviewed stock explicitly', async () => {
    const committedInvoice = {
      ...draftInvoice,
      status: 'STOCK_COMMITTED', stockCommittedAt: '2026-10-19T00:00:00Z',
      stockCommitReference: 'PINV-APX-001-inv1',
      committedItems: [
        {
          lineNumber: 1,
          productName: 'Azithral 500 Tablet',
          inventoryItemId: 'inv-item-1',
          quantityCommitted: 1,
          batchNumber: 'AZT2401',
          expiryDate: '2027-12-31T23:59:59.999Z',
        },
      ],
    };
    api.getPharmacyPurchaseInvoices
      .mockResolvedValueOnce({ data: [draftInvoice] })
      .mockResolvedValueOnce({ data: [{...draftInvoice,status:'REVIEWED'}] })
      .mockResolvedValue({ data: [committedInvoice] });
    api.reviewPharmacyPurchaseInvoice.mockResolvedValue({
      ...draftInvoice,
      status: 'REVIEWED',
    });
    api.commitPharmacyPurchaseInvoiceStock.mockResolvedValue(committedInvoice);
    api.getPharmacyPurchaseInvoiceById.mockResolvedValue(committedInvoice);

    renderSavedInvoice(draftInvoice);

    expect((await screen.findAllByText(/^APX-001/)).length).toBeGreaterThan(0);
    await editSelectedInvoice();
    expect(api.reviewPharmacyPurchaseInvoice).not.toHaveBeenCalled();
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
    await reviewConfirmation();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm reviewed values & add stock' }));

    await waitFor(() =>
      expect(api.reviewPharmacyPurchaseInvoice).toHaveBeenCalledWith('pinv-1', {
        expectedUpdatedAt: draftInvoice.updatedAt,
        goodsReceivedDate: expect.any(String),
        handwrittenNotes: undefined,
      }),
    );


    await waitFor(() =>
      expect(api.commitPharmacyPurchaseInvoiceStock).toHaveBeenCalledWith('pinv-1'),
    );
    expect(api.reviewPharmacyPurchaseInvoice.mock.invocationCallOrder[0]).toBeLessThan(api.commitPharmacyPurchaseInvoiceStock.mock.invocationCallOrder[0]);
    expect(window.confirm).not.toHaveBeenCalled();
    expect(await screen.findByText(/Stock added for APX-001/i)).toBeInTheDocument();
    expect(screen.getByRole('status', { name: 'Stock status' })).toHaveTextContent('PINV-APX-001-inv1');
  });

  it('shows backend reconciliation problems and keeps review disabled', async () => {
    const unreconciled = { ...draftInvoice, status: 'RECONCILIATION_FAILED', items: [{ ...draftInvoice.items[0], gstAmount: 20 }],
      reconciliationIssues: ['Line GST sum does not match header GST'] };
    api.getPharmacyPurchaseInvoices.mockResolvedValue({ data: [unreconciled] });

    renderSavedInvoice(unreconciled);

    expect(await screen.findByRole('region', { name: 'Check before adding stock' })).toBeInTheDocument();
    expect(await screen.findByText('Line GST sum does not match header GST')).toBeInTheDocument();
    expectPostingBlocked();
    expect(screen.getByRole('button', { name: 'Save & Process' })).toBeEnabled();
    expect(screen.queryByRole('checkbox', { name: /I verified the invoice/ })).not.toBeInTheDocument();
  });

  it('saves incomplete intake for later without creating or processing an invoice and reuses its request key', async () => {
    render(<PurchaseInvoiceWorkbench />);
    fireEvent.click(screen.getByRole('link', { name: 'Type instead' }));
    fireEvent.change(screen.getByLabelText('Distributor'), { target: { value: 'Unfinished supplier' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await screen.findByText(/Unfinished invoice saved to the server/);
    expect(api.post).toHaveBeenCalledWith('/inventory/workspace/intake', expect.objectContaining({
      payload: expect.objectContaining({ header: expect.objectContaining({ distributorName: 'Unfinished supplier', invoiceNumber: '' }) }),
    }));
    const first = api.post.mock.calls[0][1] as { requestKey: string };
    expect(first.requestKey).toMatch(/^[0-9a-f]{32}$/);
    fireEvent.change(screen.getByLabelText('Invoice No.'), { target: { value: 'PARTIAL-002' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(2));
    expect(api.post).toHaveBeenLastCalledWith('/inventory/workspace/intake', expect.objectContaining({ requestKey: first.requestKey, version: 1,
      payload: expect.objectContaining({ header: expect.objectContaining({ invoiceNumber: 'PARTIAL-002' }) }),
    }));
    expect(api.createPharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
    expect(api.processPharmacyPurchaseInvoice).not.toHaveBeenCalled();
    expect(api.reviewPharmacyPurchaseInvoice).not.toHaveBeenCalled();
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
    await screen.findByText(/Unfinished invoice saved to the server/);
  });

  it('corrects a NOT_SAVED OCR result and uses the new primary to save and process its retained original once', async () => {
    const original = { id: 'not-saved-original', fileName: 'needs-gstin.jpg', mimeType: 'image/jpeg', sizeBytes: 640 };
    const extracted = { ...draftInvoice, invoiceDate: '2026-05-01', goodsReceivedDate: '2026-05-02', distributorGstin: '', items: [{ ...draftInvoice.items[0], ocrConfidence: 0.95 }] };
    (global.fetch as jest.Mock).mockResolvedValue({ ok: true, json: async () => ({ draft: extracted, invoice: null, sourceDocument: original,
      automation: { status: 'NOT_SAVED', issues: ['Distributor GSTIN is unreadable.'] } }) });
    const corrected = { ...draftInvoice, documents: [original], items: [{ ...draftInvoice.items[0], batchNumber: 'CORRECTED-NOT-SAVED', ocrConfidence: 0.95 }] };
    api.createPharmacyPurchaseInvoiceDraft.mockResolvedValue(corrected);
    api.processPharmacyPurchaseInvoice.mockResolvedValue({ invoice: { ...corrected, status: 'STOCK_COMMITTED', stockCommittedAt: '2026-10-19T00:00:00Z', stockCommitReference: 'COMMIT-AFTER-CORRECTION' }, automation: { status: 'STOCK_COMMITTED', stockCommittedAt: '2026-10-19T00:00:00Z', issues: [] } });
    api.getPharmacyPurchaseInvoiceById.mockResolvedValue({ ...corrected, status: 'STOCK_COMMITTED', stockCommittedAt: '2026-10-19T00:00:00Z', stockCommitReference:'COMMIT-AFTER-CORRECTION' });
    render(<PurchaseInvoiceWorkbench />);
    fireEvent.change(screen.getByLabelText('Upload invoice PDF or image'), { target: { files: [new File(['isolated'], original.fileName, { type: 'image/jpeg' })] } });
    importAutomatically();
    await screen.findByText(/Invoice was not saved/);
    expect(api.createPharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
    expect(api.processPharmacyPurchaseInvoice).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('GSTIN'), { target: { value: draftInvoice.distributorGstin } });
    fireEvent.change(screen.getByLabelText('Batch'), { target: { value: 'CORRECTED-NOT-SAVED' } });
    processCurrentInvoice();
    await waitFor(() => expect(api.processPharmacyPurchaseInvoice).toHaveBeenCalledWith('pinv-1'));
    expect(api.createPharmacyPurchaseInvoiceDraft).toHaveBeenCalledTimes(1);
    expect(api.createPharmacyPurchaseInvoiceDraft).toHaveBeenCalledWith(expect.objectContaining({ distributorGstin: draftInvoice.distributorGstin, sourceDocumentId: original.id,
      items: [expect.objectContaining({ batchNumber: 'CORRECTED-NOT-SAVED', ocrConfidence: 0.95 })], netPayable: 112,
    }));
    expect(api.createPharmacyPurchaseInvoiceDraft.mock.invocationCallOrder[0]).toBeLessThan(api.processPharmacyPurchaseInvoice.mock.invocationCallOrder[0]);
    await waitFor(() => expect(screen.getByRole('status', { name: 'Stock status' })).toHaveTextContent('COMMIT-AFTER-CORRECTION'));
    expect(screen.getByRole('link', { name: /Download original: needs-gstin.jpg/ })).toHaveAttribute('href', '/api/pharmacy/purchase-invoices/documents/not-saved-original');
    expect(api.updatePharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
  });

  it('keeps New invoice visible on a posted receipt and starts clean intake without changing posted stock', async () => {
    const posted = { ...draftInvoice, status: 'STOCK_COMMITTED', stockCommittedAt: '2026-10-19T00:00:00Z', stockCommitReference: 'POSTED-UNCHANGED' }, onNew = jest.fn();
    api.getPharmacyPurchaseInvoiceById.mockResolvedValue(posted);
    render(<PurchaseInvoiceWorkbench invoiceId={posted.id} onNew={onNew} />);
    await waitFor(() => expect(screen.getByRole('status', { name: 'Stock status' })).toHaveTextContent('POSTED-UNCHANGED'));
    const start = screen.getByRole('button', { name: 'New invoice' });
    expect(start).toBeVisible();
    await act(async () => { fireEvent.click(start); });
    expect(onNew).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText('Invoice No.')).toHaveValue('');
    expect(screen.getByLabelText('Batch')).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Scan bill' })).toBeDisabled();
    expect(screen.queryByRole('status', { name: 'Stock status' })).not.toBeInTheDocument();
    expect(api.updatePharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
  });

  it('isolates unsaved recovery by invoice ID when switching records and remounting the first invoice', async () => {
    const other = { ...draftInvoice, id: 'pinv-2', invoiceNumber: 'OTHER-002', items: [{ ...draftInvoice.items[0], id: 'other-line', batchNumber: 'OTHER-BATCH' }] };
    api.getPharmacyPurchaseInvoiceById.mockImplementation(async id => id === 'pinv-2' ? other : draftInvoice);
    const view = render(<PurchaseInvoiceWorkbench invoiceId="pinv-1"/>);
    await screen.findByDisplayValue('AZT2401');
    fireEvent.change(screen.getByLabelText('Batch'), { target: { value: 'UNSAVED-FIRST' } });
    view.rerender(<PurchaseInvoiceWorkbench invoiceId="pinv-2"/>);
    await screen.findByDisplayValue('OTHER-BATCH');
    expect(screen.queryByDisplayValue('UNSAVED-FIRST')).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Batch'), { target: { value: 'UNSAVED-SECOND' } });
    view.rerender(<PurchaseInvoiceWorkbench invoiceId="pinv-1"/>);
    await screen.findByDisplayValue('UNSAVED-FIRST');
    expect(screen.getByLabelText('Invoice No.')).toHaveValue('APX-001');
    expect(screen.queryByDisplayValue('UNSAVED-SECOND')).not.toBeInTheDocument();
    const first = JSON.parse(sessionStorage.getItem('purchase-intake:branch-1:user-1:pinv-1')!);
    const second = JSON.parse(sessionStorage.getItem('purchase-intake:branch-1:user-1:pinv-2')!);
    expect(first.lines[0].batchNumber).toBe('UNSAVED-FIRST');
    expect(second.lines[0].batchNumber).toBe('UNSAVED-SECOND');
    view.unmount();
    render(<PurchaseInvoiceWorkbench invoiceId="pinv-1"/>);
    await screen.findByDisplayValue('UNSAVED-FIRST');
    expect(screen.getByLabelText('Invoice No.')).toHaveValue('APX-001');
    expect(api.updatePharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
    expect(api.processPharmacyPurchaseInvoice).not.toHaveBeenCalled();
  });


  it('retains bill corrections when reopening intake linked to the same inward receipt', async () => {
    const receipt = { id: 'receipt-1', supplierId: 'supplier-1', supplierGstin: draftInvoice.distributorGstin, status: 'POSTED',
      payload: { date: '2026-05-02', lines: [{ name: 'Received medicine', batchNumber: 'RECEIVED-BATCH', unit: 'TABLETS', quantity: 3, freeQuantity: 1, unitPrice: 10, mrp: 12, expiryDate: '2027-12-31' }] } };
    api.get.mockImplementation(async url => url === '/inventory/workspace/documents/receipt-1' ? receipt : url === '/inventory/workspace/suppliers' ? [{ id: 'supplier-1', name: 'Apex Distributors' }] : []);
    const first = render(<PurchaseInvoiceWorkbench receiptId="receipt-1"/>);
    await screen.findByText(/This bill is linked to a received inward challan/);
    fireEvent.change(screen.getByLabelText('Invoice No.'), { target: { value: 'RECEIPT-BILL-CORRECTION' } });
    fireEvent.change(screen.getByLabelText('Batch'), { target: { value: 'RECEIPT-BATCH-CORRECTION' } });
    first.unmount();
    render(<PurchaseInvoiceWorkbench receiptId="receipt-1"/>);
    await act(async () => {});
    expect(screen.getByLabelText('Invoice No.')).toHaveValue('RECEIPT-BILL-CORRECTION');
    expect(screen.getByLabelText('Batch')).toHaveValue('RECEIPT-BATCH-CORRECTION');
    expect(screen.getByText(/Linked inward receipt: receipt-1/)).toBeInTheDocument();
    expect(api.post).not.toHaveBeenCalled();
    expect(api.createPharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
  });

  it.each(['lost', 'empty'])('checks the newly created invoice after a %s process response from the new-intake primary', async failure => {
    const importedDraft = { draft: { ...draftInvoice, invoiceDate: '2026-05-01', goodsReceivedDate: '2026-05-02' } };
    api.createPharmacyPurchaseInvoiceDraft.mockResolvedValue(draftInvoice);
    if (failure === 'lost') api.processPharmacyPurchaseInvoice.mockRejectedValueOnce(new Error('Process response lost'));
    else api.processPharmacyPurchaseInvoice.mockResolvedValueOnce({});
    api.getPharmacyPurchaseInvoiceById.mockResolvedValue({ ...draftInvoice, status: 'STOCK_COMMITTED', stockCommittedAt: '2026-10-19T00:00:00Z', stockCommitReference: 'NEW-INTAKE-RECOVERED' });
    render(<PurchaseInvoiceWorkbench importedDraft={importedDraft}/>);
    await screen.findByDisplayValue('APX-001');
    processCurrentInvoice();
    await waitFor(() => expect(api.getPharmacyPurchaseInvoiceById).toHaveBeenCalledWith('pinv-1'));
    await waitFor(() => expect(screen.getByRole('status', { name: 'Stock status' })).toHaveTextContent('NEW-INTAKE-RECOVERED'));
    expect(api.createPharmacyPurchaseInvoiceDraft).toHaveBeenCalledTimes(1);
    expect(api.processPharmacyPurchaseInvoice).toHaveBeenCalledTimes(1);
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
  });


  it('blocks stale recovered corrections until explicitly reloading the changed saved invoice', async () => {
    const first = renderSavedInvoice(draftInvoice);
    await editSelectedInvoice();
    fireEvent.change(screen.getByLabelText('Batch'), { target: { value: 'LOCAL-BEFORE-SERVER-CHANGE' } });
    first.unmount();
    const latest = { ...draftInvoice, updatedAt: '2026-09-14T09:00:00.000Z', items: [{ ...draftInvoice.items[0], batchNumber: 'NEW-SERVER-BATCH' }] };
    api.getPharmacyPurchaseInvoiceById.mockResolvedValue(latest);
    render(<PurchaseInvoiceWorkbench invoiceId="pinv-1"/>);
    await screen.findByText('Saved invoice changed');
    expect(screen.getByLabelText('Batch')).toHaveValue('LOCAL-BEFORE-SERVER-CHANGE');
    expect(screen.getByRole('button', { name: 'Save & Process' })).toBeDisabled();
    processCurrentInvoice();
    expect(api.updatePharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
    expect(api.processPharmacyPurchaseInvoice).not.toHaveBeenCalled();
    expect(api.reviewPharmacyPurchaseInvoice).not.toHaveBeenCalled();
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Compare with saved version' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Use saved values' }));
    await screen.findByDisplayValue('NEW-SERVER-BATCH');
    expect(screen.queryByText('Saved invoice changed')).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Batch'), { target: { value: 'EDIT-AFTER-RELOAD' } });
    processCurrentInvoice();
    await waitFor(() => expect(api.updatePharmacyPurchaseInvoiceDraft).toHaveBeenCalledWith('pinv-1', expect.objectContaining({
      expectedUpdatedAt: latest.updatedAt, items: [expect.objectContaining({ batchNumber: 'EDIT-AFTER-RELOAD' })],
    })));
    await waitFor(() => expect(api.processPharmacyPurchaseInvoice).toHaveBeenCalledWith('pinv-1'));
  });

  it('records explicit corrections and preserves review evidence across saved draft recovery', async () => {
    const saved = { ...draftInvoice, items: [{ ...draftInvoice.items[0], ocrFlags: [] }] };
    const flagged = { ...saved, unresolvedOcrFlags: 1, items: [{ ...saved.items[0], ocrFlags: ['uncertain_batchNumber'] }] };
    api.updatePharmacyPurchaseInvoiceDraft.mockImplementation(async (_id, payload: any) => ({ ...saved, ...payload, items: payload.items.map((item: any, index: number) => ({ ...item, id: saved.items[index].id })), unresolvedOcrFlags: 0 }));
    const view = renderSavedInvoice(flagged);
    await editSelectedInvoice();
    expect(screen.getByLabelText('Batch')).toHaveClass('border-warning');
    fireEvent.change(screen.getByLabelText('Batch'), { target: { value: 'CORRECTED-BATCH' } });
    expect(screen.getByLabelText('Batch')).toHaveClass('border-success');
    saveCurrentInvoice();
    await waitFor(() => expect(api.updatePharmacyPurchaseInvoiceDraft).toHaveBeenLastCalledWith('pinv-1', expect.objectContaining({ items: [expect.objectContaining({ batchNumber: 'CORRECTED-BATCH', ocrFlags: [] })] })));
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
    view.unmount();
    render(<PurchaseInvoiceWorkbench invoiceId="pinv-1" />);
    await screen.findByDisplayValue('CORRECTED-BATCH');
    fireEvent.change(screen.getByLabelText('Batch'), { target: { value: '' } });
    expect(screen.getByLabelText('Batch')).toHaveClass('border-destructive');
    expectPostingBlocked();
  });

  it('restores a checked supplier GSTIN when its dependent supplier name changes', async () => {
    const saved = { ...draftInvoice, distributorDlNo: 'DL-TEST', items: [{ ...draftInvoice.items[0], packUnitType: 'Strip' }] };
    api.updatePharmacyPurchaseInvoiceDraft.mockResolvedValue(saved);
    renderSavedInvoice({ ...saved, unresolvedOcrFlags: 1, ocrFlags: ['uncertain_distributorGstin'] });
    await editSelectedInvoice();
    fireEvent.change(screen.getByLabelText('GSTIN'), { target: { value: '36ABCDE1234F1Z6' } });
    saveCurrentInvoice();
    await reviewConfirmation();
    fireEvent.change(screen.getByLabelText('Distributor'), { target: { value: 'Corrected supplier' } });
    expect(screen.getByLabelText('GSTIN')).toHaveClass('border-warning');
    expect(await within(table()).findByText(ROW_NOTE_UNSURE_ONE)).toBeInTheDocument();
    expect(rowOf('Compare with the bill')).toHaveTextContent('Bill · Supplier GSTIN');
    expect(screen.queryByRole('checkbox', { name: /I verified the invoice against the original/ })).not.toBeInTheDocument();
    const recovery = JSON.parse(sessionStorage.getItem('purchase-intake:branch-1:user-1:pinv-1')!);
    expect(recovery.headerFlags).toBe('uncertain_distributorGstin');
    saveCurrentInvoice();
    await waitFor(() => expect(api.updatePharmacyPurchaseInvoiceDraft).toHaveBeenLastCalledWith('pinv-1', expect.objectContaining({ ocrFlags: ['uncertain_distributorGstin'] })));
  });

  it('settles the supplier GSTIN and invoice number checks when each is corrected in a scanned draft', async () => {
    const flags = ['independent_read_disagrees_distributorGstin', 'independent_read_disagrees_invoiceNumber'];
    render(<PurchaseInvoiceWorkbench importedDraft={{ draft: { ...draftInvoice, invoiceDate: '2026-05-01', goodsReceivedDate: '2026-05-02', ocrFlags: flags } }} />);
    await screen.findByDisplayValue('APX-001');
    await waitFor(() => expectUnsure(2));
    fireEvent.change(screen.getByLabelText('Distributor'), { target: { value: 'Apex Distributors Pvt Ltd' } });
    expectUnsure(2);
    fireEvent.change(screen.getByLabelText('GSTIN'), { target: { value: '36ABCDE1234F1Z6' } });
    expectUnsure(1);
    expect(document.getElementById('distributor-gstin-review-state')).toHaveTextContent('Verified');
    expect(document.getElementById('distributor-name-review-state')).toBeNull();
    fireEvent.change(screen.getByLabelText('Invoice No.'), { target: { value: 'APX-002' } });
    expectUnsure(0);
    expect(document.getElementById('invoice-number-review-state')).toHaveTextContent('Verified');
  });

  it('settles both supplier checks when a saved supplier replaces the scanned name and GSTIN', async () => {
    api.get.mockResolvedValue([{ id: 'supplier-1', name: 'Apex Distributors Pvt Ltd', gstNumber: '36ABCDE1234F1Z6' }]);
    const flags = ['independent_read_disagrees_distributorGstin', 'independent_read_disagrees_distributorName', 'independent_read_disagrees_invoiceNumber'];
    render(<PurchaseInvoiceWorkbench importedDraft={{ draft: { ...draftInvoice, invoiceDate: '2026-05-01', goodsReceivedDate: '2026-05-02', ocrFlags: flags } }} />);
    await screen.findByDisplayValue('APX-001');
    await screen.findByRole('option', { name: /Apex Distributors Pvt Ltd/ });
    expect(await findRow('Bill · Supplier')).toHaveTextContent('GSTIN differs from the saved supplier');
    expectUnsure(1);
    fireEvent.change(screen.getByLabelText('Saved supplier'), { target: { value: 'supplier-1' } });
    expect(screen.getByLabelText('Distributor')).toHaveValue('Apex Distributors Pvt Ltd');
    expectUnsure(1);
    expect(rowOf('Compare with the bill')).toHaveTextContent('Bill · Invoice number');
    expect(document.getElementById('distributor-gstin-review-state')).toHaveTextContent('Verified');
    expect(document.getElementById('distributor-name-review-state')).toHaveTextContent('Verified');
    expect(document.getElementById('invoice-number-review-state')).toHaveTextContent('Needs checking');
  });

  it.each([[['independent_read_disagrees_invoiceNumber']], [[]]])('points to the table for the product that is not in inventory, with invoice checks %j pending', async ocrFlags => {
    api.suggestPharmacyPurchaseMasterMatches.mockResolvedValue({ matches: [{ lineIndex: 0, ocr: {}, candidates: [], recommendedAction: 'REVIEW_MATCHES', catalogueResolution: { state: 'missing' } }] } as any);
    render(<PurchaseInvoiceWorkbench importedDraft={{ draft: { ...draftInvoice, invoiceDate: '2026-05-01', goodsReceivedDate: '2026-05-02', ocrFlags } }} />);
    await screen.findByDisplayValue('APX-001');
    await waitFor(() => expect(document.getElementById('purchase-posting-guidance')).toHaveTextContent(/^1 left to fix above\.$/));
    leftToFix(1);
    expectPostingBlocked();
  });

  describe('repeated valid corrections of one flagged field', () => {
    const flags = ['independent_read_disagrees_distributorGstin', 'independent_read_disagrees_invoiceNumber'];
    const renderScan = async (ocrFlags: string[], items = draftInvoice.items) => {
      render(<PurchaseInvoiceWorkbench importedDraft={{ draft: { ...draftInvoice, items, invoiceDate: '2026-05-01', goodsReceivedDate: '2026-05-02', ocrFlags } }} />);
      await screen.findByDisplayValue('APX-001');
    };
    const savedFlags = async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Save draft$/ }));
      await waitFor(() => expect(api.createPharmacyPurchaseInvoiceDraft).toHaveBeenCalled());
      return api.createPharmacyPurchaseInvoiceDraft.mock.calls[0][0] as any;
    };

    it('keeps the supplier GSTIN settled and saved clean across valid replacements', async () => {
      await renderScan(flags);
      const status = () => document.getElementById('distributor-gstin-review-state');
      for (const gstin of ['36ABCDE1234F1Z6', '36ABCDE1234F1Z7', '36ABCDE1234F1Z8']) {
        fireEvent.change(screen.getByLabelText('GSTIN'), { target: { value: gstin } });
        expect(status()).toHaveTextContent('Verified');
        expectUnsure(1);
      }
      expect((await savedFlags()).ocrFlags).toEqual(['independent_read_disagrees_invoiceNumber']);
    });

    it('keeps the invoice number settled and saved clean across valid replacements', async () => {
      await renderScan(flags);
      for (const invoiceNumber of ['APX-002', 'APX-003', 'APX-004']) {
        fireEvent.change(screen.getByLabelText('Invoice No.'), { target: { value: invoiceNumber } });
        expect(document.getElementById('invoice-number-review-state')).toHaveTextContent('Verified');
        expectUnsure(1);
      }
      expect((await savedFlags()).ocrFlags).toEqual(['independent_read_disagrees_distributorGstin']);
    });

    it('re-opens the GSTIN check when only the supplier name changes, then settles it on the next GSTIN correction', async () => {
      await renderScan(['independent_read_disagrees_distributorGstin']);
      fireEvent.change(screen.getByLabelText('GSTIN'), { target: { value: '36ABCDE1234F1Z6' } });
      expect(document.getElementById('distributor-gstin-review-state')).toHaveTextContent('Verified');
      fireEvent.change(screen.getByLabelText('Distributor'), { target: { value: 'Apex Distributors Pvt Ltd' } });
      expect(document.getElementById('distributor-gstin-review-state')).toHaveTextContent('Needs checking');
      fireEvent.change(screen.getByLabelText('GSTIN'), { target: { value: '36ABCDE1234F1Z7' } });
      expect(document.getElementById('distributor-gstin-review-state')).toHaveTextContent('Verified');
      expect((await savedFlags()).ocrFlags).toEqual([]);
    });

    it('keeps a line value settled and saved clean across valid replacements', async () => {
      await renderScan([], [{ ...draftInvoice.items[0], ocrFlags: ['uncertain_batchNumber'] }] as any);
      for (const batch of ['AZT2402', 'AZT2403', 'AZT2404']) {
        fireEvent.change(screen.getByLabelText('Batch'), { target: { value: batch } });
        expectUnsure(0);
      }
      expect((await savedFlags()).items[0].ocrFlags).toEqual([]);
    });
  });

  it('keeps an invalid corrected supplier GSTIN flagged', async () => {
    render(<PurchaseInvoiceWorkbench importedDraft={{ draft: { ...draftInvoice, invoiceDate: '2026-05-01', goodsReceivedDate: '2026-05-02', ocrFlags: ['independent_read_disagrees_distributorGstin'] } }} />);
    await screen.findByDisplayValue('APX-001');
    fireEvent.change(screen.getByLabelText('GSTIN'), { target: { value: '36ABCDE' } });
    expect(await findRow('Bill · Supplier GSTIN')).toHaveTextContent('36ABCDE');
    expect(document.getElementById('distributor-gstin-review-state')).toHaveTextContent('Needs correction');
  });

  it('keeps invalid expiry red and unconfirmable while preserving the save validation', async () => {
    renderSavedInvoice({ ...draftInvoice, distributorDlNo: 'DL-TEST', unresolvedOcrFlags: 1, items: [{ ...draftInvoice.items[0], packUnitType: 'Strip', expiryMonth: 13, ocrFlags: ['uncertain_expiry'] }] });
    await editSelectedInvoice();
    expect(screen.getByLabelText('Exp. Month')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('Exp. Year')).toHaveClass('border-destructive');
    expectPostingBlocked();
    saveCurrentInvoice();
    const validationFeedback = screen.getByText('Fix Required').closest('[role="alert"]') as HTMLElement;
    expect(within(validationFeedback).getByText('Line 1: expiry month/year is invalid')).toBeVisible();
    expect(api.updatePharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
    await screen.findByText('Unfinished invoice saved to the server. Missing fields are allowed; stock has not changed.');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save draft' })).toBeEnabled());
    fireEvent.change(screen.getByLabelText('Exp. Month'), { target: { value: '12' } });
    expect(screen.queryByRole('button', { name: 'Confirm line 1 expiry checked' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Exp. Month')).toHaveClass('border-success');
    fireEvent.change(screen.getByLabelText('Exp. Year'), { target: { value: '' } });
    expect(screen.getByLabelText('Exp. Month')).toHaveAttribute('aria-invalid', 'true');
    expectPostingBlocked();
    expect(await findRow('Line 1 · Expiry')).toHaveTextContent('Check expiry.');
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
  });

  it('confirms valid uncertainty for a review-only operator without committing stock', async () => {
    mockPurchaseAccess = { read: true, create: true, review: true, commit: false, automate: false };
    const reviewed = { ...draftInvoice, status: 'REVIEWED', unresolvedOcrFlags: 0 };
    api.reviewPharmacyPurchaseInvoice.mockResolvedValue(reviewed);
    api.getPharmacyPurchaseInvoiceById.mockResolvedValue(reviewed);
    renderSavedInvoice({ ...draftInvoice, unresolvedOcrFlags: 1, items: [{ ...draftInvoice.items[0], ocrFlags: ['uncertain_batchNumber'] }] });
    const confirm = await reviewOnlyConfirmation();
    expect(screen.queryByRole('button', { name: 'Mark checked' })).not.toBeInTheDocument();
    fireEvent.click(confirm);
    expect(await screen.findByText('Review saved. Stock not added. An authorized colleague can add stock from this reviewed invoice.')).toBeVisible();
    expect(api.updatePharmacyPurchaseInvoiceDraft).toHaveBeenCalledWith('pinv-1', expect.objectContaining({ items: [expect.objectContaining({ batchNumber: 'AZT2401', ocrFlags: [] })] }));
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
    expect(window.confirm).not.toHaveBeenCalled();
  });

  it('saves one current reviewed snapshot and stops if the server returns a new blocker', async () => {
    api.updatePharmacyPurchaseInvoiceDraft.mockResolvedValue({ ...draftInvoice, status: 'OCR_REVIEW_REQUIRED', unresolvedOcrFlags: 1, ocrFlags: ['new_server_check'] });
    renderSavedInvoice({ ...draftInvoice, unresolvedOcrFlags: 2, ocrFlags: ['uncertain_distributorGstin'], items: [{ ...draftInvoice.items[0], ocrFlags: ['uncertain_batchNumber'] }] });
    await screen.findByDisplayValue('APX-001');
    fireEvent.change(screen.getByLabelText('Batch'), { target: { value: 'VERIFIED-B2' } });
    fireEvent.click(await reviewConfirmation());
    await screen.findByText(/Invoice saved. Stock not added. Resolve the remaining invoice checks/);
    expect(api.updatePharmacyPurchaseInvoiceDraft).toHaveBeenCalledWith('pinv-1', expect.objectContaining({ ocrFlags: [], items: [expect.objectContaining({ batchNumber: 'VERIFIED-B2', ocrFlags: [] })] }));
    expect(api.reviewPharmacyPurchaseInvoice).not.toHaveBeenCalled();
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
  });

  it('previews selected GST changes, retains later corrections on undo and writes no APIs', async () => {
    renderSavedInvoice({ ...draftInvoice, grossAmount: 200, taxableAmount: 200, totalGst: 24, netPayable: 224, items: [draftInvoice.items[0], { ...draftInvoice.items[0], id: 'line-2', productName: 'Second product', lineNumber: 2 }] });
    await editSelectedInvoice();
    fireEvent.click(screen.getByText('Apply GST or discount to selected rows'));
    fireEvent.click(await screen.findByLabelText('Select line 1 for shared terms'));
    fireEvent.change(screen.getByLabelText('GST mode'), { target: { value: 'integrated' } });
    fireEvent.change(screen.getByLabelText('Total GST %'), { target: { value: '18' } });
    fireEvent.click(screen.getByRole('button', { name: 'Preview 1 selected rows' }));
    expect(screen.getAllByLabelText('IGST %')[0]).toHaveValue(0);
    fireEvent.click(screen.getByRole('button', { name: 'Apply to 1 selected rows' }));
    expect(screen.getAllByLabelText('IGST %').map(input => (input as HTMLInputElement).value)).toEqual(['18', '0']);
    fireEvent.change(screen.getAllByLabelText('CGST %')[0], { target: { value: '7' } });
    fireEvent.click(screen.getByRole('button', { name: 'Undo shared terms' }));
    expect(screen.getAllByLabelText('CGST %')[0]).toHaveValue(7);
    expect(screen.getAllByLabelText('SGST %')[0]).toHaveValue(6);
    expect(screen.getAllByLabelText('IGST %')[0]).toHaveValue(0);
    expect(screen.getByText('2 shared values undone. 1 later corrections kept.')).toBeVisible();
    expect(api.updatePharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
    expect(api.reviewPharmacyPurchaseInvoice).not.toHaveBeenCalled();
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
  });

  it('invalidates a batch preview after a separate invoice correction', async () => {
    renderSavedInvoice();
    await editSelectedInvoice();
    fireEvent.click(screen.getByText('Apply GST or discount to selected rows'));
    fireEvent.click(await screen.findByLabelText('Select line 1 for shared terms'));
    fireEvent.change(screen.getByLabelText('Total GST %'), { target: { value: '18' } });
    fireEvent.click(screen.getByRole('button', { name: 'Preview 1 selected rows' }));
    fireEvent.change(screen.getByLabelText('Batch'), { target: { value: 'LATER-BATCH' } });
    expect(screen.getByRole('button', { name: 'Apply to 1 selected rows' })).toBeDisabled();
    expect(screen.getByRole('alert')).toHaveTextContent('The invoice changed. Preview the selected rows again.');
    expect(screen.getByLabelText('CGST %')).toHaveValue(6);
    expect(api.updatePharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
  });

  it('selects all rows explicitly, excludes one, and retains undo after clearing the selection', async () => {
    renderSavedInvoice({ ...draftInvoice, items: [draftInvoice.items[0], { ...draftInvoice.items[0], id: 'line-2', productName: 'Second product' }, { ...draftInvoice.items[0], id: 'line-3', productName: 'Third product' }] });
    await editSelectedInvoice();
    fireEvent.click(screen.getByText('Apply GST or discount to selected rows'));
    fireEvent.click(await screen.findByRole('button', { name: 'Select all 3 rows' }));
    expect(screen.getByRole('status', { name: 'Selected rows' })).toHaveTextContent('3 of 3 rows selected');
    fireEvent.click(screen.getByLabelText('Select line 2 for shared terms'));
    fireEvent.change(screen.getByLabelText('GST mode'), { target: { value: 'integrated' } });
    fireEvent.change(screen.getByLabelText('Total GST %'), { target: { value: '18' } });
    fireEvent.click(screen.getByRole('button', { name: 'Preview 2 selected rows' }));
    expect(screen.getByLabelText('Shared terms preview')).not.toHaveTextContent('Second product');
    expect(screen.getByLabelText('Shared terms preview')).toHaveTextContent('Third product: IGST 0% → 18%');
    fireEvent.click(screen.getByRole('button', { name: 'Apply to 2 selected rows' }));
    expect(screen.getAllByLabelText('IGST %').map(input => (input as HTMLInputElement).value)).toEqual(['18', '0', '18']);
    fireEvent.change(screen.getAllByLabelText('CGST %')[0], { target: { value: '7' } });
    fireEvent.click(screen.getByRole('button', { name: 'Clear selection' }));
    expect(screen.getByRole('status', { name: 'Selected rows' })).toHaveTextContent('0 of 3 rows selected');
    fireEvent.click(screen.getByRole('button', { name: 'Undo shared terms' }));
    expect(screen.getAllByLabelText('CGST %').map(input => (input as HTMLInputElement).value)).toEqual(['7', '6', '6']);
    expect(screen.getAllByLabelText('IGST %').map(input => (input as HTMLInputElement).value)).toEqual(['0', '0', '0']);
    expect(api.updatePharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
    expect(api.reviewPharmacyPurchaseInvoice).not.toHaveBeenCalled();
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
  });

  it('invalidates a preview when its selected scope changes and leaves new rows unselected', async () => {
    renderSavedInvoice();
    await editSelectedInvoice();
    fireEvent.click(screen.getByText('Apply GST or discount to selected rows'));
    fireEvent.click(await screen.findByRole('button', { name: 'Select all 1 row' }));
    fireEvent.change(screen.getByLabelText('Total GST %'), { target: { value: '18' } });
    fireEvent.click(screen.getByRole('button', { name: 'Preview 1 selected rows' }));
    fireEvent.click(screen.getByRole('button', { name: 'Clear selection' }));
    expect(screen.queryByLabelText('Shared terms preview')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Preview 0 selected rows' })).toBeDisabled();
    expect(screen.getByLabelText('CGST %')).toHaveValue(6);
    fireEvent.click(screen.getByRole('button', { name: 'Select all 1 row' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add Line' }));
    expect(screen.getByRole('status', { name: 'Selected rows' })).toHaveTextContent('1 of 2 rows selected');
    expect(screen.getByLabelText('Select line 2 for shared terms')).not.toBeChecked();
    showAllProducts();
    fireEvent.click(screen.getByRole('button', { name: 'Remove line 1' }));
    expect(screen.getByRole('status', { name: 'Selected rows' })).toHaveTextContent('0 of 1 rows selected');
    expect(screen.getByLabelText('Select line 1 for shared terms')).not.toBeChecked();
  });

  it('lists every value the scan was unsure of in one row, with no stepping through them and no writes', async () => {
    renderSavedInvoice({ ...draftInvoice, unresolvedOcrFlags: 3, ocrFlags: ['uncertain_distributorGstin'], items: [{ ...draftInvoice.items[0], ocrFlags: ['uncertain_batchNumber', 'uncertain_hsnCode'] }] });
    await editSelectedInvoice();
    await waitFor(() => expectUnsure(3));
    const row = compareRow() as HTMLElement;
    fireEvent.click(within(row).getByText('Show the 3 values'));
    expect(row).toHaveTextContent('Bill · Supplier GSTIN');
    expect(row).toHaveTextContent('Line 1 · Batch');
    expect(row).toHaveTextContent('Line 1 · HSN');
    expect(screen.queryByRole('button', { name: 'Next check' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('GSTIN')).toHaveClass('border-warning');
    expect(screen.getByLabelText('HSN')).toHaveClass('border-warning');
    expect(api.updatePharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
    expect(api.reviewPharmacyPurchaseInvoice).not.toHaveBeenCalled();
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
  });

  it('lets a reopened draft whose only unsure value is valid go straight to Confirm, and posts it unchanged', async () => {
    const flag = 'independent_read_disagrees_distributorGstin';
    const saved = { ...draftInvoice, status: 'OCR_REVIEW_REQUIRED', unresolvedOcrFlags: 1, ocrFlags: [flag], reconciliationIssues: [`OCR: ${flag}`, `AUTO: OCR: ${flag}`] };
    const clean = { ...draftInvoice, updatedAt: '2026-11-03T00:00:00Z' };
    api.updatePharmacyPurchaseInvoiceDraft.mockResolvedValue(clean);
    api.reviewPharmacyPurchaseInvoice.mockResolvedValue({ ...clean, status: 'REVIEWED' });
    api.commitPharmacyPurchaseInvoiceStock.mockResolvedValue({ ...clean, status: 'STOCK_COMMITTED', stockCommittedAt: '2026-11-03T00:00:00Z', stockCommitReference: 'REOPENED-1' });
    api.getPharmacyPurchaseInvoiceById.mockResolvedValue({ ...clean, status: 'STOCK_COMMITTED', stockCommittedAt: '2026-11-03T00:00:00Z' });
    renderSavedInvoice(saved); await editSelectedInvoice();
    await waitFor(() => expectUnsure(1));
    leftToFix(0);
    expect(within(table()).queryByRole('button', { name: /^(Edit|Save)/ })).not.toBeInTheDocument();
    fireEvent.click(await reviewConfirmation());
    await waitFor(() => expect(api.commitPharmacyPurchaseInvoiceStock).toHaveBeenCalledTimes(1));
    expect(api.updatePharmacyPurchaseInvoiceDraft).toHaveBeenCalledWith('pinv-1', expect.objectContaining({ ocrFlags: [], distributorGstin: saved.distributorGstin }));
    expect(api.reviewPharmacyPurchaseInvoice).toHaveBeenCalledTimes(1);
  });

  it('keeps Confirm blocked while the tax contradicts the GSTINs of a bill that was ready, and allows it once the tax is picked', async () => {
    api.getClinicDetails.mockResolvedValue({ gstNumber: '36ABCDE1234F1Z1' } as any);
    api.updatePharmacyPurchaseInvoiceDraft.mockResolvedValue({ ...draftInvoice, distributorGstin: '29ABCDE1234F1ZW' });
    renderSavedInvoice({ ...draftInvoice, distributorGstin: '36ABCDE1234F1Z1', status: 'OCR_REVIEW_REQUIRED' }); await editSelectedInvoice();
    await waitFor(() => leftToFix(0));
    await reviewConfirmation();
    fireEvent.change(document.getElementById('distributor-gstin') as HTMLInputElement, { target: { value: '29ABCDE1234F1ZW' } });
    await waitFor(() => leftToFix(1));
    const stateRow = table().querySelector<HTMLElement>('li[data-row-key="lines:gst-state"]')!;
    expect(stateRow).toHaveTextContent('CGST 6% + SGST 6%');
    expect(stateRow).toHaveTextContent('Other state: IGST 12%');
    expect(screen.getByLabelText('CGST %')).toHaveValue(6);
    expectPostingBlocked();
    fireEvent.click(within(stateRow).getByRole('button', { name: 'Other state: IGST 12%' }));
    await waitFor(() => leftToFix(0));
    expect(screen.getByLabelText('CGST %')).toHaveValue(0);
    expect(screen.getByLabelText('IGST %')).toHaveValue(12);
    await reviewConfirmation();
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
  });

  it('lets Confirm go ahead on the tax as printed once staff keep it, and reopens the check when a rate or a GSTIN changes afterwards', async () => {
    api.getClinicDetails.mockResolvedValue({ gstNumber: '36ABCDE1234F1Z1' } as any);
    api.updatePharmacyPurchaseInvoiceDraft.mockResolvedValue({ ...draftInvoice, distributorGstin: '29ABCDE1234F1ZW' });
    renderSavedInvoice({ ...draftInvoice, distributorGstin: '36ABCDE1234F1Z1', status: 'OCR_REVIEW_REQUIRED' }); await editSelectedInvoice();
    await waitFor(() => leftToFix(0));
    fireEvent.change(document.getElementById('distributor-gstin') as HTMLInputElement, { target: { value: '29ABCDE1234F1ZW' } });
    await waitFor(() => leftToFix(1));
    const stateRow = () => table().querySelector<HTMLElement>('li[data-row-key="lines:gst-state"]');
    expect(within(stateRow()!).getAllByRole('button').map(button => button.textContent)).toEqual(['Other state: IGST 12%', 'Keep as printed on the bill']);
    expect(within(stateRow()!).getByRole('button', { name: 'Other state: IGST 12%' })).toHaveAttribute('data-suggested', 'true');
    expect(within(stateRow()!).getByRole('button', { name: 'Keep as printed on the bill' })).not.toHaveAttribute('data-suggested');
    fireEvent.click(within(stateRow()!).getByRole('button', { name: 'Keep as printed on the bill' }));
    await waitFor(() => expect(stateRow()).toBeNull());
    await waitFor(() => leftToFix(0));
    expect(screen.getByLabelText('CGST %')).toHaveValue(6);
    expect(screen.getByLabelText('SGST %')).toHaveValue(6);
    expect(screen.getByLabelText('IGST %')).toHaveValue(0);
    expect(api.updatePharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
    await reviewConfirmation();
    fireEvent.change(document.getElementById('distributor-gstin') as HTMLInputElement, { target: { value: '27ABCDE1234F1Z0' } });
    await waitFor(() => expect(stateRow()).not.toBeNull());
    fireEvent.click(within(stateRow()!).getByRole('button', { name: 'Keep as printed on the bill' }));
    await waitFor(() => expect(stateRow()).toBeNull());
    fireEvent.change(screen.getByLabelText('CGST %'), { target: { value: '2.5' } });
    await waitFor(() => expect(stateRow()).not.toBeNull());
    expect(screen.getByLabelText('CGST %')).toHaveValue(2.5);
    expectPostingBlocked();
  });

  describe('a round-off beside a tax that the GSTINs contradict', () => {
    const smallBill = (netPayable: number) => ({
      ...draftInvoice, distributorGstin: '36ABCDE1234F1Z1', status: 'OCR_REVIEW_REQUIRED', netPayable, taxableAmount: 25, totalGst: 1.26,
      items: [{ ...draftInvoice.items[0], purchaseRate: 25, cgstPercent: 2.5, sgstPercent: 2.5, taxableAmount: 25, gstAmount: 1.26, lineTotal: 26.26 }],
    });
    const open = async (netPayable: number) => {
      api.getClinicDetails.mockResolvedValue({ gstNumber: '29ABCDE1234F1ZW' } as any);
      renderSavedInvoice(smallBill(netPayable)); await editSelectedInvoice();
      await waitFor(() => expect(table().querySelector('li[data-row-key="lines:gst-state"]')).not.toBeNull());
    };
    const rowKeys = () => Array.from(table().querySelectorAll('li[data-row-key]')).map(item => item.getAttribute('data-row-key'));
    const rounding = () => (document.getElementById('rounding') as HTMLInputElement).value;

    it('does not save a round-off worked out from the old split when Accept N suggested changes the tax', async () => {
      await open(26.25);
      expect(rowKeys()).not.toContain('header:rounding');
      fireEvent.click(screen.getByRole('button', { name: /^Accept \d+ suggested$/ }));
      await waitFor(() => expect(rowKeys()).not.toContain('lines:gst-state'));
      expect(screen.getByLabelText('IGST %')).toHaveValue(5);
      expect(Number(rounding())).toBe(0);
      expect(rowKeys()).not.toContain('header:rounding');
    });

    it('offers the round-off worked out from the new tax, and one Accept saves both before Confirm', async () => {
      await open(26.5);
      const row = await findRow('Bill · Rounding');
      expect(row).toHaveTextContent('Rounding 0.25 with the GST change');
      expect(Number(rounding())).toBe(0);
      fireEvent.click(screen.getByRole('button', { name: /^Accept \d+ suggested$/ }));
      await waitFor(() => expect(Number(rounding())).toBe(0.25));
      expect(screen.getByLabelText('IGST %')).toHaveValue(5);
      expect(rowKeys()).not.toContain('header:rounding');
      expect(rowKeys()).not.toContain('lines:gst-state');
    });
  });

  describe('the action bar names the next step', () => {
    const scannedWithOneFix = { ...draftInvoice, status: 'OCR_REVIEW_REQUIRED', unresolvedOcrFlags: 1,
      items: [{ ...draftInvoice.items[0], productName: 'Lacto Calamine Lotion', packSize: '120 ML', packUnitType: '', likelyPackUnitType: 'Bottle', ocrFlags: ['missing_packUnitType'] }] };
    const scannedWithChecks = (flags: string[]) => ({ ...draftInvoice, status: 'OCR_REVIEW_REQUIRED', unresolvedOcrFlags: flags.length, items: [{ ...draftInvoice.items[0], ocrFlags: flags }] });
    const bar = () => screen.getByRole('region', { name: 'Invoice actions' });
    const mainButton = () => bar().querySelector('[data-purchase-next-step]') as HTMLButtonElement;
    const settled = () => waitFor(() => expect(mainButton()).not.toHaveAttribute('aria-disabled'), { timeout: 3_000 });
    const openRows = () => Array.from(table().querySelectorAll<HTMLElement>('li[data-row-key][data-review-state="warning"]'));
    const noWrites = () => {
      expect(api.updatePharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
      expect(api.reviewPharmacyPurchaseInvoice).not.toHaveBeenCalled();
      expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
    };

    it('stays pinned while a row waits, applies it from its main button, and a double click posts nothing', async () => {
      renderSavedInvoice(scannedWithOneFix); await editSelectedInvoice();
      await findRow('Line 1 · Stock unit');
      expect(bar()).toHaveClass('sticky', 'bottom-0');
      await settled();
      expect(mainButton()).toHaveAccessibleName('Apply 1 fix');
      fireEvent.click(mainButton());
      expect(await screen.findByText('1 fix applied. Stock has not changed.')).toBeInTheDocument();
      expect(screen.getByLabelText('Stock unit')).toHaveValue('Bottle');
      await waitFor(() => expect(mainButton()).toHaveAccessibleName('Confirm reviewed values & add stock'));
      expect(mainButton()).toHaveAttribute('aria-disabled', 'true');
      fireEvent.click(mainButton());
      fireEvent.keyDown(mainButton(), { key: 'Enter' });
      expect(screen.getByRole('status', { name: 'Stock status' })).toHaveTextContent('Stock not added');
      noWrites();
      expect(bar()).toHaveClass('sticky');
    });

    it('presses the table\'s own Accept, so the table moves focus on from there', async () => {
      renderSavedInvoice(scannedWithOneFix); await editSelectedInvoice();
      await findRow('Line 1 · Stock unit');
      await settled();
      fireEvent.click(mainButton());
      await waitFor(() => expect(mainButton()).toHaveAccessibleName('Confirm reviewed values & add stock'));
      expect(mainButton()).toHaveAttribute('id', 'purchase-confirm-action');
      expect(document.activeElement).toBe(mainButton());
      expect(table()).toHaveTextContent('0 left to fix');
      noWrites();
    });

    it('keeps focus where the table put it when the bar is pressed again straight after applying', async () => {
      const user = userEvent.setup();
      renderSavedInvoice(scannedWithOneFix); await editSelectedInvoice();
      await findRow('Line 1 · Stock unit');
      await settled();
      await user.click(mainButton());
      await waitFor(() => expect(mainButton()).toHaveAccessibleName('Confirm reviewed values & add stock'));
      const held = document.activeElement;
      await user.click(bar());
      await user.click(mainButton());
      expect(document.activeElement).toBe(held);
      expect(screen.getByRole('status', { name: 'Stock status' })).toHaveTextContent('Stock not added');
      noWrites();
    });

    describe('saved totals issues the current values already satisfy', () => {
      const staleTotals = (extra: string[] = []) => ({ ...draftInvoice, status: 'RECONCILIATION_FAILED',
        reconciliationIssues: ['Header GST mismatch: CGST+SGST+IGST is 12, supplied total GST is 0', 'Line GST sum 12 does not match header GST 0', 'Line 1: line total mismatch, taxable plus GST is 112', ...extra] });
      const correctButtons = () => screen.queryAllByRole('button', { name: /^Correct (invoice totals|line \d+ product amounts)$/ });

      it('offers the final action, not a next check, and lists no stale correction button', async () => {
        renderSavedInvoice(staleTotals()); await editSelectedInvoice();
        await settled();
        expect(mainButton()).toHaveAccessibleName('Confirm reviewed values & add stock');
        expect(correctButtons()).toHaveLength(0);
        expect(openRows()).toHaveLength(0);
        noWrites();
      });

      it('still lists an issue the values do not satisfy, and any other issue text', async () => {
        renderSavedInvoice({ ...staleTotals(['Something the server added']), items: [{ ...draftInvoice.items[0], lineTotal: 150 }] });
        await editSelectedInvoice();
        await settled();
        expect(mainButton()).toHaveAccessibleName(/^Next check · \d+ left$/);
        expect(openRows().length).toBeGreaterThan(0);
        noWrites();
      });

      it('after the faulty row is removed, shows its saved line issue as out of date instead of blaming the row that moved up', async () => {
        const second = { ...draftInvoice.items[0], id: 'item-2', productName: 'Pan 40 Tablet', batchNumber: 'PN402' };
        renderSavedInvoice({ ...staleTotals(), items: [{ ...draftInvoice.items[0], lineTotal: 150 }, second] });
        await editSelectedInvoice();
        await settled();
        showAllProducts();
        fireEvent.click(screen.getByRole('button', { name: 'Remove line 1' }));
        await settled();
        const page = document.body.textContent || '';
        expect(page).not.toMatch(/Line 1: line total mismatch/);
        expect(screen.queryByRole('button', { name: /^Correct line \d+ product amounts$/ })).not.toBeInTheDocument();
        expect(page).toMatch(/Saved line checks are out of date because a row was removed\. Save the bill to check it again\./);
        await waitFor(() => expect(openRows()).toHaveLength(0));
        await waitFor(() => expect(mainButton()).toHaveAccessibleName('Confirm reviewed values & add stock'));
        noWrites();
      });

      it('leaves the saved issues unchanged and shows no green evidence for a hidden issue', async () => {
        const invoice = staleTotals();
        renderSavedInvoice(invoice); await editSelectedInvoice();
        await settled();
        expect(invoice.reconciliationIssues).toHaveLength(3);
        expect(document.getElementById('purchase-totals')!.querySelector('summary')).not.toHaveTextContent('Amounts need checking');
        expect(document.querySelector('#purchase-totals input.border-success')).toBeNull();
      });
    });

    it('lets the final action run once the main button has settled', async () => {
      api.reviewPharmacyPurchaseInvoice.mockResolvedValue({ ...scannedWithOneFix, status: 'REVIEWED' });
      renderSavedInvoice(scannedWithOneFix); await editSelectedInvoice();
      await findRow('Line 1 · Stock unit');
      await settled();
      fireEvent.click(mainButton());
      await screen.findByText('1 fix applied. Stock has not changed.');
      await waitFor(() => expect(mainButton()).toHaveAccessibleName('Confirm reviewed values & add stock'));
      await settled();
      expect(mainButton()).toBeEnabled();
      fireEvent.click(mainButton());
      await waitFor(() => expect(api.reviewPharmacyPurchaseInvoice).toHaveBeenCalledTimes(1));
    });

    it('names the open rows when none has a suggestion, and goes to the first one without changing the bill', async () => {
      renderSavedInvoice({ ...draftInvoice, distributorDlNo: '' }); await editSelectedInvoice();
      await findRow('Bill · Drug licence no.');
      await settled();
      expect(mainButton()).toHaveAccessibleName('Next check · 1 left');
      fireEvent.click(mainButton());
      expect(openRows()[0]).toContainElement(document.activeElement as HTMLElement);
      expect(screen.getByLabelText('DL No.')).toHaveValue('');
      expect(mainButton()).toHaveAccessibleName('Next check · 1 left');
      noWrites();
    });

    it('scrolls the control it focuses into view, so the main button never leaves the reviewer looking at another part of the bill', async () => {
      const scrolled: Element[] = [];
      const original = HTMLElement.prototype.scrollIntoView;
      HTMLElement.prototype.scrollIntoView = function (this: Element) { scrolled.push(this); };
      try {
        renderSavedInvoice({ ...draftInvoice, distributorDlNo: '' }); await editSelectedInvoice();
        await findRow('Bill · Drug licence no.');
        await settled();
        scrolled.length = 0;
        fireEvent.click(mainButton());
        expect(openRows()[0]).toContainElement(document.activeElement as HTMLElement);
        expect(scrolled).toContain(document.activeElement);
      } finally {
        HTMLElement.prototype.scrollIntoView = original;
      }
    });

    it('offers the final action under its own label while only optional picks and non-blocking values remain', async () => {
      renderSavedInvoice(scannedWithChecks(['uncertain_batchNumber', 'uncertain_hsnCode'])); await editSelectedInvoice();
      await findRow('Compare with the bill');
      await settled();
      expect(openRows()).toHaveLength(0);
      expect(mainButton()).toHaveAccessibleName('Confirm reviewed values & add stock');
      expect(screen.getByLabelText('Batch')).toHaveClass('border-warning');
      expect(screen.getByLabelText('HSN')).toHaveClass('border-warning');
      noWrites();
    });

    it.each(['STOCK_COMMITTED', 'CANCELLED', 'REVIEWED'])('offers no step button on a %s invoice', async status => {
      renderSavedInvoice({ ...draftInvoice, status, unresolvedOcrFlags: 1, ocrFlags: ['uncertain_distributorGstin'], ...(status === 'STOCK_COMMITTED' ? { stockCommittedAt: '2026-11-03T00:00:00Z' } : {}) });
      await screen.findByRole('status', { name: 'Stock status' });
      expect(document.querySelector('[data-purchase-next-step]')).toBeNull();
    });

    it('offers no step button while the stock status is unknown', async () => {
      api.reviewPharmacyPurchaseInvoice.mockResolvedValue({ ...draftInvoice, status: 'REVIEWED' });
      api.commitPharmacyPurchaseInvoiceStock.mockRejectedValueOnce(new Error('Commit response lost'));
      renderSavedInvoice(); await editSelectedInvoice();
      api.getPharmacyPurchaseInvoiceById.mockRejectedValueOnce(new Error('Offline'));
      fireEvent.click(await reviewConfirmation());
      await waitFor(() => expect(screen.getByRole('status', { name: 'Stock status' })).toHaveTextContent('Stock status unknown'));
      expect(document.querySelector('[data-purchase-next-step]')).toBeNull();
      expect(within(bar()).getByRole('button', { name: 'Refresh stock status' })).toBeInTheDocument();
    });
  });

  it.each(['DRAFT', 'REVIEWED', 'STOCK_COMMITTED', 'CANCELLED'])('does not show empty check navigation for %s', async status => {
    renderSavedInvoice({ ...draftInvoice, status, ...(status === 'DRAFT' ? {} : { unresolvedOcrFlags: 1, ocrFlags: ['uncertain_distributorGstin'] }), ...(status === 'STOCK_COMMITTED' ? { stockCommittedAt: '2026-11-03T00:00:00Z' } : {}) });
    await screen.findByRole('status', { name: 'Stock status' });
    expect(screen.queryByRole('navigation', { name: 'Invoice checks' })).not.toBeInTheDocument();
  });

  it('keeps reviewed commit-only guidance free of editor permission blockers', async () => {
    mockPurchaseAccess = { read: true, create: false, review: false, commit: true, automate: false };
    renderSavedInvoice({ ...draftInvoice, status: 'REVIEWED' });
    const addStock = await screen.findByRole('button', { name: 'Add stock', exact: true });
    expect(addStock).toBeEnabled();
    const actions = screen.getByRole('region', { name: 'Invoice actions' });
    expect(actions).not.toHaveTextContent('requires create and review permissions');
  });

  it('lets a review-only operator review the saved revision without editing or posting', async () => {
    mockPurchaseAccess = { read: true, create: false, review: true, commit: false, automate: false };
    api.reviewPharmacyPurchaseInvoice.mockResolvedValue({ ...draftInvoice, status: 'REVIEWED' });
    renderSavedInvoice();
    const review = await screen.findByRole('button', { name: 'Mark Reviewed', exact: true });
    const actions = screen.getByRole('region', { name: 'Invoice actions' });
    expect(actions).toHaveTextContent('Saves review; stock stays unchanged.');
    expect(actions).not.toHaveTextContent('requires create and review permissions');
    fireEvent.click(review);
    await waitFor(() => expect(api.reviewPharmacyPurchaseInvoice).toHaveBeenCalledWith('pinv-1', expect.objectContaining({ expectedUpdatedAt: draftInvoice.updatedAt })));
    expect(api.updatePharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
  });

  it('never assigns a saved line-index blocker to another row after removal', async () => {
    renderSavedInvoice({ ...draftInvoice, reconciliationIssues: ['Line 1: purchaseRate must be positive'], items: [
      draftInvoice.items[0], { ...draftInvoice.items[0], id: 'line-2', batchNumber: 'SECOND', ocrFlags: ['uncertain_hsnCode'] },
    ] });
    await editSelectedInvoice();
    expect(await findRow('Line 1 · Purchase rate')).toHaveTextContent('Check purchase rate.');
    fireEvent.click(screen.getByRole('button', { name: 'Remove line 1' }));
    await waitFor(() => expect(within(table()).queryByText('Line 1 · Purchase rate')).not.toBeInTheDocument());
  });

  it('provides current-row validation navigation without an OCR flag', async () => {
    renderSavedInvoice({ ...draftInvoice, items: [{ ...draftInvoice.items[0], expiryMonth: 13 }] });
    await editSelectedInvoice();
    fireEvent.click(within(await findRow('Line 1 · Expiry')).getByRole('button', { name: 'Edit Line 1 Expiry' }));
    expect(screen.getByLabelText('Exp. Month')).toHaveFocus();
    expectPostingBlocked();
  });

  it('focuses expiry for a genuinely expired batch without changing its saved values', async () => {
    renderSavedInvoice({ ...draftInvoice, items: [{ ...draftInvoice.items[0], expiryMonth: 1, expiryYear: 2020 }] });
    await editSelectedInvoice();
    fireEvent.click(within(await findRow('Line 1 · Expiry')).getByRole('button', { name: 'Edit Line 1 Expiry' }));
    expect(screen.getByLabelText('Exp. Month')).toHaveFocus();
    expect(screen.getByLabelText('Exp. Month')).toHaveValue(1);
    expect(screen.getByLabelText('Exp. Year')).toHaveValue(2020);
    expect(screen.getByLabelText('Batch')).toHaveValue('AZT2401');
    expectPostingBlocked();
    expect(api.updatePharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
    expect(api.reviewPharmacyPurchaseInvoice).not.toHaveBeenCalled();
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
  });

  it('focuses the affected row for a combined amount error and retains its full explanation', async () => {
    renderSavedInvoice({ ...draftInvoice, items: [draftInvoice.items[0], {
      ...draftInvoice.items[0], id: 'line-2', batchNumber: 'SECOND', quantityPurchased: 0, freeQuantity: 0,
    }] });
    await editSelectedInvoice();
    const affectedRow = screen.getAllByLabelText('Batch')[1].closest('[id$="-review"]');
    const row = await findRow('Line 2 · Product amounts');
    expect(row).toHaveTextContent('purchased plus free quantity must be greater than zero');
    fireEvent.click(within(row).getByRole('button', { name: 'Edit Line 2 Product amounts' }));
    expect(affectedRow).toHaveFocus();
    expect(screen.getAllByLabelText('Batch')[1]).toHaveValue('SECOND');
    expect(api.updatePharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
  });

  it('keeps a direct checklist recovery action when catalogue checking fails with no field checks', async () => {
    api.suggestPharmacyPurchaseMasterMatches.mockRejectedValue(new Error('Catalogue unavailable'));
    renderSavedInvoice();
    await editSelectedInvoice();
    await screen.findByRole('button', { name: 'Retry product check' });
    expect(table()).toHaveTextContent('Products could not be checked.');
    expect(within(screen.getByRole('region', { name: 'Invoice actions' })).queryByRole('navigation', { name: 'Invoice checks' })).not.toBeInTheDocument();
    expect(api.updatePharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
  });

  describe('undoing a learned correction', () => {
    const learned = (restore: Record<string, string>, applied: Record<string, string>) => ({
      field: 'product', from: 'AZITHRAL 500', to: 'Azithral 500 Tablet', support: 3, tier: 'APPLY', restore, applied, restoreFlags: [],
    });
    const learnedDraft = () => ({ draft: {
      ...draftInvoice, invoiceDate: '2026-05-01', goodsReceivedDate: '2026-05-02',
      items: [{ ...draftInvoice.items[0], learnedCorrections: [learned(
        { productName: 'AZITHRAL 500', manufacturer: '', packSize: 'Strip of 3' },
        { productName: 'Azithral 500 Tablet', manufacturer: 'Alembic', packSize: 'Strip of 3' },
      )] }],
    } });

    it('undoes straight away while every value is still what the lesson wrote', async () => {
      render(<PurchaseInvoiceWorkbench importedDraft={learnedDraft()} />);
      await screen.findByDisplayValue('APX-001');
      fireEvent.click(screen.getByRole('button', { name: 'Undo learned product correction' }));
      await waitFor(() => expect(screen.getByLabelText('Product')).toHaveValue('AZITHRAL 500'));
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      expect(screen.getByLabelText('Manufacturer (optional)')).toHaveValue('');
    });

    it('lists the hand edits and replaces them only after the reviewer agrees', async () => {
      render(<PurchaseInvoiceWorkbench importedDraft={learnedDraft()} />);
      await screen.findByDisplayValue('APX-001');
      fireEvent.change(screen.getByLabelText('Manufacturer (optional)'), { target: { value: 'Alembic Pharma' } });
      fireEvent.click(screen.getByRole('button', { name: 'Undo learned product correction' }));

      const dialog = await screen.findByRole('alertdialog', { name: 'Replace your edits?' });
      expect(dialog).toHaveTextContent('Manufacturer: “Alembic Pharma” → “(blank)”');
      expect(screen.getByLabelText('Product')).toHaveValue('Azithral 500 Tablet');
      fireEvent.click(within(dialog).getByRole('button', { name: 'Undo and replace' }));

      await waitFor(() => expect(screen.getByLabelText('Product')).toHaveValue('AZITHRAL 500'));
      expect(screen.getByLabelText('Manufacturer (optional)')).toHaveValue('');
    });

    it('keeps everything as it was when the reviewer cancels', async () => {
      render(<PurchaseInvoiceWorkbench importedDraft={learnedDraft()} />);
      await screen.findByDisplayValue('APX-001');
      fireEvent.change(screen.getByLabelText('Manufacturer (optional)'), { target: { value: 'Alembic Pharma' } });
      fireEvent.click(screen.getByRole('button', { name: 'Undo learned product correction' }));
      fireEvent.click(within(await screen.findByRole('alertdialog', { name: 'Replace your edits?' })).getByRole('button', { name: 'Cancel' }));

      await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
      expect(screen.getByLabelText('Product')).toHaveValue('Azithral 500 Tablet');
      expect(screen.getByLabelText('Manufacturer (optional)')).toHaveValue('Alembic Pharma');
      expect(screen.getByRole('button', { name: 'Undo learned product correction' })).toBeInTheDocument();
    });

    it('asks before an undo overwrites a supplier name the reviewer retyped', async () => {
      render(<PurchaseInvoiceWorkbench importedDraft={{ draft: {
        ...draftInvoice, invoiceDate: '2026-05-01', goodsReceivedDate: '2026-05-02',
        learnedCorrections: [{ field: 'distributorName', from: 'APEX DISTRIBUTER', to: 'Apex Distributors', support: 2, tier: 'APPLY',
          restore: { distributorName: 'APEX DISTRIBUTER' }, applied: { distributorName: 'Apex Distributors' }, restoreFlags: [] }],
      } }} />);
      await screen.findByDisplayValue('APX-001');
      fireEvent.change(screen.getByLabelText('Distributor'), { target: { value: 'Apex Pharma' } });
      fireEvent.click(screen.getByRole('button', { name: 'Undo learned supplier correction' }));
      expect(await screen.findByRole('alertdialog', { name: 'Replace your edits?' })).toHaveTextContent('Supplier name: “Apex Pharma” → “APEX DISTRIBUTER”');
    });
  });
  describe('the one review table on a scanned bill', () => {
    const scanDraft = (extract: any) => ({ draft: extract.draft });
    beforeEach(() => { mockPurchaseAccess = { ...mockPurchaseAccess, catalogDetails: true, editProduct: true, saveSupplier: true } as typeof mockPurchaseAccess; });
    const renderScan = async (extract: any) => {
      api.suggestPharmacyPurchaseMasterMatches.mockResolvedValue(extract.masterMatches);
      render(<PurchaseInvoiceWorkbench importedDraft={scanDraft(extract)} />);
      await screen.findByRole('region', { name: 'Check before adding stock' });
      await waitFor(() => expect(table()).not.toHaveTextContent('Checking products'));
    };

    const ONE_LINE_ROWS = ['header:new-supplier', 'header:payment', 'header:distributorDlNo', 'lines:packUnitType:scan:Bottle', 'new-products'];
    const rowKeys = () => Array.from(table().querySelectorAll('li[data-row-key]')).map(item => item.getAttribute('data-row-key'));

    it('shows the one-line scan as one table of five rows and no other review surface', async () => {
      await renderScan(oneLineExtract);
      expect(rowKeys()).toEqual(ONE_LINE_ROWS);
      leftToFix(4);
      expect(table()).toHaveTextContent('Bill total ₹30,241.00 · matches within ₹1');
      expect(screen.getAllByRole('region', { name: 'Check before adding stock' })).toHaveLength(1);
      expect(screen.queryByRole('region', { name: 'Suggested fixes' })).not.toBeInTheDocument();
      expect(screen.queryByRole('region', { name: 'Invoice product checks' })).not.toBeInTheDocument();
      expectPostingBlocked();
      expect((document.getElementById('purchase-all-details') as HTMLDetailsElement).open).toBe(false);
      expect(api.updatePharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
      expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
    });

    it('applies only the stock unit with Accept 1 suggested and leaves every other row open', async () => {
      await renderScan(oneLineExtract);
      fireEvent.click(screen.getByRole('button', { name: 'Accept 1 suggested' }));
      await waitFor(() => expect(rowKeys()).toEqual(ONE_LINE_ROWS.filter(key => !key.startsWith('lines:packUnitType'))));
      leftToFix(3);
      expect(screen.getByLabelText('Stock unit')).toHaveValue('Bottle');
      expect(screen.queryByRole('button', { name: /^Accept \d+ suggested$/ })).not.toBeInTheDocument();
      expect(within(rowOf('Bill · Payment')).getAllByRole('button').map(button => button.getAttribute('aria-pressed'))).not.toContain('true');
      expect(screen.getByLabelText('DL No.')).toHaveValue('');
      expect(await within(table()).findByText('Done (1)')).toBeInTheDocument();
      expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
    });

    it('settles Payment with the Credit chip, adds no row and moves focus to the next open row', async () => {
      await renderScan(oneLineExtract);
      fireEvent.click(within(rowOf('Bill · Payment')).getByRole('button', { name: /^Credit, due/ }));
      await waitFor(() => expect(rowKeys()).toEqual(ONE_LINE_ROWS.filter(key => key !== 'header:payment')));
      leftToFix(3);
      await waitFor(() => expect(within(rowOf('Bill · Drug licence no.')).getByRole('textbox')).toHaveFocus());
      expect(api.updatePharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
    });

    it('moves focus to Confirm once the last row is settled', async () => {
      render(<PurchaseInvoiceWorkbench importedDraft={{ draft: { ...draftInvoice, invoiceDate: '2026-05-01', goodsReceivedDate: '2026-05-02', billType: 'CREDIT', ocrFlags: ['uncertain_bill_type'] } }} />);
      fireEvent.click(within(await findRow('Bill · Payment')).getByRole('button', { name: /^Credit, due/ }));
      const confirm = await reviewConfirmation();
      await waitFor(() => expect(confirm).toHaveFocus());
      leftToFix(0);
    });

    it('keeps the due date the bill prints when Credit is chosen, and shows it on the chip', async () => {
      render(<PurchaseInvoiceWorkbench importedDraft={{ draft: { ...draftInvoice, invoiceDate: '2026-05-01', goodsReceivedDate: '2026-05-02', billType: 'CREDIT', dueDate: '2026-05-20', ocrFlags: ['uncertain_bill_type'] } }} />);
      const row = await findRow('Bill · Payment');
      expect(row).toHaveTextContent('Due date as printed on the bill');
      fireEvent.click(within(row).getByRole('button', { name: 'Credit, due 20 May 2026' }));
      await waitFor(() => expect(rowKeys()).not.toContain('header:payment'));
      expect(screen.getByLabelText('Due Date')).toHaveValue('2026-05-20');
      expect(api.updatePharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
    });

    it('never offers a printed due date that names a day its month does not have, and works the date out from the invoice date', async () => {
      render(<PurchaseInvoiceWorkbench importedDraft={{ draft: { ...draftInvoice, invoiceDate: '2026-04-15', goodsReceivedDate: '2026-04-16', billType: 'CREDIT', dueDate: '2026-04-31', ocrFlags: ['uncertain_bill_type'] } }} />);
      const row = await findRow('Bill · Payment');
      expect(row).not.toHaveTextContent('Due date as printed on the bill');
      expect(row).not.toHaveTextContent('31 Apr 2026');
      fireEvent.click(within(row).getByRole('button', { name: 'Credit, due 15 May 2026' }));
      await waitFor(() => expect(rowKeys()).not.toContain('header:payment'));
      expect(screen.getByLabelText('Due Date')).toHaveValue('2026-05-15');
      expect(api.updatePharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
    });

    it('saves the typed drug licence on Enter and settles the row', async () => {
      await renderScan(oneLineExtract);
      const input = within(rowOf('Bill · Drug licence no.')).getByRole('textbox');
      fireEvent.change(input, { target: { value: '20B&21B:TS/MDL/2023-100648' } });
      fireEvent.keyDown(input, { key: 'Enter' });
      await waitFor(() => leftToFix(3));
      expect(screen.getByLabelText('DL No.')).toHaveValue('20B&21B:TS/MDL/2023-100648');
    });

    describe('an older replay of the ten-line bill that reads every line at 0% GST', () => {
      const SAME_STATE = 'Same state: CGST 9% + SGST 9%';
      const OTHER_STATE = 'Other state: IGST 18%';
      const gstRow = () => table().querySelector<HTMLElement>('li[data-row-key="lines:gst-rate"]')!;
      const openIt = async () => {
        await renderScan(tenLineExtract);
        await waitFor(() => expect(gstRow()).not.toBeNull());
        return gstRow();
      };
      const suggested = (row: HTMLElement) => within(row).getAllByRole('button').filter(button => button.getAttribute('data-suggested') === 'true').map(button => button.textContent);
      const rates = (kind: 'cgst' | 'sgst' | 'igst') => Array.from(document.querySelectorAll<HTMLInputElement>(`input[id$="-${kind}"]`)).map(field => field.value);
      const accepts = () => screen.getByRole('button', { name: /^Accept \d+ suggested$/ }).textContent;

      it('offers the two ways to read the bill\'s GST, both unpicked, and says where the 18% comes from', async () => {
        const row = await openIt();
        expect(row).toHaveTextContent('Lines 1–10 · GST rate');
        expect(row).toHaveTextContent('12439.74');
        expect(row).toHaveTextContent('69109.66');
        expect(row).toHaveTextContent('Supplier GSTIN state 36');
        expect(within(row).getAllByRole('button').map(button => button.textContent)).toEqual(expect.arrayContaining([SAME_STATE, OTHER_STATE]));
        expect(suggested(row)).toEqual([]);
        expectPostingBlocked();
        expect(document.getElementById('purchase-posting-guidance')).toHaveTextContent(/^\d+ left to fix above\.$/);
      });

      it('states the difference once, in the GST rate row, and not in a second Bill total row', async () => {
        await openIt();
        expect(rowKeys().filter(key => /bill-total|gst-rate/.test(key || ''))).toEqual(['lines:gst-rate']);
        expect(document.querySelector('[aria-label="Compare bill total"]')).toBeNull();
      });

      it('does not take a GST rate in Accept N suggested while no GSTINs name the tax, and leaves the row open', async () => {
        await openIt();
        const before = accepts();
        fireEvent.click(screen.getByRole('button', { name: before! }));
        await waitFor(() => expect(rowKeys()).not.toContain('lines:packUnitType:scan:Tube'));
        expect(rowKeys()).toContain('lines:gst-rate');
        expect([...new Set(rates('cgst'))]).toEqual(['0']);
        expect([...new Set(rates('igst'))]).toEqual(['0']);
      });

      describe('with the GSTINs of the supplier and the clinic', () => {
        const SUPPLIER_GSTIN = '36AAQFS4821K1ZP';
        const withSupplier = (distributorGstin: string) => ({ ...tenLineExtract, draft: { ...tenLineExtract.draft, distributorGstin } });
        const openWith = async (clinicGstin: string | undefined, extract: any = withSupplier(SUPPLIER_GSTIN)) => {
          api.getClinicDetails.mockResolvedValue({ gstNumber: clinicGstin } as any);
          await renderScan(extract);
          await waitFor(() => expect(gstRow()).not.toBeNull());
          return gstRow();
        };
        const acceptSuggested = () => screen.getByRole('button', { name: /^Accept \d+ suggested$/ });

        it('pre-picks Same state when both GSTINs name one state, and writes nothing to the bill on load', async () => {
          const row = await openWith('36ABCDE1234F1Z1');
          await waitFor(() => expect(suggested(row)).toEqual([SAME_STATE]));
          expect(row).toHaveTextContent('Supplier GSTIN state 36, clinic GSTIN state 36');
          expect([...new Set(rates('cgst'))]).toEqual(['0']);
          expect([...new Set(rates('igst'))]).toEqual(['0']);
          expectPostingBlocked();
          expect(api.updatePharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
          expect(api.createPharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
        });

        it('takes the pre-picked tax in Accept N suggested, alongside the stock units', async () => {
          const row = await openWith('36ABCDE1234F1Z1');
          await waitFor(() => expect(suggested(row)).toEqual([SAME_STATE]));
          fireEvent.click(acceptSuggested());
          await waitFor(() => expect(rowKeys()).not.toContain('lines:gst-rate'));
          expect([...new Set(rates('cgst'))]).toEqual(['9']);
          expect([...new Set(rates('sgst'))]).toEqual(['9']);
          expect([...new Set(rates('igst'))]).toEqual(['0']);
          expect(rowKeys().some(key => key?.startsWith('lines:packUnitType'))).toBe(false);
          expect(api.updatePharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
          expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
        });

        it('pre-picks Other state when the clinic is in another state, and staff can still switch it, which the GSTINs then contradict in an open row', async () => {
          const row = await openWith('29ABCDE1234F1ZW');
          await waitFor(() => expect(suggested(row)).toEqual([OTHER_STATE]));
          fireEvent.click(within(row).getByRole('button', { name: SAME_STATE }));
          await waitFor(() => expect(rowKeys()).not.toContain('lines:gst-rate'));
          expect([...new Set(rates('cgst'))]).toEqual(['9']);
          expect([...new Set(rates('igst'))]).toEqual(['0']);
          await waitFor(() => expect(rowKeys()).toContain('lines:gst-state'));
          expect(table().querySelector('li[data-row-key="lines:gst-state"]')).toHaveTextContent('Other state: IGST 18%');
          expect([...new Set(rates('cgst'))]).toEqual(['9']);
        });

        it.each([
          ['has no GSTIN', undefined],
          ['has a GSTIN that fails its check digit', '36ABCDE1234F1Z5'],
        ])('pre-picks nothing when the clinic %s', async (_label, clinicGstin) => {
          const row = await openWith(clinicGstin);
          expect(suggested(row)).toEqual([]);
          expect(row).toHaveTextContent('Supplier GSTIN state 36');
          expect(row).not.toHaveTextContent('clinic GSTIN');
        });

        it('follows the clinic GSTIN when staff save a new one in the clinic settings while the bill is open', async () => {
          const row = await openWith('36ABCDE1234F1Z1');
          await waitFor(() => expect(suggested(row)).toEqual([SAME_STATE]));
          api.getClinicDetails.mockResolvedValue({ gstNumber: '29ABCDE1234F1ZW' } as any);
          act(() => { window.dispatchEvent(new CustomEvent('clinic-details-changed', { detail: { branchId: 'branch-1' } })); });
          await waitFor(() => expect(suggested(gstRow())).toEqual([OTHER_STATE]));
          expect(gstRow()).toHaveTextContent('Supplier GSTIN state 36, clinic GSTIN state 29');
          expect([...new Set(rates('cgst'))]).toEqual(['0']);
          fireEvent.click(acceptSuggested());
          await waitFor(() => expect(rowKeys()).not.toContain('lines:gst-rate'));
          expect([...new Set(rates('cgst'))]).toEqual(['0']);
          expect([...new Set(rates('igst'))]).toEqual(['18']);
        });

        it('reopens the GST rate as an open check when staff type a GSTIN in another state after the tax was applied, and changes no rate by itself', async () => {
          const row = await openWith('36ABCDE1234F1Z1');
          await waitFor(() => expect(suggested(row)).toEqual([SAME_STATE]));
          fireEvent.click(acceptSuggested());
          await waitFor(() => expect(rowKeys()).not.toContain('lines:gst-rate'));
          expect([...new Set(rates('cgst'))]).toEqual(['9']);
          expect(rowKeys()).not.toContain('lines:gst-state');
          fireEvent.change(document.getElementById('distributor-gstin') as HTMLInputElement, { target: { value: '29ABCDE1234F1ZW' } });
          const stateRow = () => table().querySelector<HTMLElement>('li[data-row-key="lines:gst-state"]')!;
          await waitFor(() => expect(stateRow()).not.toBeNull());
          expect(stateRow()).toHaveAttribute('data-review-state', 'warning');
          expect(stateRow()).toHaveTextContent('CGST 9% + SGST 9%');
          expect(stateRow()).toHaveTextContent('Other state: IGST 18%');
          expect([...new Set(rates('cgst'))]).toEqual(['9']);
          expect([...new Set(rates('igst'))]).toEqual(['0']);
          expectPostingBlocked();
          expect(api.updatePharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
          fireEvent.click(within(stateRow()).getByRole('button', { name: OTHER_STATE }));
          await waitFor(() => expect(rowKeys()).not.toContain('lines:gst-state'));
          expect([...new Set(rates('cgst'))]).toEqual(['0']);
          expect([...new Set(rates('sgst'))]).toEqual(['0']);
          expect([...new Set(rates('igst'))]).toEqual(['18']);
        });

        it('takes the tax the GSTINs name in Accept N suggested for the reopened check, and never the keep choice beside it', async () => {
          const row = await openWith('36ABCDE1234F1Z1');
          await waitFor(() => expect(suggested(row)).toEqual([SAME_STATE]));
          fireEvent.click(acceptSuggested());
          await waitFor(() => expect(rowKeys()).not.toContain('lines:gst-rate'));
          fireEvent.change(document.getElementById('distributor-gstin') as HTMLInputElement, { target: { value: '29ABCDE1234F1ZW' } });
          const stateRow = () => table().querySelector<HTMLElement>('li[data-row-key="lines:gst-state"]')!;
          await waitFor(() => expect(stateRow()).not.toBeNull());
          expect(suggested(stateRow())).toEqual([OTHER_STATE]);
          expect(within(stateRow()).getByRole('button', { name: 'Keep as printed on the bill' })).not.toHaveAttribute('data-suggested');
          fireEvent.click(acceptSuggested());
          await waitFor(() => expect(rowKeys()).not.toContain('lines:gst-state'));
          expect([...new Set(rates('cgst'))]).toEqual(['0']);
          expect([...new Set(rates('igst'))]).toEqual(['18']);
        });

        it('settles the reopened check without a rate change when staff keep the bill as printed, and asks again for a GSTIN it has not seen', async () => {
          const row = await openWith('36ABCDE1234F1Z1');
          await waitFor(() => expect(suggested(row)).toEqual([SAME_STATE]));
          fireEvent.click(acceptSuggested());
          await waitFor(() => expect(rowKeys()).not.toContain('lines:gst-rate'));
          const gstin = () => document.getElementById('distributor-gstin') as HTMLInputElement;
          const stateRow = () => table().querySelector<HTMLElement>('li[data-row-key="lines:gst-state"]');
          fireEvent.change(gstin(), { target: { value: '29ABCDE1234F1ZW' } });
          await waitFor(() => expect(stateRow()).not.toBeNull());
          fireEvent.click(within(stateRow()!).getByRole('button', { name: 'Keep as printed on the bill' }));
          await waitFor(() => expect(stateRow()).toBeNull());
          expect([...new Set(rates('cgst'))]).toEqual(['9']);
          expect([...new Set(rates('igst'))]).toEqual(['0']);
          expect(api.updatePharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
          fireEvent.change(gstin(), { target: { value: '27ABCDE1234F1Z0' } });
          await waitFor(() => expect(stateRow()).not.toBeNull());
          expect([...new Set(rates('cgst'))]).toEqual(['9']);
        });

        it('pre-picks nothing when the clinic details cannot be read', async () => {
          api.getClinicDetails.mockRejectedValue(new Error('offline'));
          await renderScan(withSupplier(SUPPLIER_GSTIN));
          await waitFor(() => expect(gstRow()).not.toBeNull());
          expect(suggested(gstRow())).toEqual([]);
        });

        const savedSupplierIn = (gstNumber: string) => api.get.mockImplementation(async (url: string) =>
          (url === '/pharmacy/purchase-invoices/suppliers' ? [{ id: 's1', name: tenLineExtract.draft.distributorName, gstNumber }] : []));
        const supplierRow = () => table().querySelector<HTMLElement>('li[data-row-key="header:supplier"]')!;

        it('leaves the tax out of Accept N suggested while a saved supplier in another state can replace the scanned GSTIN, then follows the saved supplier', async () => {
          savedSupplierIn('29ABCDE1234F1ZW');
          const row = await openWith('36ABCDE1234F1Z1');
          await waitFor(() => expect(supplierRow()).not.toBeNull());
          expect(suggested(row)).toEqual([]);
          expect(row).not.toHaveTextContent('clinic GSTIN');
          fireEvent.click(acceptSuggested());
          await waitFor(() => expect(rowKeys().some(key => key?.startsWith('lines:packUnitType'))).toBe(false));
          expect(rowKeys()).toContain('lines:gst-rate');
          expect([...new Set(rates('cgst'))]).toEqual(['0']);
          expect([...new Set(rates('igst'))]).toEqual(['0']);
          expectPostingBlocked();
          fireEvent.click(within(supplierRow()).getByRole('button', { name: /^Use saved supplier/ }));
          await waitFor(() => expect(supplierRow()).toBeNull());
          expect((document.getElementById('distributor-gstin') as HTMLInputElement).value).toBe('29ABCDE1234F1ZW');
          await waitFor(() => expect(suggested(gstRow())).toEqual([OTHER_STATE]));
          expect(gstRow()).toHaveTextContent('Supplier GSTIN state 29, clinic GSTIN state 36');
          expect([...new Set(rates('cgst'))]).toEqual(['0']);
          expect([...new Set(rates('igst'))]).toEqual(['0']);
          fireEvent.click(acceptSuggested());
          await waitFor(() => expect(rowKeys()).not.toContain('lines:gst-rate'));
          expect([...new Set(rates('cgst'))]).toEqual(['0']);
          expect([...new Set(rates('sgst'))]).toEqual(['0']);
          expect([...new Set(rates('igst'))]).toEqual(['18']);
        });

        it('waits for the supplier GSTIN repair, then pre-picks the tax once the repair is applied', async () => {
          const row = await openWith('36ABCDE1234F1Z1', tenLineExtract);
          expect(suggested(row)).toEqual([]);
          fireEvent.click(acceptSuggested());
          await waitFor(() => expect(suggested(gstRow())).toEqual([SAME_STATE]));
          expect([...new Set(rates('cgst'))]).toEqual(['0']);
        });
      });

      it('applies the split to line rates only when the chip is clicked, raises no printed-split row and never refuses Confirm', async () => {
        const row = await openIt();
        fireEvent.click(within(row).getByRole('button', { name: SAME_STATE }));
        await waitFor(() => expect(rowKeys()).not.toContain('lines:gst-rate'));
        expect([...new Set(rates('cgst'))]).toEqual(['9']);
        expect([...new Set(rates('sgst'))]).toEqual(['9']);
        expect([...new Set(rates('igst'))]).toEqual(['0']);
        expect(table()).not.toHaveTextContent(/CGST\/SGST on the bill|Printed CGST/);
        expect(document.getElementById('purchase-posting-guidance')).not.toHaveTextContent(/Printed/);
        expect(api.updatePharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
        expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
      });

      it('applies IGST when that chip is clicked', async () => {
        const row = await openIt();
        fireEvent.click(within(row).getByRole('button', { name: OTHER_STATE }));
        await waitFor(() => expect(rowKeys()).not.toContain('lines:gst-rate'));
        expect([...new Set(rates('igst'))]).toEqual(['18']);
        expect([...new Set(rates('cgst'))]).toEqual(['0']);
      });
    });

    it('sends the corrected One-line bill in one draft, one review and one stock request', async () => {
      await renderScan(oneLineExtract);
      fireEvent.click(screen.getByRole('button', { name: 'Accept 1 suggested' }));
      await waitFor(() => expect(rowKeys()).not.toContain('lines:packUnitType:scan:Bottle'));
      fireEvent.click(within(rowOf('Bill · Payment')).getByRole('button', { name: /^Credit, due/ }));
      await waitFor(() => expect(rowKeys()).not.toContain('header:payment'));
      const input = await waitFor(() => within(rowOf('Bill · Drug licence no.')).getByRole('textbox'));
      fireEvent.change(input, { target: { value: '20B&21B:TS/MDL/2023-100648' } });
      fireEvent.keyDown(input, { key: 'Enter' });
      await waitFor(() => expect(rowKeys()).not.toContain('header:distributorDlNo'));
      await waitFor(() => expect(rowKeys()).not.toContain('catalogue:pending'));
      const created = { id: 'ready-0', name: 'EUCERIN ANTI-PIGMENT DUAL SERUM 30', manufacturerName: '', packSizeLabel: '30ML', productKind: 'COSMETIC', type: 'cosmetic', price: 3780 };
      api.confirmPharmacyPurchaseMaster.mockResolvedValue({ action: 'CREATE_NEW', drug: created, linePatch: { productName: created.name } } as any);
      api.suggestPharmacyPurchaseMasterMatches.mockReset().mockImplementation(async ({ items }: any) => ({ matches: items.map((item: any, lineIndex: number) => ({ lineIndex, ocr: item, candidates: [], recommendedAction: 'REVIEW_MATCHES', catalogueResolution: { state: 'ready', product: { id: `ready-${lineIndex}`, name: item.productName, packSizeLabel: item.packSize, manufacturerName: item.manufacturer, price: 0 } } })) }));
      const row = rowOf('New products');
      fireEvent.click(within(row).getByRole('button', { name: 'Cosmetic / skin care' }));
      fireEvent.click(within(row).getByRole('button', { name: 'Create 1 product' }));
      const confirm = await reviewConfirmation();
      api.reviewPharmacyPurchaseInvoice.mockResolvedValue({ ...draftInvoice, status: 'REVIEWED' });
      api.commitPharmacyPurchaseInvoiceStock.mockResolvedValue({ ...draftInvoice, status: 'STOCK_COMMITTED', stockCommittedAt: '2026-11-03T00:00:00Z', stockCommitReference: 'ONE-LINE-1' });
      fireEvent.click(confirm);
      await waitFor(() => expect(api.commitPharmacyPurchaseInvoiceStock).toHaveBeenCalled());
      const { items, ...header } = oneLineExtract.draft;
      const [line] = items as Record<string, unknown>[];
      const { ocrFlags: _headerFlags, sourceDocumentId, eWayBillNo, casesTransport, lrNo, salesmanName, salesmanContact, urcCode, handwrittenNotes, totalGst: _gst, ...kept } = header as Record<string, unknown>;
      expect(api.createPharmacyPurchaseInvoiceDraft).toHaveBeenCalledTimes(1);
      expect(api.createPharmacyPurchaseInvoiceDraft.mock.calls[0][0]).toEqual({
        ...kept, totalGst: 4612.98, distributorDlNo: '20B&21B:TS/MDL/2023-100648', billType: 'CREDIT',
        goodsReceivedDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), dueDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
        ocrFlags: [], sourceDocumentIds: [],
        items: [{ ...line, packUnitType: 'Bottle', ocrFlags: [] }],
      });
      expect(api.reviewPharmacyPurchaseInvoice).toHaveBeenCalledTimes(1);
      expect(api.commitPharmacyPurchaseInvoiceStock).toHaveBeenCalledTimes(1);
      expect(api.updatePharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
    });

    it('goes to the new products row from the main button when only new products remain', async () => {
      await renderScan(oneLineExtract);
      fireEvent.click(screen.getByRole('button', { name: 'Accept 1 suggested' }));
      await waitFor(() => expect(rowKeys()).not.toContain('lines:packUnitType:scan:Bottle'));
      fireEvent.click(within(rowOf('Bill · Payment')).getByRole('button', { name: /^Credit, due/ }));
      await waitFor(() => expect(rowKeys()).not.toContain('header:payment'));
      const input = await waitFor(() => within(rowOf('Bill · Drug licence no.')).getByRole('textbox'));
      fireEvent.change(input, { target: { value: '20B&21B:TS/MDL/2023-100648' } });
      fireEvent.keyDown(input, { key: 'Enter' });
      await waitFor(() => expect(rowKeys()).not.toContain('header:distributorDlNo'));
      await waitFor(() => expect(rowKeys()).not.toContain('catalogue:pending'));
      const main = document.querySelector<HTMLElement>('[data-purchase-next-step]')!;
      await waitFor(() => expect(main).toHaveAccessibleName('Next check · 1 left'));
      await waitFor(() => expect(main).not.toHaveAttribute('aria-disabled'), { timeout: 3_000 });
      (document.activeElement as HTMLElement | null)?.blur();
      fireEvent.click(main);
      const row = rowOf('New products');
      expect(row).toContainElement(document.activeElement as HTMLElement);
      expect(document.activeElement).not.toBe(document.getElementById('purchase-review-checklist'));
      expect(within(row).getByRole('button', { name: 'Cosmetic / skin care' })).toBeInTheDocument();
    });

    it('creates the new product from the row with the chosen kind and writes no stock', async () => {
      await renderScan(oneLineExtract);
      api.confirmPharmacyPurchaseMaster.mockResolvedValue({ action: 'CREATE_NEW', drug: { id: 'drug-new', name: 'EUCERIN ANTI-PIGMENT DUAL SERUM 30', productKind: 'COSMETIC' }, linePatch: { productName: 'EUCERIN ANTI-PIGMENT DUAL SERUM 30' } } as any);
      const row = rowOf('New products');
      fireEvent.click(within(row).getByRole('button', { name: 'Cosmetic / skin care' }));
      fireEvent.click(within(row).getByRole('button', { name: 'Create 1 product' }));
      await waitFor(() => expect(api.confirmPharmacyPurchaseMaster).toHaveBeenCalledTimes(1));
      expect(api.confirmPharmacyPurchaseMaster).toHaveBeenCalledWith(expect.objectContaining({ action: 'CREATE_NEW', catalog: expect.objectContaining({ productKind: 'COSMETIC' }), item: expect.objectContaining({ productName: 'EUCERIN ANTI-PIGMENT DUAL SERUM 30' }) }));
      expect(api.updatePharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
      expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
    });
  });

  describe('a bill typed in by hand', () => {
    it('opens All bill details and lists each line with empty fields as one row, never one row per field', async () => {
      render(<PurchaseInvoiceWorkbench />);
      fireEvent.click(screen.getByRole('link', { name: 'Type instead' }));
      expect((document.getElementById('purchase-all-details') as HTMLDetailsElement).open).toBe(true);
      fireEvent.change(screen.getByLabelText('Product'), { target: { value: 'Cetrizine 10 mg' } });
      fireEvent.click(screen.getByRole('button', { name: /Add Line/ }));
      fireEvent.change(screen.getAllByLabelText('Product')[1], { target: { value: 'Azithral 500' } });
      const lineRows = () => Array.from(table().querySelectorAll('li[data-row-key]')).map(item => item.textContent).filter(text => /^Line \d/.test(text || ''));
      await waitFor(() => expect(lineRows()).toHaveLength(2));
      expect(lineRows()[0]).toMatch(/^Line 1 · \d+ fields empty: /);
      expect(lineRows()[1]).toMatch(/^Line 2 · \d+ fields empty: /);
      expect(within(table()).getByRole('button', { name: /^Go to line 1 / })).toBeEnabled();
      expect(within(table()).getByRole('button', { name: /^Go to line 2 / })).toBeEnabled();
      expectPostingBlocked();
      expect(api.createPharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
    });
  });
});
