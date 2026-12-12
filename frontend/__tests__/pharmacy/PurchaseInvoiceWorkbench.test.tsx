import React from 'react';
import { render, screen, fireEvent, waitFor, act, within, configure, cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PurchaseInvoiceWorkbench } from '@/components/pharmacy/PurchaseInvoiceWorkbench';
import { apiClient } from '@/lib/api';

configure({ asyncUtilTimeout: 10_000 });
jest.setTimeout(30_000);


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
  distributorGstin: '36ABCDE1234F1Z1',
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

function openMoreOptions() {
  const details = screen.getByText('More options').closest('details') as HTMLDetailsElement;
  if (!details.open) fireEvent.click(details.querySelector('summary')!);
  return details;
}

function processCurrentInvoice() {
  openMoreOptions();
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

const nextStepButton = () => document.querySelector<HTMLElement>('[data-purchase-next-step]');

/** Presses every Verify the table allows: the reviewer's confirmation that each row matches the bill. */
function verifyAllRows() {
  for (let pressed = 0; pressed < 80; pressed++) {
    const verify = screen.queryAllByRole('button', { name: /^Verify (header|line \d+)$/ }).find(button => !button.hasAttribute('disabled'));
    if (!verify) return;
    fireEvent.click(verify);
  }
}

/** Waits for the product check to land, verifies every row it can, and returns once the bar shows the final action. */
async function walkToFinal() {
  await waitFor(() => {
    verifyAllRows();
    expect(nextStepButton()).toHaveAttribute('data-purchase-next-step', 'final');
  });
}

async function settle() {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 400)); });
}

async function expectFinalBlocked() {
  await settle();
  verifyAllRows();
  await settle();
  const step = nextStepButton();
  if (step?.dataset.purchaseNextStep === 'final') expect(step).toBeDisabled();
  else expect(step).toHaveAttribute('data-purchase-next-step', expect.stringMatching(/^(next-row|check-totals)$/));
}

function expectPostingBlocked() {
  const step = nextStepButton();
  if (step?.dataset.purchaseNextStep === 'final') expect(step).toBeDisabled();
  else expect(step).toHaveAttribute('data-purchase-next-step', expect.stringMatching(/^(next-row|check-totals)$/));
}

const ready = async (name: RegExp) => {
  await waitFor(() => {
    verifyAllRows();
    expect(screen.getByRole('button', { name })).toBeInTheDocument();
  });
  await waitFor(() => {
    expect(screen.getByRole('button', { name })).toBeEnabled();
    expect(screen.getByRole('button', { name })).not.toHaveAttribute('aria-disabled');
  });
  return screen.getByRole('button', { name });
};

const reviewConfirmation = () => ready(/Confirm reviewed values & add stock|Confirm & post bill/);

const reviewOnlyConfirmation = () => ready(/^(Mark Reviewed|Confirm reviewed values & mark reviewed)$/);

const headerRow = () => screen.getByRole('group', { name: 'Bill header' });
const totalsRow = () => screen.getByRole('group', { name: 'Totals' });
const lineRow = (n = 1) => screen.getByRole('group', { name: new RegExp(`^Line ${n} ·`) });
const findLineRow = (n = 1) => screen.findByRole('group', { name: new RegExp(`^Line ${n} ·`) });
const verifyOf = (row: HTMLElement) => within(row).queryByRole('button', { name: /^Verify (header|line \d+)$/ });
const rowsLeft = () => screen.queryAllByRole('group').filter(row => row.dataset.reviewRow && row.dataset.reviewRow !== 'totals' && row.dataset.status === 'open').length;
const bar = () => screen.getByRole('region', { name: 'Invoice actions' });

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
    expect(nextStepButton()).toHaveTextContent('Next to verify · 2 left');
    expect(screen.getByRole('button', { name: 'Previous' })).toBeVisible();
    fireEvent.change(screen.getByLabelText('Batch'), { target: { value: 'LOCAL-CORRECTION' } });
    api.updatePharmacyPurchaseInvoiceDraft.mockRejectedValueOnce(new Error('Invoice changed while editing'));
    await reviewConfirmation();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm reviewed values & add stock' }));
    await screen.findByText('Invoice changed while editing');
    expect(screen.getByLabelText('Batch')).toHaveValue('LOCAL-CORRECTION');
    expect(screen.getByRole('button', { name: 'Confirm reviewed values & add stock' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Previous' })).not.toBeInTheDocument();
    expect(screen.queryAllByRole('button', { name: /^Verify / })).toHaveLength(0);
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
    expect(screen.getByLabelText('Batch')).toHaveAttribute('readonly');
    expect(screen.queryByRole('button', { name: 'Save draft' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add stock' })).not.toBeInTheDocument();
    expect(nextStepButton()).toBeNull();
    expect(screen.queryByRole('button', { name: 'Previous' })).not.toBeInTheDocument();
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
    expect(await within(await findLineRow()).findByText('Saved product is missing details')).toBeVisible();
    expect(verifyOf(lineRow())).toBeDisabled();
    fireEvent.click(within(lineRow()).getByRole('button', { name: 'Complete details' }));
    const form = await screen.findByRole('region', { name: 'Edit saved product details' });
    await waitFor(() => expect(within(form).getByLabelText('Composition (required)')).toHaveFocus());
    expect(screen.queryByRole('checkbox', { name: /I verified the invoice/ })).not.toBeInTheDocument();
    expect(api.reviewPharmacyPurchaseInvoice).not.toHaveBeenCalled();
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
  });

  it('retains product entries after PATCH failure and blocks approval', async () => {
    mockPurchaseAccess = { ...mockPurchaseAccess, catalogDetails: true, editProduct: true } as typeof mockPurchaseAccess;
    api.suggestPharmacyPurchaseMasterMatches.mockResolvedValue(cosgloMatches());
    api.patch.mockRejectedValue(new Error('Connection lost'));
    renderSavedInvoice(cosgloInvoice);
    fireEvent.click(await screen.findByRole('button', { name: 'Complete details' }));
    const form = screen.getByRole('region', { name: 'Edit saved product details' });
    fireEvent.change(within(form).getByLabelText('Product kind'), { target: { value: 'COSMETIC' } });
    fireEvent.change(within(form).getByLabelText('Category (required)'), { target: { value: 'Verified skin care' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save details and recheck invoice' }));
    await screen.findByText(/Product details could not be saved. Your entries are still here/);
    expect(within(form).getByLabelText('Category (required)')).toHaveValue('Verified skin care');
    expect(screen.queryByRole('checkbox', { name: /I verified the invoice/ })).not.toBeInTheDocument();
    expect(verifyOf(lineRow())).toBeDisabled();
  });

  it('rechecks every shared product line and retries a failed check without PATCH or stock writes', async () => {
    mockPurchaseAccess = { ...mockPurchaseAccess, catalogDetails: true, editProduct: true } as typeof mockPurchaseAccess;
    let saved = false, checkFails = true;
    api.suggestPharmacyPurchaseMasterMatches.mockImplementation(async () => { if (saved && checkFails) throw new Error('Offline'); const response = cosgloMatches(saved ? 'ready' : 'incomplete', 2); if (saved) response.matches.forEach(match => { match.catalogueResolution.product = { ...cosglo, productKind: 'COSMETIC', type: 'cosmetic', category: 'Cosmetic', catalogIssues: [] }; }); return response; });
    api.patch.mockImplementation(async () => { saved = true; return { ...cosglo, productKind: 'COSMETIC', type: 'cosmetic', category: 'Cosmetic', catalogIssues: [] }; });
    renderSavedInvoice({ ...cosgloInvoice, items: [cosgloInvoice.items[0], { ...cosgloInvoice.items[0], id: 'line-2', lineNumber: 2 }] });
    fireEvent.click((await screen.findAllByRole('button', { name: 'Complete details' }))[0]);
    const form = screen.getAllByRole('region', { name: 'Edit saved product details' })[0];
    fireEvent.change(within(form).getByLabelText('Product kind'), { target: { value: 'COSMETIC' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save details and recheck invoice' }));
    await screen.findByText('Product details saved. Invoice check could not finish. Retry the check without saving again.');
    expect(api.suggestPharmacyPurchaseMasterMatches).toHaveBeenLastCalledWith({ items: expect.arrayContaining([expect.objectContaining({ productName: 'Cosglo New Cream' }), expect.objectContaining({ productName: 'Cosglo New Cream' })]), supplierGstin: '36ABCDE1234F1Z1' });
    checkFails = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry product check' }));
    await waitFor(() => expect(screen.queryAllByText('Saved product is missing details')).toHaveLength(0));
    expect(screen.queryByRole('button', { name: 'Retry product check' })).not.toBeInTheDocument();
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
    expect(await within(await findLineRow()).findByText('Saved product is missing details')).toBeVisible();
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
    expect(await within(await findLineRow()).findByText('Saved product is missing details')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Copy handoff details' })).toBeEnabled();
    expect(api.patch).not.toHaveBeenCalled();
  });

  it('keeps a complete suggestion without exact metadata unchecked', async () => {
    api.suggestPharmacyPurchaseMasterMatches.mockResolvedValue({ matches: [{ lineIndex: 0, ocr: {}, candidates: [{ drug: { ...cosglo, catalogIssues: [] }, score: 99 }], matchLabel: 'Same product', recommendedAction: 'MATCH_EXISTING' }] });
    renderSavedInvoice(cosgloInvoice);
    expect(await within(await findLineRow()).findByText('Same product: Cosglo New Cream · 30 Gm · Oaknet')).toBeVisible();
    expect(screen.queryByRole('checkbox', { name: /I verified the invoice/ })).not.toBeInTheDocument();
    expect(within(lineRow()).queryByText(/^In inventory/)).not.toBeInTheDocument();
    expect(verifyOf(lineRow())).toBeDisabled();
    expectPostingBlocked();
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
    const product = screen.getByLabelText('Product');
    await user.click(product);
    await user.keyboard('A');
    await waitFor(() => expect(api.suggestPharmacyPurchaseMasterMatches).toHaveBeenCalledTimes(checksBefore + 1));
    expectPostingBlocked();
    expect(product).toBeEnabled();
    expect(product).not.toHaveAttribute('readonly');
    expect(product).toHaveFocus();
    await user.keyboard('bc');
    expect(product).toHaveValue('Cosglo New CreamAbc');
    expect(product).toHaveFocus();
    await user.tab();
    expect(screen.getByLabelText('Batch')).toHaveFocus();
    await user.keyboard('Z');
    expect(screen.getByLabelText('Batch')).toHaveValue('Z');
    await user.click(screen.getByLabelText('Pack Size'));
    await user.keyboard('{Control>}a{/Control}Y');
    expect(screen.getByLabelText('Pack Size')).toHaveValue('Y');
    expect(screen.getByLabelText('Goods Received')).not.toHaveAttribute('readonly');
    // Each pause in typing longer than the check's debounce starts another check, so how many run depends on how fast
    // the keys land. What matters is that the last check is for the values on screen.
    await waitFor(() => expect(api.suggestPharmacyPurchaseMasterMatches).toHaveBeenLastCalledWith(expect.objectContaining({
      items: [expect.objectContaining({ productName: 'Cosglo New CreamAbc', batchNumber: 'Z', packSize: 'Y' })],
    })));
    await act(async () => { releases.splice(0).forEach(release => release()); });
    await reviewConfirmation();
    expect(product).toHaveValue('Cosglo New CreamAbc');
    expect(api.createPharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
    expect(api.updatePharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
  }, 20000);

  it('keeps the product kind choice usable while the automatic product check runs', async () => {
    mockPurchaseAccess = { ...mockPurchaseAccess, catalogDetails: true } as typeof mockPurchaseAccess;
    api.suggestPharmacyPurchaseMasterMatches.mockResolvedValue(cosgloMatches('missing'));
    renderSavedInvoice(cosgloInvoice);
    await editSelectedInvoice();
    expect(await within(await findLineRow()).findByText('Not in inventory')).toBeVisible();
    const checkWith = api.suggestPharmacyPurchaseMasterMatches.getMockImplementation()!;
    const releases: Array<() => void> = [];
    api.suggestPharmacyPurchaseMasterMatches.mockImplementation((request: any) => new Promise(resolve => { releases.push(() => resolve(checkWith(request))); }));
    const checksBefore = api.suggestPharmacyPurchaseMasterMatches.mock.calls.length;
    const user = userEvent.setup();
    await user.click(within(lineRow()).getAllByRole('button', { name: 'Create new item' })[0]);
    const kind = within(await screen.findByRole('region', { name: 'New product details' })).getByLabelText('Product kind');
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
    expect(await within(await findLineRow()).findByText('Saved product is missing details')).toBeVisible();
    await act(async () => { rejectOld(new Error('Old request failed')); });
    expect(screen.queryByText('Invoice products could not be checked. Retry the check before final review.')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry product check' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Product')).toHaveValue('Cosglo corrected name');
  });

  it('keeps every typed field enabled while the automatic product check runs, so typing is not cut off after one letter', async () => {
    api.suggestPharmacyPurchaseMasterMatches.mockImplementation(() => new Promise(() => {}));
    renderSavedInvoice(draftInvoice);
    await waitFor(() => expect(api.suggestPharmacyPurchaseMasterMatches).toHaveBeenCalledTimes(1));
    const typed = ['Product', 'Pack Size', 'Stock unit', 'Batch', 'Paid Qty', 'Rate', 'MRP', 'Distributor', 'GSTIN', 'Invoice No.'];
    const editable = () => { for (const label of typed) { const cell = screen.getByLabelText(label); expect(cell).toBeEnabled(); expect(cell).not.toHaveAttribute('readonly'); } };
    editable();
    fireEvent.change(screen.getByLabelText('Stock unit'), { target: { value: 'Tube' } });
    await waitFor(() => expect(api.suggestPharmacyPurchaseMasterMatches).toHaveBeenCalledTimes(2));
    editable();
    expect(screen.getByLabelText('Stock unit')).toHaveValue('Tube');
    expectPostingBlocked();
  });

  it('lets staff pick the stock unit from a list and lets the row be verified only once a real unit is chosen', async () => {
    const flagged = { ...draftInvoice, status: 'OCR_REVIEW_REQUIRED', unresolvedOcrFlags: 1,
      items: [{ ...draftInvoice.items[0], packUnitType: '', ocrFlags: ['missing_packUnitType'] }] };
    renderSavedInvoice(flagged);
    const unit = await screen.findByRole('combobox', { name: 'Stock unit' });
    expect(within(unit).getAllByRole('option').map(option => option.textContent)).toEqual(expect.arrayContaining(['Strip', 'Bottle', 'Tube']));
    expect(unit).toHaveValue('');
    expect(unit).toBeInvalid();
    await waitFor(() => expect(within(lineRow()).getByText(/^In inventory/)).toBeVisible());
    expect(verifyOf(lineRow())).toBeDisabled();
    fireEvent.change(unit, { target: { value: 'Bottle' } });
    expect(unit).toHaveValue('Bottle');
    expect(verifyOf(lineRow())).toBeEnabled();
    fireEvent.click(verifyOf(lineRow())!);
    expect(lineRow()).toHaveAttribute('data-status', 'verified');
    expect(unit).toBeValid();
  });

  it.each([['STRIPS', 'Strip'], ['bottles', 'Bottle'], ['Tablet', 'Piece']])('shows the unit read from the invoice as %p already selected as %p', async (read, shown) => {
    renderSavedInvoice({ ...draftInvoice, items: [{ ...draftInvoice.items[0], packUnitType: read }] });
    expect(await screen.findByRole('combobox', { name: 'Stock unit' })).toHaveValue(shown);
  });

  it('shows a unit read from the invoice that is not a stock unit as needing correction, never as verified', async () => {
    renderSavedInvoice({ ...draftInvoice, status: 'OCR_REVIEW_REQUIRED', unresolvedOcrFlags: 1,
      items: [{ ...draftInvoice.items[0], packUnitType: 'b', ocrFlags: ['uncertain_packUnitType'] }] });
    const unit = await screen.findByRole('combobox', { name: 'Stock unit' });
    expect(unit).toBeInvalid();
    await waitFor(() => expect(within(lineRow()).getByText(/^In inventory/)).toBeVisible());
    expect(verifyOf(lineRow())).toBeDisabled();
    fireEvent.change(unit, { target: { value: 'Tube' } });
    expect(verifyOf(lineRow())).toBeEnabled();
    fireEvent.click(verifyOf(lineRow())!);
    expect(unit).toBeValid();
  });

  it('lets staff go back to no unit after choosing one, and a blank unit needs correction', async () => {
    const user = userEvent.setup();
    renderSavedInvoice({ ...draftInvoice, status: 'OCR_REVIEW_REQUIRED', unresolvedOcrFlags: 1,
      items: [{ ...draftInvoice.items[0], packUnitType: '', ocrFlags: ['missing_packUnitType'] }] });
    const unit = await screen.findByRole('combobox', { name: 'Stock unit' });
    await waitFor(() => expect(within(lineRow()).getByText(/^In inventory/)).toBeVisible());
    unit.focus();
    await user.selectOptions(unit, 'Tube');
    expect(unit).toHaveValue('Tube');
    expect(verifyOf(lineRow())).toBeEnabled();
    await user.keyboard('{Escape}');
    expect(unit).toHaveValue('');
    expect(unit).toBeInvalid();
    expect(verifyOf(lineRow())).toBeDisabled();
  });

  it.each([['ML', 'ML'], ['b', 'b'], ['syrup', 'Bottle'], ['STRIPS', 'Strip']])('shows the stored unit %p of a stock-added bill read-only as %p', async (stored, shown) => {
    renderSavedInvoice({ ...draftInvoice, status: 'STOCK_COMMITTED', stockCommittedAt: '2026-11-03T00:00:00Z', items: [{ ...draftInvoice.items[0], packUnitType: stored }] });
    await screen.findByRole('status', { name: 'Stock status' });
    const unit = screen.getByLabelText('Stock unit');
    expect(unit).toBeDisabled();
    expect(screen.queryByRole('button', { name: /^Verify / })).not.toBeInTheDocument();
    expect(unit).toHaveValue(shown);
    expect(unit.tagName === 'SELECT' ? (unit as HTMLSelectElement).selectedOptions[0].textContent : (unit as HTMLInputElement).value).toBe(shown);
  });

  it('offers the stock unit correction once when a saved bill has an unusable unit', async () => {
    renderSavedInvoice({ ...draftInvoice, status: 'RECONCILIATION_FAILED',
      reconciliationIssues: ['Line 1: packUnitType must be a stock unit: Strip, Bottle, Tube, Vial, Ampoule, Syringe, Box, Pack, Kit, Piece'],
      items: [{ ...draftInvoice.items[0], packUnitType: 'Jar' }] });
    await editSelectedInvoice();
    expect(within(lineRow()).getAllByRole('button', { name: '→ Strip' })).toHaveLength(1);
    expect(screen.getByLabelText('Stock unit')).toHaveValue('Jar');
    fireEvent.click(await screen.findByRole('button', { name: 'Correct line 1 stock unit' }));
    await waitFor(() => expect(screen.getByLabelText('Stock unit')).toHaveFocus());
  });

  it('opens a scanned bill with the stock unit the scan judged most likely offered, not applied until staff pick it', async () => {
    const invoice = { ...draftInvoice, status: 'OCR_REVIEW_REQUIRED', unresolvedOcrFlags: 1,
      items: [{ ...draftInvoice.items[0], productName: 'Zeta', packSize: '120 ML', packUnitType: '', likelyPackUnitType: 'Bottle', ocrFlags: ['missing_packUnitType'] }] };
    api.getPharmacyPurchaseInvoices.mockResolvedValue({ data: [invoice] });
    renderSavedInvoice(invoice);
    await editSelectedInvoice();
    const offer = await within(lineRow()).findByRole('button', { name: '→ Bottle' });
    expect(screen.getByLabelText('Stock unit')).toHaveValue('');
    fireEvent.click(offer);
    expect(screen.getByLabelText('Stock unit')).toHaveValue('Bottle');
    expect(within(lineRow()).queryByRole('button', { name: '→ Bottle' })).not.toBeInTheDocument();
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
    expect(api.updatePharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
  });

  it('drops the offered scanned stock unit once staff change the pack it was judged from', async () => {
    const invoice = { ...draftInvoice, status: 'OCR_REVIEW_REQUIRED', unresolvedOcrFlags: 1,
      items: [{ ...draftInvoice.items[0], productName: 'Zeta', packSize: '120 ML', packUnitType: '', likelyPackUnitType: 'Bottle', ocrFlags: ['missing_packUnitType'] }] };
    api.getPharmacyPurchaseInvoices.mockResolvedValue({ data: [invoice] });
    renderSavedInvoice(invoice);
    await editSelectedInvoice();
    expect(await within(lineRow()).findByRole('button', { name: '→ Bottle' })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Pack Size'), { target: { value: '1 Jar' } });
    await waitFor(() => expect(within(lineRow()).queryByRole('button', { name: '→ Bottle' })).not.toBeInTheDocument());
    expect(screen.getByLabelText('Stock unit')).toHaveValue('');
  });

  it('ignores a stale product save after switching invoices without changing notice or focus', async () => {
    mockPurchaseAccess = { ...mockPurchaseAccess, catalogDetails: true, editProduct: true } as typeof mockPurchaseAccess;
    let finishSave!: (product: unknown) => void;
    api.patch.mockImplementation(() => new Promise(resolve => { finishSave = resolve; }));
    api.suggestPharmacyPurchaseMasterMatches.mockResolvedValue(cosgloMatches());
    const view = renderSavedInvoice(cosgloInvoice);
    fireEvent.click(await screen.findByRole('button', { name: 'Complete details' }));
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
    expect(screen.getByRole('button', { name: 'Confirm reviewed values & add stock' })).toBeDisabled();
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
    fireEvent.click(await screen.findByRole('button', { name: 'Complete details' }));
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
    expect(await within(await findLineRow()).findByText('Saved product is missing details')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Copy handoff details' }));
    await waitFor(() => expect(writeText).toHaveBeenCalled());
    expect(writeText.mock.calls[0][0]).toContain('product-edit permission');
    expect(writeText.mock.calls[0][0]).not.toContain('/dashboard/inventory');
    expect(writeText.mock.calls[0][0]).not.toContain('open this link');
  });

  it('removes verified OCR warnings from the scan summary and keeps them cleared after restoring intake', async () => {
    const extraction = { fileName: 'approval.pdf', flags: ['uncertain_bill_type'] };
    (global.fetch as jest.Mock).mockResolvedValue({ ok: true, json: async () => ({
      draft: { ...draftInvoice, invoiceDate: '2026-05-01', goodsReceivedDate: '2026-05-02', ocrFlags: extraction.flags }, extraction,
    }) });
    const view = render(<PurchaseInvoiceWorkbench />);
    fireEvent.change(screen.getByLabelText('Upload invoice PDF or image'), { target: { files: [new File(['test'], 'approval.pdf', { type: 'application/pdf' })] } });
    fireEvent.click(screen.getByRole('button', { name: 'Scan bill' }));
    await screen.findByDisplayValue('APX-001');
    expect(screen.getByText('Check bill type.', { selector: '[data-slot=badge]' })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Bill Type'), { target: { value: 'CASH' } });
    expect(screen.getByText('Check bill type.', { selector: '[data-slot=badge]' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Verify header' }));
    expect(screen.queryByText('Check bill type.', { selector: '[data-slot=badge]' })).not.toBeInTheDocument();
    const recovered = JSON.parse(sessionStorage.getItem('purchase-intake:branch-1:user-1:new')!);
    expect(recovered.ocrSummary.flags).toEqual(['uncertain_bill_type']);
    view.unmount();
    render(<PurchaseInvoiceWorkbench />);
    await screen.findByDisplayValue('APX-001');
    expect(screen.queryByText('Check bill type.', { selector: '[data-slot=badge]' })).not.toBeInTheDocument();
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

  it('keeps the table read-only while the saved-version comparison loads, so no local edit or removal can be discarded behind it', async () => {
    renderSavedInvoice({...draftInvoice,items:[...draftInvoice.items,{...draftInvoice.items[0],id:'line-2',lineNumber:2}]}); await editSelectedInvoice();
    api.updatePharmacyPurchaseInvoiceDraft.mockRejectedValueOnce(Object.assign(new Error('Invoice changed'),{status:409,body:{code:'PURCHASE_STALE_REVISION'}}));
    saveCurrentInvoice();
    await screen.findAllByRole('button',{name:'Compare with saved version'});
    let resolve!: (value: unknown)=>void;
    api.getPharmacyPurchaseInvoiceById.mockImplementationOnce(()=>new Promise(r=>{resolve=r;}));
    fireEvent.click(screen.getAllByRole('button',{name:'Compare with saved version'})[0]);
    expect(screen.getByLabelText('Notes')).toHaveAttribute('readonly');
    expect(screen.queryByRole('button',{name:'Remove line 2'})).not.toBeInTheDocument();
    expect(screen.queryAllByRole('button',{name:/^Verify /})).toHaveLength(0);
    await act(async()=>resolve({...draftInvoice,updatedAt:'2026-10-19T00:00:00Z'}));
    expect(await screen.findByRole('button',{name:'Use saved values'})).toBeInTheDocument();
    expect(screen.getAllByLabelText('Product')).toHaveLength(2);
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
    const guidance = document.getElementById('purchase-posting-guidance')!;
    expect(guidance).toHaveTextContent('0 of 2 rows verified · totals agree');
    expect(guidance).not.toHaveClass('truncate', 'text-ellipsis');
    expect(guidance).not.toHaveAttribute('title');
    expect(totalsRow()).toHaveAttribute('data-status', 'agree');
    expect(within(totalsRow()).getByRole('status')).toHaveTextContent('Totals agree with the bill');
    expect(within(totalsRow()).getAllByText('✓ lines agree')).toHaveLength(4);
    await walkToFinal();
    expect(document.getElementById('purchase-posting-guidance')).toHaveTextContent('2 of 2 rows verified · totals agree');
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
    else if(action==='remove') fireEvent.click(screen.getByRole('button',{name:'Remove line 1'}));
    else fireEvent.click(await screen.findByRole('button',{name:'Fix products on this invoice'}));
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
    expect(screen.getByLabelText('Distributor')).not.toBeVisible();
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
    expect(lineRow()).toHaveAttribute('data-status', 'open');
    fireEvent.change(screen.getByLabelText('Reported Net payable'), { target: { value: '130' } });
    await waitFor(() => { verifyAllRows(); expect(nextStepButton()).toHaveAttribute('data-purchase-next-step', 'check-totals'); });
    expect(nextStepButton()).toHaveTextContent('Check totals');
    expect(totalsRow()).toHaveAttribute('data-status', 'differ');
    expect(within(totalsRow()).getByRole('status')).toHaveTextContent('Net payable');
    expect(screen.getByLabelText('Reported Net payable')).toHaveValue('130');
    expect(screen.getByLabelText('Batch')).toHaveValue('AZT2401');
    expect(screen.queryByRole('button', { name: /^Confirm reviewed values/ })).not.toBeInTheDocument();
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
    const gstCell = (n: number) => within(lineRow(n)).getByLabelText('GST %');
    const submitted = () => api.updatePharmacyPurchaseInvoiceDraft.mock.calls[0][1] as any;

    it('confirms without treating the unprinted CGST, SGST and IGST as printed 0', async () => {
      renderSavedInvoice(combinedGstBill);
      await editSelectedInvoice();
      expect(within(totalsRow()).getByRole('status')).toHaveTextContent('Totals agree with the bill');
      fireEvent.click(await reviewConfirmation());
      await waitFor(() => expect(api.updatePharmacyPurchaseInvoiceDraft).toHaveBeenCalled());
      expect(screen.queryByText(/Printed (?:CGST|SGST|IGST) differs/)).not.toBeInTheDocument();
      // The split stays unprinted (0) so a reopened draft does not treat a calculated split as printed.
      expect(api.updatePharmacyPurchaseInvoiceDraft).toHaveBeenCalledWith('pinv-1', expect.objectContaining({ totalCgst: 0, totalSgst: 0, totalIgst: 0, totalGst: 18 }));
    });

    it.each(['gst_amount_disagrees_with_rate', 'gst_rate_not_standard_slab'])('clears %s once staff correct the row rate and verify it', async (flag) => {
      renderSavedInvoice({ ...combinedGstBill, unresolvedOcrFlags: 1,
        items: [{ ...combinedGstBill.items[0], cgstPercent: 6, sgstPercent: 6, ocrFlags: [flag] }] });
      await editSelectedInvoice();
      fireEvent.change(gstCell(1), { target: { value: '9+9' } });
      fireEvent.click(await reviewConfirmation());
      await waitFor(() => expect(api.updatePharmacyPurchaseInvoiceDraft).toHaveBeenCalled());
      expect(submitted().items[0]).toMatchObject({ cgstPercent: 9, sgstPercent: 9 });
      expect(submitted().items[0].ocrFlags).not.toContain(flag);
    });

    describe('a row whose GST rate must be set before it can be verified', () => {
      // A free-only row has taxable 0, so every amount check passes at any rate.
      const freeRow = (flag: string) => ({ ...combinedGstBill.items[0], id: 'line-2', lineNumber: 2, productName: 'Azithral Free Pack', batchNumber: 'AZT2402',
        quantityPurchased: 0, freeQuantity: 5, taxableAmount: 0, cgstPercent: 0, sgstPercent: 0, gstAmount: 0, lineTotal: 0, ocrFlags: [flag] });
      const withFreeRow = (flag: string) => ({ ...combinedGstBill, unresolvedOcrFlags: 1, items: [combinedGstBill.items[0], freeRow(flag)] });
      const zeroTick = () => within(lineRow(2)).queryByRole('checkbox', { name: 'Line 2: this product is 0% GST' });

      it('does not clear a non-standard rate on a free-only row by verifying without a rate', async () => {
        renderSavedInvoice(withFreeRow('gst_rate_not_standard_slab'));
        await editSelectedInvoice();
        await waitFor(() => expect(within(lineRow(2)).getByText(/Line 2: The GST rate read from this product is not a standard GST rate, so it was left at 0%\./)).toBeVisible());
        expect(gstCell(2)).toHaveAttribute('aria-invalid', 'true');
        await expectFinalBlocked();
        expect(verifyOf(lineRow(2))).toBeDisabled();
        expect(lineRow(2)).toHaveAttribute('data-status', 'open');
        expect(api.updatePharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
      });

      it.each(['gst_rate_not_standard_slab', 'gst_rate_missing'])('clears %s once a standard rate is set', async (flag) => {
        renderSavedInvoice(withFreeRow(flag));
        await editSelectedInvoice();
        fireEvent.change(gstCell(2), { target: { value: '9+9' } });
        expect(zeroTick()).not.toBeInTheDocument();
        fireEvent.click(await reviewConfirmation());
        await waitFor(() => expect(api.updatePharmacyPurchaseInvoiceDraft).toHaveBeenCalled());
        expect(submitted().items[1]).toMatchObject({ cgstPercent: 9, sgstPercent: 9 });
        expect(submitted().items[1].ocrFlags).not.toContain(flag);
      });

      it('clears it at 0% only after staff tick that the product is 0% GST, and a rate edit undoes the tick', async () => {
        renderSavedInvoice(withFreeRow('gst_rate_not_standard_slab'));
        await editSelectedInvoice();
        expect(zeroTick()).not.toBeChecked();
        fireEvent.click(zeroTick()!);
        await waitFor(() => expect(verifyOf(lineRow(2))).toBeEnabled());
        fireEvent.change(gstCell(2), { target: { value: '5' } });
        expect(zeroTick()).not.toBeInTheDocument();
        fireEvent.change(gstCell(2), { target: { value: '0' } });
        expect(zeroTick()).not.toBeChecked();
        expect(verifyOf(lineRow(2))).toBeDisabled();
        fireEvent.click(zeroTick()!);
        fireEvent.click(await reviewConfirmation());
        await waitFor(() => expect(api.updatePharmacyPurchaseInvoiceDraft).toHaveBeenCalled());
        expect(submitted().items[1]).toMatchObject({ cgstPercent: 0, sgstPercent: 0, igstPercent: 0 });
        expect(submitted().items[1].ocrFlags).not.toContain('gst_rate_not_standard_slab');
      });

      it('lets a review-only user see the 0% tick but not change it', async () => {
        mockPurchaseAccess = { read: true, create: false, review: true, commit: false, automate: false };
        renderSavedInvoice(withFreeRow('gst_rate_missing'));
        await editSelectedInvoice();
        await waitFor(() => expect(zeroTick()).toBeDisabled());
        expect(verifyOf(lineRow(2))).toBeDisabled();
      });
    });

    it('keeps blocking a flagged row whose rate still disagrees with its printed GST amount', async () => {
      renderSavedInvoice({ ...combinedGstBill, unresolvedOcrFlags: 1,
        items: [{ ...combinedGstBill.items[0], cgstPercent: 6, sgstPercent: 6, ocrFlags: ['gst_amount_disagrees_with_rate'] }] });
      await editSelectedInvoice();
      await expectFinalBlocked();
      expect(verifyOf(lineRow(1))).toBeDisabled();
      expect(within(lineRow(1)).getByText(/Line 1: The GST amount printed for this product does not match its GST rate\./)).toBeVisible();
      expect(api.updatePharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
    });

    it('still blocks a printed CGST and SGST that differ from the calculated amounts', async () => {
      renderSavedInvoice({ ...combinedGstBill, totalCgst: 4, totalSgst: 14 });
      await editSelectedInvoice();
      await expectFinalBlocked();
      expect(nextStepButton()).toHaveAttribute('data-purchase-next-step', 'check-totals');
      expect(within(totalsRow()).getByRole('status')).toHaveTextContent(/CGST, SGST/);
      expect(api.updatePharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
    });
  });

  it('does not infer global verification after removing a product line', async () => {
    renderSavedInvoice({ ...draftInvoice, items: [...draftInvoice.items, { ...draftInvoice.items[0], id: 'line-2', lineNumber: 2 }] });
    await editSelectedInvoice();
    await waitFor(() => expect(verifyOf(lineRow(2))).toBeEnabled());
    fireEvent.click(verifyOf(lineRow(2))!);
    expect(lineRow(2)).toHaveAttribute('data-status', 'verified');
    fireEvent.click(within(lineRow(2)).getByRole('button', { name: 'Remove line 2' }));
    expect(screen.getAllByLabelText('Product')).toHaveLength(1);
    expect(lineRow(1)).toHaveAttribute('data-status', 'open');
    expect(headerRow()).toHaveAttribute('data-status', 'open');
    expect(rowsLeft()).toBe(2);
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

  it('shows the totals as differing on the GST total under a saved GST subtotal error even when the net payable matches', async () => {
    renderSavedInvoice({ ...draftInvoice, totalGst: 15, status: 'RECONCILIATION_FAILED', reconciliationIssues: [
      'Header GST mismatch: CGST+SGST+IGST is 12, supplied total GST is 15',
    ] });
    await editSelectedInvoice();
    expect(totalsRow()).toHaveAttribute('data-status', 'differ');
    const status = within(totalsRow()).getByRole('status');
    expect(status).toHaveTextContent('Totals differ');
    expect(status).toHaveTextContent('GST total');
    expect(status).not.toHaveTextContent('Net payable');
    expect(status).not.toHaveTextContent('Totals agree');
    expect(within(totalsRow()).getAllByText('✓ lines agree').length).toBeGreaterThan(0);
  });

  it('gives historical invoices a stock-backfill check instead of retry instructions', async () => {
    renderSavedInvoice({ ...draftInvoice, status: 'RECONCILIATION_FAILED', reconciliationIssues: [
      'This historical invoice predates the 14-Sep-2026 eVitalRx stock snapshot. Its stock may already be included in the inventory backfill.',
    ], items: [{ ...draftInvoice.items[0], packUnitType: 'Tube' }], distributorDlNo: 'verified-license' });
    await editSelectedInvoice();
    const recovery = screen.getByRole('region', { name: 'Historical stock recovery' });
    expect(within(recovery).getByText(/Do not add it as a new receipt|do not add it as a new receipt/)).toBeVisible();
    expect(within(recovery).queryByText('Correct, then Save & Process.')).not.toBeInTheDocument();
    await expectFinalBlocked();
    expect(verifyOf(headerRow())).toBeDisabled();
    expect(verifyOf(headerRow())).toHaveAttribute('title', expect.stringContaining('opening stock'));
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
  });

  it.each([false, true])('CR-15: no-match state hides legacy Abzorb suggestion and manual mismatch requires acknowledgement (%s)', async (acknowledge) => {
    mockPurchaseAccess = { ...mockPurchaseAccess, catalogDetails: true } as typeof mockPurchaseAccess;
    const invoice = { ...draftInvoice, items: [{ ...draftInvoice.items[0], productName: 'Moisturex Hydra Gel Cream', packSize: '50 ml' }] };
    const drug = { id: 'abzorb', name: 'Abzorb 1% Cream', manufacturerName: 'Sun Pharma', packSizeLabel: 'tube of 15 gm Cream', productKind: 'MEDICINE', price: 429 };
    api.suggestPharmacyPurchaseMasterMatches.mockResolvedValue({ matches: [{ lineIndex: 0, ocr: {}, candidates: [{ drug, score: 36.79, confidence: 'LOW', reasons: ['manufacturer match'] }], recommendedAction: 'CREATE_NEW', matchLabel: 'Not in inventory', catalogueResolution: { state: 'missing' } }] });
    api.get.mockImplementation(async url => url === '/pharmacy/purchase-invoices/master-products' ? [drug] : []);
    const mismatch = Object.assign(new Error('These look like different products. Confirm anyway?'), { status: 409, body: { code: 'PURCHASE_PRODUCT_MISMATCH', mismatches: ['Product names differ', 'Product kinds differ', 'Pack sizes or types differ'] } });
    api.confirmPharmacyPurchaseMaster.mockRejectedValueOnce(mismatch).mockResolvedValueOnce({ action: 'MATCH_EXISTING', drug, linePatch: { productName: drug.name } });
    window.confirm = jest.fn(() => acknowledge);
    renderSavedInvoice(invoice); await editSelectedInvoice();
    const row = await findLineRow();
    expect(await within(row).findByText('Not in inventory')).toBeInTheDocument();
    expect(screen.queryByText('Abzorb 1% Cream')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Confirm Match' })).not.toBeInTheDocument();
    expect(screen.queryByText(/LOW|36.79/)).not.toBeInTheDocument();
    expect(within(row).getAllByRole('button', { name: 'Create new item' })[0]).toBeVisible();
    fireEvent.click(within(row).getAllByRole('button', { name: 'Create new item' })[0]);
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
    /** The one-click offer in the product cell, named by what it replaces and what it becomes. */
    const offerFor = async (name: string, row?: HTMLElement) => within(row ?? await findLineRow()).findByRole('button', { name: `→ ${name}` });

    it('shows the product and what differs instead of saying none exists, and uses it in one click', async () => {
      const blank = rega({ packSizeLabel: '' });
      api.suggestPharmacyPurchaseMasterMatches.mockResolvedValue(missingWith([sameName(['Pack: saved product has none recorded, bill says 30ML'], blank)]));
      api.confirmPharmacyPurchaseMaster.mockResolvedValue({ action: 'MATCH_EXISTING', drug: rega({ packSizeLabel: '30ML' }), linePatch: { productName: 'REGA-NP SERUM', manufacturer: 'Rega Pharma', packSize: '30ML' } });
      renderSavedInvoice(regaInvoice); await editSelectedInvoice();
      const offer = await offerFor('REGA-NP SERUM → REGA-NP SERUM · Rega Pharma');
      expect(within(lineRow()).queryByText(/No exact active product matches/)).not.toBeInTheDocument();
      expect(offer).toHaveAccessibleDescription('Pack: saved product has none recorded, bill says 30ML');
      expect(api.confirmPharmacyPurchaseMaster).not.toHaveBeenCalled();
      fireEvent.click(offer);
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
        fireEvent.click(await offerFor('REGA-NP SERUM → REGA-NP SERUM · Rega Pharma'));
        await waitFor(() => expect(api.suggestPharmacyPurchaseMasterMatches).toHaveBeenLastCalledWith(expect.objectContaining({ items: [expect.objectContaining({ recordPackOnProduct: 'rega' })] })));
        await waitFor(() => expect(within(lineRow()).getByText(/^In inventory/)).toBeVisible());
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
      const offer = await offerFor('REGA-NP SERUM → REGA-NP SERUM · 60 ml · Rega Pharma');
      expect(offer).toHaveAccessibleDescription('Pack sizes or types differ · Pack: bill 30ML, saved 60 ml');
      expect(screen.getByLabelText('Product')).toHaveValue('REGA-NP SERUM');
      expect(screen.getByLabelText('Pack Size')).toHaveValue('30ML');
      expect(api.confirmPharmacyPurchaseMaster).not.toHaveBeenCalled();
      fireEvent.click(offer);
      await waitFor(() => expect(api.confirmPharmacyPurchaseMaster).toHaveBeenCalledTimes(1));
      expect(api.confirmPharmacyPurchaseMaster).toHaveBeenLastCalledWith(expect.objectContaining({ drugId: 'rega', mismatchAcknowledged: true }));
      expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
    });

    it('offers the closest saved product when none has the bill\'s name, and confirms nothing until asked', async () => {
      api.suggestPharmacyPurchaseMasterMatches.mockResolvedValue(missingWith([{ drug: rega({ name: 'REGA-NP SERUM PLUS' }), score: 40, confidence: 'LOW', sameName: false, differences: [], mismatches: ['Product names differ'] }]));
      renderSavedInvoice(regaInvoice); await editSelectedInvoice();
      const offer = await offerFor('REGA-NP SERUM → REGA-NP SERUM PLUS · 60 ml · Rega Pharma');
      expect(offer).toHaveAccessibleDescription('Product names differ');
      expect(screen.getByLabelText('Product')).toHaveValue('REGA-NP SERUM');
      expect(api.confirmPharmacyPurchaseMaster).not.toHaveBeenCalled();
    });

    it('matches a product and takes a second read on the same line, keeping both', async () => {
      const invoice = { ...regaInvoice, items: [{ ...regaInvoice.items[0], ocrFlags: ['independent_read_disagrees_batchNumber=AZT2402'] }] };
      const plus = rega({ name: 'REGA-NP SERUM PLUS' });
      api.suggestPharmacyPurchaseMasterMatches.mockResolvedValue(missingWith([{ drug: plus, score: 40, confidence: 'LOW', sameName: false, differences: [], mismatches: ['Product names differ'] }]));
      api.confirmPharmacyPurchaseMaster.mockResolvedValue({ action: 'MATCH_EXISTING', drug: plus, linePatch: { productName: 'REGA-NP SERUM PLUS', manufacturer: 'Rega Pharma', packSize: '60 ml' } });
      renderSavedInvoice(invoice); await editSelectedInvoice();
      await offerFor('REGA-NP SERUM → REGA-NP SERUM PLUS · 60 ml · Rega Pharma');
      fireEvent.click(within(await findLineRow()).getByRole('button', { name: '→ AZT2402' }));
      fireEvent.click(await offerFor('REGA-NP SERUM → REGA-NP SERUM PLUS · 60 ml · Rega Pharma'));
      expect(await screen.findByDisplayValue('REGA-NP SERUM PLUS')).toBeInTheDocument();
      expect(screen.getByDisplayValue('AZT2402')).toBeInTheDocument();
      expect(api.confirmPharmacyPurchaseMaster).toHaveBeenCalledTimes(1);
      expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
      expect(api.reviewPharmacyPurchaseInvoice).not.toHaveBeenCalled();
    });

    it('starts every product match unconfirmed, and matches only the line whose offer is clicked', async () => {
      const twoLines = { ...regaInvoice, items: [regaInvoice.items[0], { ...regaInvoice.items[0], id: 'item-2', serialNumber: 2, productName: 'DOLO 650 TAB 15S', packSize: '15', packUnitType: 'Strip' }, { ...regaInvoice.items[0], id: 'item-3', serialNumber: 3, productName: 'CETAPHIL CLNSR', packSize: '125ML' }] };
      const dolo = rega({ id: 'dolo', name: 'Dolo 650 Tablet', packSizeLabel: '15', manufacturerName: 'Micro Labs', productKind: 'MEDICINE', type: 'allopathy' });
      const ceta = rega({ id: 'ceta', name: 'Cetaphil Gentle Skin Cleanser', packSizeLabel: '125 ml', manufacturerName: 'Galderma' });
      const candidate = (drug: any) => ({ drug, score: 40, confidence: 'LOW', sameName: false, differences: [], mismatches: ['Product names differ'] });
      api.suggestPharmacyPurchaseMasterMatches.mockResolvedValue({ matches: [sameName(['Pack: bill 30ML, saved 60 ml']), candidate(dolo), candidate(ceta)].map((c, lineIndex) => ({ lineIndex, ocr: {}, candidates: [c], recommendedAction: 'REVIEW_MATCHES', catalogueResolution: { state: 'missing' } })) });
      api.confirmPharmacyPurchaseMaster.mockImplementation(async ({ drugId }: any) => ({ action: 'MATCH_EXISTING', drug: { rega: rega(), dolo, ceta }[drugId as 'rega'], linePatch: {} }));
      renderSavedInvoice(twoLines); await editSelectedInvoice();
      const second = await findLineRow(2);
      const offer = await offerFor('DOLO 650 TAB 15S → Dolo 650 Tablet · 15 · Micro Labs', second);
      await waitFor(() => expect(within(lineRow(3)).getByRole('button', { name: /^→ CETAPHIL CLNSR → / })).toBeVisible());
      expect(api.confirmPharmacyPurchaseMaster).not.toHaveBeenCalled();
      fireEvent.click(offer);
      await waitFor(() => expect(api.confirmPharmacyPurchaseMaster).toHaveBeenCalledTimes(1));
      expect(api.confirmPharmacyPurchaseMaster.mock.calls.map(([body]: any[]) => [body.drugId, body.item.productName, body.mismatchAcknowledged]))
        .toEqual([['dolo', 'DOLO 650 TAB 15S', true]]);
      expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
    });
  });

  describe('suggested fixes for every mismatch that has a second value', () => {
    const flagged = (flags: string[], extra: any = {}) => ({ ...draftInvoice, status: 'OCR_REVIEW_REQUIRED', unresolvedOcrFlags: flags.length, ...extra, items: [{ ...draftInvoice.items[0], ocrFlags: flags, ...extra.item }] });
    const savedSuppliers = (rows: any[]) => api.get.mockImplementation(async (url: string) => (url === '/pharmacy/purchase-invoices/suppliers' ? rows : []));
    const learned = { field: 'product', from: 'AZITHRAL 500', to: 'Azithral 500 Tablet', support: 3, tier: 'APPLY', restore: { productName: 'AZITHRAL 500' }, applied: { productName: 'Azithral 500 Tablet' }, restoreFlags: [] };
    /** The cell around an input, where its one-row fixes sit. */
    const cellOf = (label: string) => (screen.getByLabelText(label) as HTMLElement).closest<HTMLElement>('[data-review-cell-box]')!;
    const noInvoiceWrites = () => {
      expect(api.reviewPharmacyPurchaseInvoice).not.toHaveBeenCalled();
      expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
      expect(api.processPharmacyPurchaseInvoice).not.toHaveBeenCalled();
      expect(api.updatePharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
    };

    it('offers the second read in the field beside the bill value, applies nothing on load, and puts the second read in the field when clicked', async () => {
      renderSavedInvoice(flagged(['independent_read_disagrees_batchNumber=AZT2402']));
      await editSelectedInvoice();
      const offer = await within(cellOf('Batch')).findByRole('button', { name: '→ AZT2402' });
      expect(screen.getByLabelText('Batch')).toHaveValue('AZT2401');
      expect(within(cellOf('Batch')).queryByRole('button', { name: '→ AZT2401' })).not.toBeInTheDocument();
      fireEvent.click(offer);
      expect(screen.getByLabelText('Batch')).toHaveValue('AZT2402');
      expect(within(cellOf('Batch')).getByText('AZT2401')).toBeVisible();
      expect(lineRow()).toHaveAttribute('data-status', 'open');
      noInvoiceWrites();
    });

    it('keeps the bill value and clears its check when the reviewer verifies the row without taking the second read', async () => {
      renderSavedInvoice(flagged(['independent_read_disagrees_batchNumber=AZT2402']));
      await editSelectedInvoice();
      await within(cellOf('Batch')).findByRole('button', { name: '→ AZT2402' });
      await waitFor(() => expect(verifyOf(lineRow())).toBeEnabled());
      fireEvent.click(verifyOf(lineRow())!);
      expect(lineRow()).toHaveAttribute('data-status', 'verified');
      expect(screen.getByLabelText('Batch')).toHaveValue('AZT2401');
      saveCurrentInvoice();
      await waitFor(() => expect(api.updatePharmacyPurchaseInvoiceDraft).toHaveBeenCalledWith('pinv-1', expect.objectContaining({ items: [expect.objectContaining({ batchNumber: 'AZT2401', ocrFlags: [] })] })));
      expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
    });

    it('offers the round-off, and puts it in the rounding field once clicked, without touching stock', async () => {
      renderSavedInvoice({ ...draftInvoice, netPayable: 112.4 });
      await editSelectedInvoice();
      const offer = await within(totalsRow()).findByRole('button', { name: '→ Rounding 0.40' });
      expect((document.getElementById('rounding') as HTMLInputElement).value).toBe('0.00');
      expect(offer).toHaveAccessibleDescription(/Printed total ₹112.40, lines add up to ₹112.00/);
      fireEvent.click(offer);
      expect((document.getElementById('rounding') as HTMLInputElement).value).toBe('0.40');
      noInvoiceWrites();
    });

    it('applies each fix of every kind only when its own button is clicked', async () => {
      renderSavedInvoice(flagged(['independent_read_disagrees_batchNumber=AZT2402', 'independent_read_disagrees_mrp=125'], { netPayable: 112.4 }));
      await editSelectedInvoice();
      const batch = await within(cellOf('Batch')).findByRole('button', { name: '→ AZT2402' });
      const mrp = within(cellOf('MRP')).getByRole('button', { name: '→ 125' });
      const rounding = within(totalsRow()).getByRole('button', { name: '→ Rounding 0.40' });
      expect([screen.getByLabelText('Batch'), screen.getByLabelText('MRP'), document.getElementById('rounding')].map(input => (input as HTMLInputElement).value)).toEqual(['AZT2401', '120.00', '0.00']);
      for (const button of [batch, mrp, rounding]) fireEvent.click(button);
      expect([screen.getByLabelText('Batch'), screen.getByLabelText('MRP'), document.getElementById('rounding')].map(input => (input as HTMLInputElement).value)).toEqual(['AZT2402', '125.00', '0.40']);
      noInvoiceWrites();
    });

    it('puts the second read of the printed total in the reported amounts', async () => {
      renderSavedInvoice({ ...draftInvoice, unresolvedOcrFlags: 1, ocrFlags: ['independent_read_disagrees_netPayable=130'] });
      await editSelectedInvoice();
      const offer = await within(totalsRow()).findByRole('button', { name: '→ 130' });
      expect((document.getElementById('invoice-reported-netPayable') as HTMLInputElement).value).toBe('112.00');
      fireEvent.click(offer);
      expect((document.getElementById('invoice-reported-netPayable') as HTMLInputElement).value).toBe('130.00');
      expect(within(totalsRow()).queryByRole('button', { name: '→ 130' })).not.toBeInTheDocument();
      noInvoiceWrites();
    });

    it('stops offering a second read once the field shows it, and offers it again when the field changes away', async () => {
      renderSavedInvoice(flagged(['independent_read_disagrees_batchNumber=AZT2402']));
      await editSelectedInvoice();
      await within(cellOf('Batch')).findByRole('button', { name: '→ AZT2402' });
      fireEvent.change(screen.getByLabelText('Batch'), { target: { value: 'AZT2402' } });
      expect(within(cellOf('Batch')).queryByRole('button', { name: '→ AZT2402' })).not.toBeInTheDocument();
      fireEvent.change(screen.getByLabelText('Batch'), { target: { value: '' } });
      expect(await within(cellOf('Batch')).findByRole('button', { name: '→ AZT2402' })).toBeVisible();
      expect(screen.getByLabelText('Batch')).toHaveValue('');
    });

    it('offers the first read of a learned product, and restores it only when clicked', async () => {
      renderSavedInvoice(flagged(['learned_product_needs_confirmation'], { item: { learnedCorrections: [learned] } }));
      await editSelectedInvoice();
      const offer = await within(cellOf('Product')).findByRole('button', { name: '→ AZITHRAL 500' });
      expect(screen.getByLabelText('Product')).toHaveValue('Azithral 500 Tablet');
      expect(within(cellOf('Product')).getByText('learned')).toBeVisible();
      fireEvent.click(offer);
      expect(screen.getByLabelText('Product')).toHaveValue('AZITHRAL 500');
      noInvoiceWrites();
    });

    it('confirms the learned product without changing it when the reviewer verifies the row', async () => {
      renderSavedInvoice(flagged(['learned_product_needs_confirmation'], { item: { learnedCorrections: [learned] } }));
      await editSelectedInvoice();
      await within(cellOf('Product')).findByRole('button', { name: '→ AZITHRAL 500' });
      await waitFor(() => expect(verifyOf(lineRow())).toBeEnabled());
      fireEvent.click(verifyOf(lineRow())!);
      expect(lineRow()).toHaveAttribute('data-status', 'verified');
      expect(screen.getByLabelText('Product')).toHaveValue('Azithral 500 Tablet');
      noInvoiceWrites();
    });

    it('offers the saved supplier with the same GSTIN, and uses its spelling once clicked', async () => {
      savedSuppliers([{ id: 's1', name: 'Apex Distributors Pvt Ltd', gstNumber: '36ABCDE1234F1Z1' }]);
      renderSavedInvoice(); await editSelectedInvoice();
      const offer = await within(cellOf('Distributor')).findByRole('button', { name: '→ Apex Distributors Pvt Ltd · 36ABCDE1234F1Z1' });
      expect(screen.getByLabelText('Distributor')).toHaveValue('Apex Distributors');
      fireEvent.click(offer);
      await waitFor(() => expect((document.getElementById('distributor-name') as HTMLInputElement).value).toBe('Apex Distributors Pvt Ltd'));
      noInvoiceWrites();
    });

    it('leaves a saved supplier with a different GSTIN for the reviewer to choose, and says so', async () => {
      savedSuppliers([{ id: 's1', name: 'Apex Distributors', gstNumber: '36ABCDE1234F2Z5' }]);
      renderSavedInvoice(); await editSelectedInvoice();
      const offer = await within(cellOf('GSTIN')).findByRole('button', { name: '→ Apex Distributors · 36ABCDE1234F2Z5' });
      expect(offer).toHaveAccessibleDescription(/GSTIN differs from the saved supplier/);
      expect(screen.getByLabelText('GSTIN')).toHaveValue('36ABCDE1234F1Z1');
      fireEvent.click(within(headerRow()).getByRole('button', { name: 'Bill header details' }));
      expect(within(headerRow()).getByText('Supplier GSTIN differs')).toBeVisible();
      noInvoiceWrites();
    });

    it('offers to save an unknown supplier and saves it only when that button is clicked', async () => {
      mockPurchaseAccess = { ...mockPurchaseAccess, saveSupplier: true } as typeof mockPurchaseAccess;
      savedSuppliers([{ id: 's2', name: 'Zenith Pharma', gstNumber: '36ZZZZZ9999Z1Z1' }]);
      api.post.mockImplementation(async (url: string, body: any) => (url === '/pharmacy/purchase-invoices/suppliers' ? { id: 's3', ...body } : {}));
      renderSavedInvoice({ ...draftInvoice, distributorGstin: '36ABCDE1234F1Z1' }); await editSelectedInvoice();
      const save = await within(headerRow()).findByRole('button', { name: 'Save as new supplier' });
      const supplierSaves = () => api.post.mock.calls.filter(([url]) => url === '/pharmacy/purchase-invoices/suppliers');
      expect(supplierSaves()).toEqual([]);
      expect(verifyOf(headerRow())).toBeDisabled();
      fireEvent.click(save);
      expect(await screen.findByText(/Supplier Apex Distributors saved. Stock has not changed./)).toBeInTheDocument();
      expect(supplierSaves()).toHaveLength(1);
      expect(api.post).toHaveBeenCalledWith('/pharmacy/purchase-invoices/suppliers', { name: 'Apex Distributors', gstNumber: '36ABCDE1234F1Z1', verified: true });
      noInvoiceWrites();
    });

    it('does not offer to save a supplier whose GSTIN fails the check digit, and says so in the row and the supplier section', async () => {
      mockPurchaseAccess = { ...mockPurchaseAccess, saveSupplier: true } as typeof mockPurchaseAccess;
      savedSuppliers([{ id: 's2', name: 'Zenith Pharma', gstNumber: '36ZZZZZ9999Z1Z1' }]);
      renderSavedInvoice({ ...draftInvoice, distributorGstin: '36ABCDE1234F1Z5' }); await editSelectedInvoice();
      expect(await within(headerRow()).findByText(/GSTIN 36ABCDE1234F1Z5 fails its check digit/)).toBeVisible();
      expect(within(headerRow()).queryByRole('button', { name: /Save as new supplier|save supplier/ })).not.toBeInTheDocument();
      expect(verifyOf(headerRow())).toBeDisabled();
      fireEvent.click(within(headerRow()).getByRole('button', { name: 'Bill header details' }));
      expect(screen.getByText(/This GSTIN fails its check digit/)).toBeVisible();
      expect(screen.getByRole('checkbox', { name: /I checked the supplier name and GSTIN/ })).toBeDisabled();
      expect(api.post.mock.calls.filter(([url]) => url === '/pharmacy/purchase-invoices/suppliers')).toEqual([]);
    });

    it('writes the corrected GSTIN into the row when saving the supplier under it, and shows the bill\'s own reading struck when the save fails', async () => {
      mockPurchaseAccess = { ...mockPurchaseAccess, saveSupplier: true } as typeof mockPurchaseAccess;
      savedSuppliers([{ id: 's2', name: 'Zenith Pharma', gstNumber: '36ZZZZZ9999Z1Z1' }]);
      api.post.mockImplementation(async (url: string) => { if (url === '/pharmacy/purchase-invoices/suppliers') throw new Error('A supplier with this name or GSTIN already exists.'); return {}; });
      renderSavedInvoice({ ...draftInvoice, distributorGstin: '36AERFS5763B1Z0' }); await editSelectedInvoice();
      expect(screen.getByLabelText('GSTIN')).toHaveValue('36AERFS5763B1Z0');
      fireEvent.click(await within(headerRow()).findByRole('button', { name: '→ 36AERFS5763B1ZO + save supplier' }));
      expect(await screen.findByText(/A supplier with this name or GSTIN already exists/)).toBeInTheDocument();
      expect(screen.getByLabelText('GSTIN')).toHaveValue('36AERFS5763B1ZO');
      expect(within(cellOf('GSTIN')).getByText('36AERFS5763B1Z0')).toBeVisible();
      expect(verifyOf(headerRow())).toBeDisabled();
      noInvoiceWrites();
    });

    it('does not offer to save a supplier without permission', async () => {
      savedSuppliers([{ id: 's2', name: 'Zenith Pharma', gstNumber: '36ZZZZZ9999Z1Z1' }]);
      renderSavedInvoice(); await editSelectedInvoice();
      fireEvent.click(within(headerRow()).getByRole('button', { name: 'Bill header details' }));
      expect(await screen.findByText('No saved supplier matches these details.')).toBeVisible();
      expect(within(headerRow()).queryByRole('button', { name: /Save as new supplier|save supplier/ })).not.toBeInTheDocument();
      await waitFor(() => expect(verifyOf(headerRow())).toBeEnabled());
    });
  });

  it('offers inline catalogue recovery after a review rejection without committing stock', async () => {
    mockPurchaseAccess = { ...mockPurchaseAccess, catalogDetails: true } as typeof mockPurchaseAccess;
    api.reviewPharmacyPurchaseInvoice.mockRejectedValue(Object.assign(new Error('Line 1 needs a catalogue product.'), {
      status: 400, body: { code: 'PURCHASE_CATALOG_REVIEW_REQUIRED', reason: 'missing', lineNumber: 1 },
    }));
    api.suggestPharmacyPurchaseMasterMatches.mockResolvedValueOnce({ matches: [{ lineIndex: 0, ocr: {}, candidates: [], recommendedAction: 'REVIEW_MATCHES', catalogueResolution: { state: 'ready', product: { id: 'ready', name: 'Azithral 500 Tablet' } } }] }).mockResolvedValue({ matches: [{ lineIndex: 0, ocr: {}, candidates: [], recommendedAction: 'CREATE_NEW', catalogueResolution: { state: 'missing' } }] });
    renderSavedInvoice(); await editSelectedInvoice();
    await reviewConfirmation();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm reviewed values & add stock' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Fix products on this invoice' }));
    expect(await within(await findLineRow()).findByText('Not in inventory')).toBeVisible();
    fireEvent.click(within(lineRow()).getAllByRole('button', { name: 'Create new item' })[0]);
    expect(await screen.findByText('Create new item', { selector: 'summary' })).toBeVisible();
    expect(screen.getByLabelText('Search saved products')).toBeVisible();
    fireEvent.change(screen.getByLabelText('Product'), { target: { value: 'Corrected tablet' } });
    await waitFor(() => expect(api.suggestPharmacyPurchaseMasterMatches).toHaveBeenLastCalledWith({ items: [expect.objectContaining({ productName: 'Corrected tablet', batchNumber: 'AZT2401', quantityPurchased: 1, taxableAmount: 100 })], supplierGstin: '36ABCDE1234F1Z1' }));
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
    api.suggestPharmacyPurchaseMasterMatches.mockResolvedValue({ matches: [{ lineIndex: 0, ocr: {}, candidates: [], recommendedAction: 'CREATE_NEW', catalogueResolution: { state: 'missing' } }] });
    renderSavedInvoice({ ...draftInvoice, status: 'REVIEWED' });
    fireEvent.change(await screen.findByLabelText('Reason to reopen review'), { target: { value: 'Correct product identity against invoice' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Reopen review and fix products' }));
    await waitFor(() => expect(within(lineRow()).getByText('Not in inventory')).toBeVisible());
    fireEvent.click(within(lineRow()).getAllByRole('button', { name: 'Create new item' })[0]);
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
    expect(await screen.findByText(/^Created Example cosmetic/)).toBeInTheDocument();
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

  it('saves a verified supplier from the header details without changing stock and restores Save & Process', async () => {
    mockPurchaseAccess = { ...mockPurchaseAccess, saveSupplier: true } as typeof mockPurchaseAccess;
    const invoice = { ...draftInvoice, status: 'RECONCILIATION_FAILED', distributorGstin: '36ABCDE1234F1Z1',
      reconciliationIssues: ['AUTO: Automatic intake requires one active saved supplier with matching name and GSTIN. Select a saved supplier or review manually.'] };
    api.getPharmacyPurchaseInvoices.mockResolvedValue({ data: [invoice] });
    api.post.mockResolvedValue({ id: 'supplier-1', name: invoice.distributorName, gstNumber: invoice.distributorGstin });
    renderSavedInvoice(invoice);
    await editSelectedInvoice();
    expect(await within(headerRow()).findByText('The supplier is not saved yet')).toBeVisible();
    expect(verifyOf(headerRow())).toBeDisabled();
    fireEvent.click(within(headerRow()).getByRole('button', { name: 'Bill header details' }));
    expect(within(headerRow()).getByLabelText('Distributor')).toHaveValue(invoice.distributorName);
    await waitFor(() => expect(within(headerRow()).getByRole('checkbox', { name: /I checked the supplier name and GSTIN/ })).toBeEnabled());
    fireEvent.click(within(headerRow()).getByRole('checkbox', { name: /I checked the supplier name and GSTIN/ }));
    fireEvent.click(within(headerRow()).getByRole('button', { name: 'Save verified supplier' }));
    await screen.findByText(/Supplier saved. Stock has not changed/);
    expect(api.post).toHaveBeenCalledWith('/pharmacy/purchase-invoices/suppliers', {
      name: invoice.distributorName, gstNumber: invoice.distributorGstin, verified: true,
    });
    await waitFor(() => expect(verifyOf(headerRow())).toBeEnabled());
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
    expect(screen.getByLabelText('Distributor')).toHaveAttribute('readonly');
    expect(screen.getByLabelText('Batch')).toHaveAttribute('readonly');
    expect(screen.getByLabelText('Stock unit')).toBeDisabled();
    expect(screen.queryByRole('button', { name: /Add line/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Verify / })).not.toBeInTheDocument();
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
    expect(await screen.findByRole('link', { name: /Download original: original.pdf/ })).toHaveAttribute('href', '/api/pharmacy/purchase-invoices/documents/document-1');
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
    // Select rows and batch inputs directly; scanning every role and label is slow in JSDOM.
    const rows = container.querySelectorAll<HTMLElement>('[data-review-row]');
    expect([...rows].map(row => row.dataset.reviewRow).filter(id => id !== 'header' && id !== 'totals')).toHaveLength(20);
    expect([...rows].filter(row => row.dataset.reviewRow !== 'totals').every(row => row.dataset.status === 'open')).toBe(true);
    const batchInputs = container.querySelectorAll<HTMLTextAreaElement>('[data-review-cell="batchNumber"]');
    expect(batchInputs).toHaveLength(20);
    expect(batchInputs[0]).toHaveAccessibleName('Batch');
    expect(batchInputs[0]).toHaveValue('BATCH-1');
    expect(batchInputs[19]).toHaveAccessibleName('Batch');
    expect(batchInputs[19]).toHaveValue('BATCH-20');
    expect(batchInputs[19]).toBeVisible();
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
    expect(await screen.findByDisplayValue('REPLACEMENT-002')).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Finish invoice review' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save draft' })).toBeEnabled();
    expect(api.updatePharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
  });

  it('blocks invalid purchase drafts before calling the API', async () => {
    render(<PurchaseInvoiceWorkbench />);

    saveCurrentInvoice();

    const feedback = (await screen.findByText('Fix Required')).closest('[role="alert"]') as HTMLElement;
    expect(within(feedback).getByText('Distributor name is required')).toBeInTheDocument();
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
    await expectFinalBlocked();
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
    expect(await within(headerRow()).findByText('1 open')).toBeVisible();
    expect(verifyOf(headerRow())).toBeDisabled();
    expect(verifyOf(headerRow())).toHaveAttribute('title', expect.stringContaining('Check supplier details.'));
    expect(within(headerRow()).getByText('Check supplier details.')).toBeVisible();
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
    expect(await screen.findByDisplayValue('APX-001')).toBeVisible();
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
    expect(screen.getByLabelText('Batch')).not.toHaveAttribute('readonly');
    expect(screen.queryAllByRole('button', { name: /^Verify / })).toHaveLength(0);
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
    expect(screen.getByLabelText('Batch')).toHaveAttribute('readonly');
    expect(screen.queryByRole('button', { name: /^Verify / })).not.toBeInTheDocument();
  });

  it('lets staff correct a reported total before saving and processing, and rejects an invalid one', async () => {
    const flagged = { ...draftInvoice, netPayable: 120, status: 'RECONCILIATION_FAILED',
      items: [{ ...draftInvoice.items[0], cgstPercent: 6, sgstPercent: 6 }] };
    api.getPharmacyPurchaseInvoices.mockResolvedValue({ data: [flagged] });
    api.updatePharmacyPurchaseInvoiceDraft.mockResolvedValue({ ...flagged, netPayable: 112 });
    api.processPharmacyPurchaseInvoice.mockResolvedValue({ invoice: { ...flagged, netPayable: 112, status: 'STOCK_COMMITTED', stockCommittedAt: '2026-10-19T00:00:00Z' },
      automation: { status: 'STOCK_COMMITTED', stockCommittedAt: '2026-10-19T00:00:00Z', issues: [] } });
    api.getPharmacyPurchaseInvoiceById.mockResolvedValue({ ...draftInvoice, status: 'STOCK_COMMITTED', stockCommittedAt: '2026-10-19T00:00:00Z' });
    renderSavedInvoice(flagged);
    await editSelectedInvoice();
    fireEvent.change(screen.getByLabelText('Reported Net payable'), { target: { value: '-5' } });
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

  it('treats a cleared reported total as not printed, shows the calculated amount beside it, and still processes the saved lines', async () => {
    renderSavedInvoice({ ...draftInvoice, netPayable: 120 });
    await editSelectedInvoice();
    expect(totalsRow()).toHaveAttribute('data-status', 'differ');
    fireEvent.change(screen.getByLabelText('Reported Net payable'), { target: { value: '' } });
    expect(within(totalsRow()).getByText(/not printed · lines/)).toBeVisible();
    expect(totalsRow()).toHaveAttribute('data-status', 'agree');
    await walkToFinal();
  });

  it('submits a valid draft with calculated line and header totals', async () => {
    api.createPharmacyPurchaseInvoiceDraft.mockResolvedValue(draftInvoice);

    render(<PurchaseInvoiceWorkbench />);
    fireEvent.click(screen.getByRole('link', { name: 'Type instead' }));

    fireEvent.change(screen.getByLabelText('Distributor'), {
      target: { value: 'Apex Distributors' },
    });
    fireEvent.change(screen.getByLabelText('GSTIN'), {
      target: { value: '36ABCDE1234F1Z1' },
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
        distributorGstin: '36ABCDE1234F1Z1',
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

  it('drops the catalogue answer for a line whose product name an inline fix changes', async () => {
    (global.fetch as jest.Mock).mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        draft: {
          distributorName: 'Apex Distributors', distributorGstin: '36ABCDE1234F1Z1', distributorDlNo: 'TS/HYD/20B/12345', invoiceNumber: 'APX-001',
          invoiceDate: '2026-05-01', goodsReceivedDate: '2026-05-02', billType: 'CASH', source: 'OCR',
          items: [{
            productName: 'Azithral 500 Tablet', manufacturer: 'Alembic', packSize: 'Strip of 3', packUnitType: 'Tablet', hsnCode: '3004', batchNumber: 'AZT2401',
            expiryMonth: 12, expiryYear: 2027, quantityPurchased: 1, freeQuantity: 0, mrp: 120, purchaseRate: 100, discountPercent: 0, specialDiscountPercent: 0,
            cgstPercent: 6, sgstPercent: 6, igstPercent: 0, ocrConfidence: 0.86, ocrFlags: ['independent_read_disagrees_productName=Azee%20500%20Tablet'],
          }],
        },
        extraction: { fileName: 'apex-invoice.pdf', pageCount: 1, includedPageCount: 1, flags: [] },
        masterMatches: { matches: [{
          lineIndex: 0, ocr: { productName: 'Azithral 500 Tablet' }, recommendedAction: 'MATCH_EXISTING',
          candidates: [{ drug: { id: 'drug-1', name: 'Azithral 500mg Tablet', price: 125, manufacturerName: 'Alembic Pharmaceuticals', packSizeLabel: 'Strip of 3' }, score: 92, confidence: 'HIGH', reasons: ['name exact/near match'] }],
        }] },
      }),
    });

    render(<PurchaseInvoiceWorkbench />);
    fireEvent.change(screen.getByLabelText('Upload invoice PDF or image'), { target: { files: [new File(['pdf'], 'apex-invoice.pdf', { type: 'application/pdf' })] } });
    fireEvent.click(screen.getByRole('button', { name: 'Scan bill' }));
    expect(await screen.findByText('Possible match: Azithral 500mg Tablet · Strip of 3 · Alembic Pharmaceuticals')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '→ Azee 500 Tablet' }));

    expect(await screen.findByDisplayValue('Azee 500 Tablet')).toBeInTheDocument();
    expect(screen.queryByText(/Possible match: Azithral 500mg Tablet/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Confirm Match' })).not.toBeInTheDocument();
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
          distributorGstin: '36ABCDE1234F1Z1',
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
    expect(screen.getByText('Possible match: Azithral 500mg Tablet · Strip of 3 · Alembic Pharmaceuticals')).toBeInTheDocument();
    expect(screen.getByText(/Extracted 1 line item/i)).toBeInTheDocument();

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

  it('takes each line\'s GST from its own GST % cell, whether typed as a split, a single rate or an IGST rate', async () => {
    api.updatePharmacyPurchaseInvoiceDraft.mockResolvedValue(draftInvoice);
    renderSavedInvoice({ ...draftInvoice, grossAmount: 200, taxableAmount: 200, totalGst: 24, netPayable: 224, items: [draftInvoice.items[0], { ...draftInvoice.items[0], id: 'line-2', lineNumber: 2, batchNumber: 'SECOND' }] });
    await editSelectedInvoice();
    const gst = () => screen.getAllByLabelText('GST %') as HTMLInputElement[];
    expect(gst().map(cell => cell.value)).toEqual(['6+6', '6+6']);
    fireEvent.change(gst()[0], { target: { value: 'IGST 18' } });
    fireEvent.change(gst()[1], { target: { value: '5' } });
    gst().forEach(cell => fireEvent.blur(cell));
    expect(gst().map(cell => cell.value)).toEqual(['IGST 18', '2.5+2.5']);
    expect(lineRow(1)).toHaveAttribute('data-status', 'open');
    saveCurrentInvoice();
    await waitFor(() => expect(api.updatePharmacyPurchaseInvoiceDraft).toHaveBeenCalledWith('pinv-1', expect.objectContaining({
      items: [expect.objectContaining({ igstPercent: 18, cgstPercent: 0, sgstPercent: 0 }), expect.objectContaining({ igstPercent: 0, cgstPercent: 2.5, sgstPercent: 2.5 })],
    })));
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
  });

  it('offers View crop and the whole bill only to staff who may see source highlights', async () => {
    (global.fetch as jest.Mock).mockResolvedValue({ ok: false, status: 404, json: async () => ({}) });
    const scanned = { ...draftInvoice, documents: [{ id: 'bill-scan', fileName: 'bill.jpg', mimeType: 'image/jpeg', sizeBytes: 1 }] };
    mockPurchaseAccess = { ...mockPurchaseAccess, sourceHighlights: true } as typeof mockPurchaseAccess;
    const first = renderSavedInvoice(scanned);
    await editSelectedInvoice();
    expect(await within(lineRow()).findByRole('button', { name: 'View crop' })).toBeVisible();
    expect(within(headerRow()).getByRole('button', { name: 'View crop' })).toBeVisible();
    expect(screen.getAllByRole('button', { name: 'Whole bill' }).length).toBeGreaterThan(0);
    first.unmount();
    mockPurchaseAccess = { ...mockPurchaseAccess, sourceHighlights: false } as typeof mockPurchaseAccess;
    renderSavedInvoice(scanned);
    await editSelectedInvoice();
    expect(screen.queryByRole('button', { name: 'View crop' })).not.toBeInTheDocument();
    expect(within(lineRow()).getByRole('button', { name: 'Verify line 1' })).toBeInTheDocument();
  });

  it('reopens a saved draft with header flags and retains edits after a failed update', async () => {
    api.getPharmacyPurchaseInvoices.mockResolvedValue({ data: [{ ...draftInvoice, ocrFlags: ['check_supplier'] }] });
    api.updatePharmacyPurchaseInvoiceDraft.mockRejectedValueOnce(new Error('Connection interrupted'));
    renderSavedInvoice({ ...draftInvoice, ocrFlags: ['check_supplier'] });
    await editSelectedInvoice();
    expect(headerRow()).toHaveAttribute('data-status', 'open');
    expect(verifyOf(headerRow())).toBeDisabled();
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
    api.getPharmacyPurchaseInvoiceById.mockResolvedValue({ ...draftInvoice, status: 'STOCK_COMMITTED',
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
    await waitFor(() => expect(verifyOf(headerRow())).toBeEnabled());
    expect(verifyOf(lineRow())).toBeDisabled();
    expectPostingBlocked();
    expect(totalsRow()).toHaveAttribute('data-status', 'differ');
    expect(within(totalsRow()).getByRole('status')).toHaveTextContent("1 line's printed amount differs");
    verifyAllRows();
    await settle();
    expect(nextStepButton()).toHaveAttribute('data-purchase-next-step', 'next-row');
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

    await editSelectedInvoice();
    fireEvent.click(within(totalsRow()).getByRole('button', { name: 'Totals details' }));
    expect(within(totalsRow()).getByText('Line 1 GST: bill 20.00, lines 12.00')).toBeVisible();
    expect(within(totalsRow()).getByRole('status')).toHaveTextContent('Totals differ');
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
    expect(screen.getByLabelText('Batch')).toBeInvalid();
    fireEvent.change(screen.getByLabelText('Batch'), { target: { value: 'CORRECTED-BATCH' } });
    expect(lineRow()).toHaveAttribute('data-status', 'open');
    await waitFor(() => expect(verifyOf(lineRow())).toBeEnabled());
    fireEvent.click(verifyOf(lineRow())!);
    expect(lineRow()).toHaveAttribute('data-status', 'verified');
    expect(screen.getByLabelText('Batch')).toBeValid();
    saveCurrentInvoice();
    await waitFor(() => expect(api.updatePharmacyPurchaseInvoiceDraft).toHaveBeenLastCalledWith('pinv-1', expect.objectContaining({ items: [expect.objectContaining({ batchNumber: 'CORRECTED-BATCH', ocrFlags: [] })] })));
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
    view.unmount();
    render(<PurchaseInvoiceWorkbench invoiceId="pinv-1" />);
    await screen.findByDisplayValue('CORRECTED-BATCH');
    await waitFor(() => expect(lineRow()).toHaveAttribute('data-status', 'verified'));
    fireEvent.change(screen.getByLabelText('Batch'), { target: { value: '' } });
    expect(screen.getByLabelText('Batch')).toBeInvalid();
    expect(lineRow()).toHaveAttribute('data-status', 'open');
    await expectFinalBlocked();
  });

  it('re-opens the header and its GSTIN check when the supplier name changes after the header was verified', async () => {
    const saved = { ...draftInvoice, distributorDlNo: 'DL-TEST', items: [{ ...draftInvoice.items[0], packUnitType: 'Strip' }] };
    api.updatePharmacyPurchaseInvoiceDraft.mockResolvedValue(saved);
    renderSavedInvoice({ ...saved, unresolvedOcrFlags: 1, ocrFlags: ['uncertain_distributorGstin'] });
    await editSelectedInvoice();
    fireEvent.change(screen.getByLabelText('GSTIN'), { target: { value: '36ABCDE1234F2Z0' } });
    saveCurrentInvoice();
    await reviewConfirmation();
    expect(headerRow()).toHaveAttribute('data-status', 'verified');
    fireEvent.change(screen.getByLabelText('Distributor'), { target: { value: 'Corrected supplier' } });
    expect(headerRow()).toHaveAttribute('data-status', 'open');
    expect(screen.getByLabelText('GSTIN')).toBeInvalid();
    expect(nextStepButton()).toHaveTextContent('Next to verify · 1 left');
    expect(screen.queryByRole('checkbox', { name: /I verified the invoice against the original/ })).not.toBeInTheDocument();
    const recovery = JSON.parse(sessionStorage.getItem('purchase-intake:branch-1:user-1:pinv-1')!);
    expect(recovery.headerFlags).toBe('uncertain_distributorGstin');
    saveCurrentInvoice();
    await waitFor(() => expect(api.updatePharmacyPurchaseInvoiceDraft).toHaveBeenLastCalledWith('pinv-1', expect.objectContaining({ ocrFlags: ['uncertain_distributorGstin'] })));
  });

  it('settles the supplier GSTIN and invoice number checks when the corrected header is verified', async () => {
    const flags = ['independent_read_disagrees_distributorGstin', 'independent_read_disagrees_invoiceNumber'];
    render(<PurchaseInvoiceWorkbench importedDraft={{ draft: { ...draftInvoice, invoiceDate: '2026-05-01', goodsReceivedDate: '2026-05-02', ocrFlags: flags } }} />);
    await screen.findByDisplayValue('APX-001');
    expect(nextStepButton()).toHaveTextContent('Next to verify · 2 left');
    fireEvent.change(screen.getByLabelText('Distributor'), { target: { value: 'Apex Distributors Pvt Ltd' } });
    fireEvent.change(screen.getByLabelText('GSTIN'), { target: { value: '36ABCDE1234F2Z0' } });
    fireEvent.change(screen.getByLabelText('Invoice No.'), { target: { value: 'APX-002' } });
    expect(headerRow()).toHaveAttribute('data-status', 'open');
    expect(screen.getByLabelText('GSTIN')).toBeInvalid();
    expect(screen.getByLabelText('Invoice No.')).toBeInvalid();
    fireEvent.click(verifyOf(headerRow())!);
    expect(headerRow()).toHaveAttribute('data-status', 'verified');
    expect(screen.getByLabelText('GSTIN')).toBeValid();
    expect(screen.getByLabelText('Invoice No.')).toBeValid();
    expect(nextStepButton()).toHaveTextContent('Next to verify · 1 left');
  });

  it('settles both supplier checks when a saved supplier replaces the scanned name and GSTIN and the header is verified', async () => {
    api.get.mockResolvedValue([{ id: 'supplier-1', name: 'Apex Distributors Pvt Ltd', gstNumber: '36ABCDE1234F2Z0' }]);
    const flags = ['independent_read_disagrees_distributorGstin', 'independent_read_disagrees_distributorName', 'independent_read_disagrees_invoiceNumber'];
    render(<PurchaseInvoiceWorkbench importedDraft={{ draft: { ...draftInvoice, invoiceDate: '2026-05-01', goodsReceivedDate: '2026-05-02', ocrFlags: flags } }} />);
    await screen.findByDisplayValue('APX-001');
    expect(nextStepButton()).toHaveTextContent('Next to verify · 2 left');
    await screen.findByRole('option', { name: /Apex Distributors Pvt Ltd/ });
    fireEvent.change(screen.getByLabelText('Saved supplier'), { target: { value: 'supplier-1' } });
    expect(screen.getByLabelText('Distributor')).toHaveValue('Apex Distributors Pvt Ltd');
    expect(screen.getByLabelText('GSTIN')).toHaveValue('36ABCDE1234F2Z0');
    expect(headerRow()).toHaveAttribute('data-status', 'open');
    fireEvent.click(verifyOf(headerRow())!);
    expect(headerRow()).toHaveAttribute('data-status', 'verified');
    expect(screen.getByLabelText('Distributor')).toBeValid();
    expect(screen.getByLabelText('GSTIN')).toBeValid();
  });

  it.each([[['independent_read_disagrees_invoiceNumber']], [[]]])('keeps the row on its product check and posting blocked with invoice checks %j pending', async ocrFlags => {
    api.suggestPharmacyPurchaseMasterMatches.mockResolvedValue({ matches: [{ lineIndex: 0, ocr: {}, candidates: [], recommendedAction: 'REVIEW_MATCHES', catalogueResolution: { state: 'missing' } }] } as any);
    render(<PurchaseInvoiceWorkbench importedDraft={{ draft: { ...draftInvoice, invoiceDate: '2026-05-01', goodsReceivedDate: '2026-05-02', ocrFlags } }} />);
    await screen.findByDisplayValue('APX-001');
    expect(await within(await findLineRow()).findByText('Not in inventory')).toBeVisible();
    expect(verifyOf(lineRow())).toBeDisabled();
    await expectFinalBlocked();
    expect(nextStepButton()).toHaveAttribute('data-purchase-next-step', 'next-row');
    expect(screen.queryByRole('button', { name: /^Confirm reviewed values/ })).not.toBeInTheDocument();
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

    it('keeps the header\'s flags pending in the saved draft across valid replacements until the header is verified', async () => {
      await renderScan(flags);
      for (const gstin of ['36ABCDE1234F2Z0', '36ABCDE1234F3ZZ', '36ABCDE1234G1ZZ']) {
        fireEvent.change(screen.getByLabelText('GSTIN'), { target: { value: gstin } });
        expect(screen.getByLabelText('GSTIN')).toBeInvalid();
        expect(headerRow()).toHaveAttribute('data-status', 'open');
      }
      expect((await savedFlags()).ocrFlags).toEqual(flags);
    });

    it('saves the header clean once it is verified at its corrected values, whichever field was replaced', async () => {
      await renderScan(flags);
      for (const invoiceNumber of ['APX-002', 'APX-003', 'APX-004']) fireEvent.change(screen.getByLabelText('Invoice No.'), { target: { value: invoiceNumber } });
      fireEvent.click(verifyOf(headerRow())!);
      expect(headerRow()).toHaveAttribute('data-status', 'verified');
      expect(screen.getByLabelText('Invoice No.')).toBeValid();
      expect((await savedFlags()).ocrFlags).toEqual([]);
    });

    it('re-opens the header when only the supplier name changes after it was verified, then settles it on the next verification', async () => {
      await renderScan(['independent_read_disagrees_distributorGstin']);
      fireEvent.change(screen.getByLabelText('GSTIN'), { target: { value: '36ABCDE1234F2Z0' } });
      fireEvent.click(verifyOf(headerRow())!);
      expect(headerRow()).toHaveAttribute('data-status', 'verified');
      fireEvent.change(screen.getByLabelText('Distributor'), { target: { value: 'Apex Distributors Pvt Ltd' } });
      expect(headerRow()).toHaveAttribute('data-status', 'open');
      expect(screen.getByLabelText('GSTIN')).toBeInvalid();
      fireEvent.change(screen.getByLabelText('GSTIN'), { target: { value: '36ABCDE1234F3ZZ' } });
      fireEvent.click(verifyOf(headerRow())!);
      expect(headerRow()).toHaveAttribute('data-status', 'verified');
      expect((await savedFlags()).ocrFlags).toEqual([]);
    });

    it('keeps a line value settled and saved clean across valid replacements once its row is verified', async () => {
      await renderScan([], [{ ...draftInvoice.items[0], ocrFlags: ['uncertain_batchNumber'] }] as any);
      for (const batch of ['AZT2402', 'AZT2403', 'AZT2404']) {
        fireEvent.change(screen.getByLabelText('Batch'), { target: { value: batch } });
        expect(lineRow()).toHaveAttribute('data-status', 'open');
      }
      await waitFor(() => expect(verifyOf(lineRow())).toBeEnabled());
      fireEvent.click(verifyOf(lineRow())!);
      expect(lineRow()).toHaveAttribute('data-status', 'verified');
      expect((await savedFlags()).items[0].ocrFlags).toEqual([]);
    });
  });

  it('keeps an invalid corrected supplier GSTIN flagged', async () => {
    render(<PurchaseInvoiceWorkbench importedDraft={{ draft: { ...draftInvoice, invoiceDate: '2026-05-01', goodsReceivedDate: '2026-05-02', ocrFlags: ['independent_read_disagrees_distributorGstin'] } }} />);
    await screen.findByDisplayValue('APX-001');
    fireEvent.change(screen.getByLabelText('GSTIN'), { target: { value: '36ABCDE' } });
    expect(screen.getByLabelText('GSTIN')).toBeInvalid();
    expect(verifyOf(headerRow())).toBeDisabled();
    expect(headerRow()).toHaveAttribute('data-status', 'open');
    fireEvent.change(screen.getByLabelText('GSTIN'), { target: { value: '36ABCDE1234F1Z5' } });
    expect(verifyOf(headerRow())).toBeDisabled();
    expect(within(headerRow()).getByText(/fails its check digit/)).toBeVisible();
  });

  it('keeps invalid expiry red and unconfirmable while preserving the save validation', async () => {
    renderSavedInvoice({ ...draftInvoice, distributorDlNo: 'DL-TEST', unresolvedOcrFlags: 1, items: [{ ...draftInvoice.items[0], packUnitType: 'Strip', expiryMonth: 13, ocrFlags: ['uncertain_expiry'] }] });
    await editSelectedInvoice();
    expect(screen.getByLabelText('Expiry')).toHaveValue('13/2027');
    expect(screen.getByLabelText('Expiry')).toBeInvalid();
    expect(verifyOf(lineRow())).toBeDisabled();
    await expectFinalBlocked();
    saveCurrentInvoice();
    const validationFeedback = screen.getByText('Fix Required').closest('[role="alert"]') as HTMLElement;
    expect(within(validationFeedback).getByText('Line 1: expiry month/year is invalid')).toBeVisible();
    expect(api.updatePharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
    await screen.findByText('Unfinished invoice saved to the server. Missing fields are allowed; stock has not changed.');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save draft' })).toBeEnabled());
    fireEvent.change(screen.getByLabelText('Expiry'), { target: { value: '12/2027' } });
    expect(screen.queryByRole('button', { name: 'Confirm line 1 expiry checked' })).not.toBeInTheDocument();
    expect(verifyOf(lineRow())).toBeEnabled();
    fireEvent.click(verifyOf(lineRow())!);
    expect(screen.getByLabelText('Expiry')).toBeValid();
    fireEvent.change(screen.getByLabelText('Expiry'), { target: { value: '12' } });
    expect(screen.getByLabelText('Expiry')).toBeInvalid();
    expect(lineRow()).toHaveAttribute('data-status', 'open');
    await expectFinalBlocked();
    expect(verifyOf(lineRow())).toBeDisabled();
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

  describe('the action bar names the next step', () => {
    const scannedWithChecks = (flags: string[]) => ({ ...draftInvoice, status: 'OCR_REVIEW_REQUIRED', unresolvedOcrFlags: flags.length, items: [{ ...draftInvoice.items[0], ocrFlags: flags }] });
    const mainButton = () => bar().querySelector('[data-purchase-next-step]') as HTMLButtonElement;
    const settled = () => waitFor(() => expect(mainButton()).not.toHaveAttribute('aria-disabled'), { timeout: 3_000 });
    const noWrites = () => {
      expect(api.updatePharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
      expect(api.reviewPharmacyPurchaseInvoice).not.toHaveBeenCalled();
      expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
    };

    it('stays pinned, names the next row to verify, then the final action once every row is verified, and a press straight after the change posts nothing', async () => {
      renderSavedInvoice(); await editSelectedInvoice();
      expect(bar()).toHaveClass('sticky', '-bottom-4', 'md:-bottom-6');
      await settled();
      expect(mainButton()).toHaveAccessibleName('Next to verify · 2 left');
      expect(mainButton()).toHaveAttribute('data-purchase-next-step', 'next-row');
      await waitFor(() => expect(verifyOf(lineRow())).toBeEnabled());
      fireEvent.click(verifyOf(headerRow())!);
      expect(mainButton()).toHaveAccessibleName('Next to verify · 1 left');
      fireEvent.click(verifyOf(lineRow())!);
      await waitFor(() => expect(mainButton()).toHaveAccessibleName('Confirm reviewed values & add stock'));
      expect(mainButton()).toHaveAttribute('data-purchase-next-step', 'final');
      expect(mainButton()).toHaveAttribute('aria-disabled', 'true');
      fireEvent.click(mainButton());
      fireEvent.keyDown(mainButton(), { key: 'Enter' });
      expect(screen.getByRole('status', { name: 'Stock status' })).toHaveTextContent('Stock not added');
      noWrites();
      expect(bar()).toHaveClass('sticky');
    });

    it('names the totals check between the last row and the final action', async () => {
      renderSavedInvoice({ ...draftInvoice, netPayable: 130 }); await editSelectedInvoice();
      await waitFor(() => { verifyAllRows(); expect(mainButton()).toHaveAttribute('data-purchase-next-step', 'check-totals'); });
      expect(mainButton()).toHaveAccessibleName('Check totals');
      expect(document.getElementById('purchase-posting-guidance')).toHaveTextContent('2 of 2 rows verified · totals differ: Net payable');
      await settled();
      fireEvent.click(mainButton());
      expect(screen.getByLabelText('Reported Net payable')).toHaveFocus();
      fireEvent.change(screen.getByLabelText('Reported Net payable'), { target: { value: '112' } });
      await waitFor(() => expect(mainButton()).toHaveAccessibleName('Confirm reviewed values & add stock'));
      noWrites();
    });

    describe('saved totals issues the current values already satisfy', () => {
      const staleTotals = (extra: string[] = []) => ({ ...draftInvoice, status: 'RECONCILIATION_FAILED',
        reconciliationIssues: ['Header GST mismatch: CGST+SGST+IGST is 12, supplied total GST is 0', 'Line GST sum 12 does not match header GST 0', 'Line 1: line total mismatch, taxable plus GST is 112', ...extra] });
      const correctButtons = () => screen.queryAllByRole('button', { name: /^Correct (invoice totals|line \d+ product amounts)$/ });

      it('offers the final action, not a next check, and lists no stale correction button', async () => {
        renderSavedInvoice(staleTotals()); await editSelectedInvoice();
        await walkToFinal();
        await settled();
        expect(mainButton()).toHaveAccessibleName('Confirm reviewed values & add stock');
        expect(correctButtons()).toHaveLength(0);
        noWrites();
      });

      it('still lists an issue the values do not satisfy, and any other issue text', async () => {
        renderSavedInvoice({ ...staleTotals(['Something the server added']), items: [{ ...draftInvoice.items[0], lineTotal: 150 }] });
        await editSelectedInvoice();
        await settled();
        verifyAllRows();
        expect(verifyOf(lineRow())).toBeDisabled();
        expect(mainButton()).toHaveAccessibleName(/^Next to verify · \d+ left$/);
        expect(correctButtons().length).toBeGreaterThan(0);
        noWrites();
      });

      it('leaves the saved issues unchanged and shows no green evidence for a hidden issue', async () => {
        const invoice = staleTotals();
        renderSavedInvoice(invoice); await editSelectedInvoice();
        await settled();
        expect(invoice.reconciliationIssues).toHaveLength(3);
        expect(totalsRow()).toHaveAttribute('data-status', 'agree');
        expect(rowsLeft()).toBe(2);
        expect(screen.queryAllByRole('group').filter(row => row.dataset.status === 'verified')).toHaveLength(0);
      });
    });

    it('lets the final action run once the main button has settled', async () => {
      api.reviewPharmacyPurchaseInvoice.mockResolvedValue({ ...draftInvoice, status: 'REVIEWED' });
      renderSavedInvoice(); await editSelectedInvoice();
      await walkToFinal();
      expect(mainButton()).toHaveAttribute('aria-disabled', 'true');
      await settled();
      expect(mainButton()).toBeEnabled();
      fireEvent.click(mainButton());
      await waitFor(() => expect(api.reviewPharmacyPurchaseInvoice).toHaveBeenCalledTimes(1));
    });

    it('goes to the first red cell of the next row to verify from the main button and from Previous, verifying and writing nothing', async () => {
      renderSavedInvoice(scannedWithChecks(['uncertain_batchNumber', 'uncertain_hsnCode'])); await editSelectedInvoice();
      await waitFor(() => expect(within(lineRow()).getByText(/^In inventory/)).toBeVisible());
      await settled();
      expect(mainButton()).toHaveAccessibleName('Next to verify · 2 left');
      expect(screen.getByRole('button', { name: 'Previous' })).toBeVisible();
      fireEvent.click(mainButton());
      expect(screen.getByLabelText('Distributor')).toHaveFocus();
      fireEvent.click(mainButton());
      expect(screen.getByLabelText('Batch')).toHaveFocus();
      fireEvent.click(screen.getByRole('button', { name: 'Previous' }));
      expect(document.activeElement).toBe(headerRow());
      expect(rowsLeft()).toBe(2);
      expect(screen.getByLabelText('Batch')).toHaveValue('AZT2401');
      noWrites();
    });

    describe('when the bill\'s reading is replaced', () => {
      it('starts every row at needs verification again after a rescan replaces the reading', async () => {
        api.getPharmacyPurchaseInvoices.mockResolvedValue({ data: [draftInvoice] });
        (global.fetch as jest.Mock).mockResolvedValue({ ok: true, json: async () => ({ draft: { ...draftInvoice, invoiceNumber: 'REPLACEMENT-002', invoiceDate: '2026-05-01', goodsReceivedDate: '2026-05-02' } }) });
        renderSavedInvoice(); await editSelectedInvoice();
        await walkToFinal();
        expect(rowsLeft()).toBe(0);
        fireEvent.click(screen.getByText('Replace invoice file'));
        fireEvent.change(screen.getByLabelText('Upload invoice PDF or image'), { target: { files: [new File(['synthetic'], 'replacement.pdf', { type: 'application/pdf' })] } });
        fireEvent.click(screen.getByRole('button', { name: 'Scan bill' }));
        await screen.findByDisplayValue('REPLACEMENT-002');
        expect(rowsLeft()).toBe(2);
        await waitFor(() => expect(mainButton()).toHaveAttribute('data-purchase-next-step', 'next-row'));
        expect(mainButton()).toHaveTextContent('Next to verify · 2 left');
        noWrites();
      });

      it('starts every row at needs verification again after a saved unfinished intake replaces the reading', async () => {
        const line = { localId: 'restored-1', serialNumber: '1', productName: 'Azithral 500 Tablet', manufacturer: 'Alembic', packSize: 'Strip of 3', packUnitType: 'Strip', hsnCode: '3004', batchNumber: 'AZT2401',
          expiryMonth: '12', expiryYear: '2027', quantityPurchased: '1', freeQuantity: '0', mrp: '120', oldMrp: '', discountPercent: '0', specialDiscountPercent: '0', schemeAmount: '0', purchaseRate: '100',
          cgstPercent: '6', sgstPercent: '6', igstPercent: '0', ocrConfidence: '', ocrFlags: '' };
        const header = { distributorName: 'Apex Distributors', distributorAddress: '', distributorGstin: '36ABCDE1234F1Z1', distributorDlNo: 'DL-TEST', distributorFoodLicense: '', invoiceNumber: 'RESTORED-007', invoiceDate: '2026-05-01',
          goodsReceivedDate: '2026-05-02', billType: 'CASH', dueDate: '', eWayBillNo: '', casesTransport: '', lrNo: '', salesmanName: '', salesmanContact: '', buyerCode: '', doctorNameOrRegNo: '', urcCode: '', handwrittenNotes: '',
          source: 'OCR', tradeDiscount: '0', specialDiscount: '0', cashDiscount: '0', damageAdjustment: '0', visibilityAmount: '0', creditDebitAdjustment: '0', tcsAmount: '0', rounding: '0' };
        api.get.mockImplementation((async (url: string) => url === '/inventory/workspace/intake'
          ? [{ id: 'intake-1', requestKey: 'restored-key', version: 1, updatedAt: '2026-11-03T00:00:00Z', documentIds: [], payload: { header, lines: [line], headerFlags: 'independent_read_disagrees_invoiceNumber=APX-003' } }]
          : []) as any);
        render(<PurchaseInvoiceWorkbench importedDraft={{ draft: { ...draftInvoice, invoiceDate: '2026-05-01', goodsReceivedDate: '2026-05-02' } }} />);
        await screen.findByDisplayValue('APX-001');
        await walkToFinal();
        expect(rowsLeft()).toBe(0);
        fireEvent.click(await screen.findByRole('button', { name: /^RESTORED-007 · / }));
        await screen.findByDisplayValue('RESTORED-007');
        expect(rowsLeft()).toBe(2);
        await waitFor(() => expect(mainButton()).toHaveAttribute('data-purchase-next-step', 'next-row'));
        noWrites();
      });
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

  it('keeps reviewed commit-only guidance free of editor permission blockers', async () => {
    mockPurchaseAccess = { read: true, create: false, review: false, commit: true, automate: false };
    renderSavedInvoice({ ...draftInvoice, status: 'REVIEWED' });
    const addStock = await screen.findByRole('button', { name: 'Add stock' });
    expect(addStock).toBeEnabled();
    const actions = screen.getByRole('region', { name: 'Invoice actions' });
    expect(actions).not.toHaveTextContent('requires create and review permissions');
  });

  it('lets a review-only operator review the saved revision without editing or posting', async () => {
    mockPurchaseAccess = { read: true, create: false, review: true, commit: false, automate: false };
    api.reviewPharmacyPurchaseInvoice.mockResolvedValue({ ...draftInvoice, status: 'REVIEWED' });
    renderSavedInvoice();
    await editSelectedInvoice();
    expect(screen.getByLabelText('Batch')).toHaveAttribute('readonly');
    expect(screen.queryByRole('button', { name: 'Mark Reviewed' })).not.toBeInTheDocument();
    const review = await reviewOnlyConfirmation();
    const actions = screen.getByRole('region', { name: 'Invoice actions' });
    expect(actions).toHaveTextContent(/saves review; stock stays unchanged/);
    expect(actions).not.toHaveTextContent('requires create and review permissions');
    fireEvent.click(review);
    await waitFor(() => expect(api.reviewPharmacyPurchaseInvoice).toHaveBeenCalledWith('pinv-1', expect.objectContaining({ expectedUpdatedAt: draftInvoice.updatedAt })));
    expect(api.updatePharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
  });

  it('never focuses a removed row: after the focused row is removed, the next step goes to a row that is still there', async () => {
    const flagged = (extra: object) => ({ ...draftInvoice.items[0], ocrFlags: ['uncertain_batchNumber'], ...extra });
    renderSavedInvoice({ ...draftInvoice, unresolvedOcrFlags: 2, items: [flagged({}), flagged({ id: 'line-2', batchNumber: 'SECOND' })] });
    await editSelectedInvoice();
    await waitFor(() => expect(within(lineRow(2)).getByText(/^In inventory/)).toBeVisible());
    fireEvent.click(nextStepButton()!);
    fireEvent.click(nextStepButton()!);
    expect(within(lineRow(1)).getByLabelText('Batch')).toHaveFocus();
    fireEvent.click(within(lineRow(1)).getByRole('button', { name: 'Remove line 1' }));
    expect(screen.getAllByLabelText('Batch')).toHaveLength(1);
    expect(screen.getByLabelText('Batch')).toHaveValue('SECOND');
    fireEvent.click(nextStepButton()!);
    expect((document.activeElement as HTMLElement).closest('[data-review-row]')).not.toBeNull();
    expect(rowsLeft()).toBe(2);
    expect(api.updatePharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
  });

  it('never assigns a saved line-index blocker to another row after removal', async () => {
    renderSavedInvoice({ ...draftInvoice, reconciliationIssues: ['Line 1: purchaseRate must be positive'], items: [
      draftInvoice.items[0], { ...draftInvoice.items[0], id: 'line-2', batchNumber: 'SECOND', ocrFlags: ['uncertain_hsnCode'] },
    ] });
    await editSelectedInvoice();
    expect(rowsLeft()).toBe(3);
    fireEvent.click(within(lineRow(1)).getByRole('button', { name: 'Remove line 1' }));
    expect(screen.getByLabelText('Batch')).toHaveValue('SECOND');
    await settle();
    expect(rowsLeft()).toBe(2);
    fireEvent.click(nextStepButton()!);
    expect(screen.getByLabelText('Distributor')).toHaveFocus();
    fireEvent.click(nextStepButton()!);
    expect(screen.getByLabelText('HSN')).toHaveFocus();
    expect(screen.getByLabelText('Rate')).not.toHaveFocus();
    expect(verifyOf(lineRow())).toBeEnabled();
  });

  it('provides current-row validation navigation without an OCR flag', async () => {
    renderSavedInvoice({ ...draftInvoice, items: [{ ...draftInvoice.items[0], expiryMonth: 13 }] });
    await editSelectedInvoice();
    await waitFor(() => expect(within(lineRow()).getByText(/^In inventory/)).toBeVisible());
    fireEvent.click(verifyOf(headerRow())!);
    fireEvent.click(nextStepButton()!);
    expect(screen.getByLabelText('Expiry')).toHaveFocus();
    expect(verifyOf(lineRow())).toBeDisabled();
    await expectFinalBlocked();
  });

  it('keeps a genuinely expired batch from final review with its reason, without changing its saved values', async () => {
    renderSavedInvoice({ ...draftInvoice, items: [{ ...draftInvoice.items[0], expiryMonth: 1, expiryYear: 2020 }] });
    await editSelectedInvoice();
    await walkToFinal();
    expect(screen.getByRole('button', { name: 'Confirm reviewed values & add stock' })).toBeDisabled();
    expect(document.getElementById('purchase-posting-guidance')).toHaveTextContent('Line 1: expired batches can be saved for correction but cannot be reviewed or committed');
    expect(screen.getByLabelText('Expiry')).toHaveValue('01/2020');
    expect(screen.getByLabelText('Batch')).toHaveValue('AZT2401');
    fireEvent.change(screen.getByLabelText('Expiry'), { target: { value: '01/2031' } });
    await reviewConfirmation();
    expect(api.updatePharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
    expect(api.reviewPharmacyPurchaseInvoice).not.toHaveBeenCalled();
    expect(api.commitPharmacyPurchaseInvoiceStock).not.toHaveBeenCalled();
  });

  it('focuses the affected row for a combined amount error and retains its full explanation', async () => {
    renderSavedInvoice({ ...draftInvoice, items: [draftInvoice.items[0], {
      ...draftInvoice.items[0], id: 'line-2', batchNumber: 'SECOND', quantityPurchased: 0, freeQuantity: 0,
    }] });
    await editSelectedInvoice();
    await waitFor(() => expect(verifyOf(lineRow(1))).toBeEnabled());
    await waitFor(() => expect(within(lineRow(2)).getByText(/^In inventory/)).toBeVisible());
    fireEvent.click(verifyOf(headerRow())!);
    fireEvent.click(verifyOf(lineRow(1))!);
    fireEvent.click(nextStepButton()!);
    expect(within(lineRow(2)).getByLabelText('Paid Qty').closest('[data-review-row]')).toBe(lineRow(2));
    expect(lineRow(2).contains(document.activeElement)).toBe(true);
    expect(verifyOf(lineRow(2))).toBeDisabled();
    expect(verifyOf(lineRow(2))).toHaveAttribute('title', expect.stringContaining('Line 2: purchased plus free quantity must be greater than zero'));
    expect(screen.getAllByLabelText('Batch')[1]).toHaveValue('SECOND');
    expect(api.updatePharmacyPurchaseInvoiceDraft).not.toHaveBeenCalled();
  });

  it('keeps a direct retry above the table when catalogue checking fails with no field checks', async () => {
    const checkWith = api.suggestPharmacyPurchaseMasterMatches.getMockImplementation()!;
    let offline = true;
    api.suggestPharmacyPurchaseMasterMatches.mockImplementation(async (request: any) => { if (offline) throw new Error('Catalogue unavailable'); return checkWith(request); });
    renderSavedInvoice();
    await editSelectedInvoice();
    const retry = await screen.findByRole('button', { name: 'Retry product check' });
    expect(verifyOf(lineRow())).toBeDisabled();
    expectPostingBlocked();
    offline = false;
    fireEvent.click(retry);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Retry product check' })).not.toBeInTheDocument());
    await waitFor(() => expect(verifyOf(lineRow())).toBeEnabled());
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

    const cellOf = (label: string) => (screen.getByLabelText(label) as HTMLElement).closest<HTMLElement>('[data-review-cell-box]')!;
    const retype = (label: string, value: string) => { const cell = screen.getByLabelText(label); fireEvent.change(cell, { target: { value } }); fireEvent.blur(cell); };
    const undoIn = (label: string) => within(cellOf(label)).getByRole('button', { name: 'undo' });

    it('shows the first read struck, a learned note and an undo link in the cell, and undoes straight away while every value is still what the lesson wrote', async () => {
      render(<PurchaseInvoiceWorkbench importedDraft={learnedDraft()} />);
      await screen.findByDisplayValue('APX-001');
      expect(within(cellOf('Product')).getByText('AZITHRAL 500')).toBeVisible();
      expect(within(cellOf('Product')).getByText('learned')).toBeVisible();
      fireEvent.click(undoIn('Product'));
      await waitFor(() => expect(screen.getByLabelText('Product')).toHaveValue('AZITHRAL 500'));
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      expect(screen.getByLabelText('Manufacturer (optional)')).toHaveValue('');
    });

    it('lists the hand edits and replaces them only after the reviewer agrees', async () => {
      render(<PurchaseInvoiceWorkbench importedDraft={learnedDraft()} />);
      await screen.findByDisplayValue('APX-001');
      retype('Manufacturer (optional)', 'Alembic Pharma');
      fireEvent.click(undoIn('Product'));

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
      retype('Manufacturer (optional)', 'Alembic Pharma');
      fireEvent.click(undoIn('Product'));
      fireEvent.click(within(await screen.findByRole('alertdialog', { name: 'Replace your edits?' })).getByRole('button', { name: 'Cancel' }));

      await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
      expect(screen.getByLabelText('Product')).toHaveValue('Azithral 500 Tablet');
      expect(screen.getByLabelText('Manufacturer (optional)')).toHaveValue('Alembic Pharma');
      expect(undoIn('Product')).toBeInTheDocument();
    });

    it('asks before an undo overwrites a supplier name the reviewer retyped', async () => {
      render(<PurchaseInvoiceWorkbench importedDraft={{ draft: {
        ...draftInvoice, invoiceDate: '2026-05-01', goodsReceivedDate: '2026-05-02',
        learnedCorrections: [{ field: 'distributorName', from: 'APEX DISTRIBUTER', to: 'Apex Distributors', support: 2, tier: 'APPLY',
          restore: { distributorName: 'APEX DISTRIBUTER' }, applied: { distributorName: 'Apex Distributors' }, restoreFlags: [] }],
      } }} />);
      await screen.findByDisplayValue('APX-001');
      retype('Distributor', 'Apex Pharma');
      fireEvent.click(undoIn('Distributor'));
      expect(await screen.findByRole('alertdialog', { name: 'Replace your edits?' })).toHaveTextContent('Supplier name: “Apex Pharma” → “APEX DISTRIBUTER”');
    });
  });

  describe('product checks on the table', () => {
    it('says a product the check could not answer is not checked, and offers the retry', async () => {
      api.suggestPharmacyPurchaseMasterMatches.mockResolvedValue({ matches: [] });
      renderSavedInvoice();
      await editSelectedInvoice();
      const line = await screen.findByRole('group', { name: /^Line 1 · / });
      expect(await within(line).findByText('Not checked against inventory yet')).toBeVisible();
      expect(within(line).queryByText('Checking inventory…')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Retry product check' })).toBeEnabled();
      expect(within(line).getByRole('button', { name: 'Verify line 1' })).toBeDisabled();
    });

    it('lands Fix products on the first product cell whose check is not ready', async () => {
      api.suggestPharmacyPurchaseMasterMatches.mockImplementation(async ({ items }: any) => ({ matches: items.map((item: any, lineIndex: number) => ({ lineIndex, ocr: item, candidates: [], recommendedAction: 'CREATE_NEW', catalogueResolution: { state: 'missing' } })) }));
      renderSavedInvoice();
      await editSelectedInvoice();
      const line = await screen.findByRole('group', { name: /^Line 1 · / });
      await within(line).findByText('Not in inventory');
      fireEvent.click(await screen.findByRole('button', { name: 'Fix products on this invoice' }));
      await waitFor(() => expect(within(line).getByLabelText('Product')).toHaveFocus());
    });
  });

  describe('a fresh scan of a bill that printed no totals', () => {
    const ALL = ['grossAmount', 'taxableAmount', 'totalCgst', 'totalSgst', 'totalIgst', 'totalGst', 'netPayable'];
    /** The draft as the server sends it: every total it did not read is filled with its calculation. */
    const scanned = {
      distributorName: 'Apex Distributors', distributorGstin: '36ABCDE1234F1Z1', distributorDlNo: 'DL-TEST', invoiceNumber: 'APX-001',
      invoiceDate: '2026-05-01', goodsReceivedDate: '2026-05-02', billType: 'CASH', source: 'OCR',
      grossAmount: 100, taxableAmount: 100, totalCgst: 0, totalSgst: 0, totalIgst: 0, totalGst: 12, netPayable: 112,
      ocrFlags: ['missing_netPayable', 'missing_taxableAmount'],
      items: [{ ...draftInvoice.items[0], ocrConfidence: 0.99, ocrFlags: [] }],
    };
    const extraction = (totalsNotPrinted?: string[]) => ({ fileName: 'apex.pdf', pageCount: 1, includedPageCount: 1, flags: [], ...(totalsNotPrinted ? { totalsNotPrinted } : {}) });
    const totalsStatus = () => within(totalsRow()).getByRole('status');

    function scan(response: Record<string, unknown>, automate = false) {
      (global.fetch as jest.Mock).mockResolvedValue({ ok: true, status: 200, json: async () => response });
      const view = render(<PurchaseInvoiceWorkbench />);
      fireEvent.change(screen.getByLabelText('Upload invoice PDF or image'), { target: { files: [new File(['synthetic'], 'apex.pdf', { type: 'application/pdf' })] } });
      if (automate) importAutomatically();
      else fireEvent.click(screen.getByRole('button', { name: 'Scan bill' }));
      return view;
    }

    const zeroRated = { ...scanned, totalGst: 0, netPayable: 100, items: [{ ...scanned.items[0], cgstPercent: 0, sgstPercent: 0, gstAmount: 0, lineTotal: 100 }] };

    it.each([['12% GST', scanned], ['0% GST', zeroRated]])('has no printed totals to compare on first open of a bill with %s lines', async (_case, draft) => {
      scan({ draft, extraction: extraction(ALL) });
      await findLineRow(1);
      await waitFor(() => expect(totalsStatus()).toHaveTextContent('No printed totals to compare'));
      expect(totalsRow()).toHaveAttribute('data-status', 'differ');
      await settle();
      expect(totalsStatus()).toHaveTextContent('No printed totals to compare');
      expect(within(totalsRow()).getByLabelText('Reported Net payable')).toHaveValue('');
    });

    it('names the scan\'s flags in words in the scan summary and the header, never by key', async () => {
      const { container } = scan({ draft: { ...scanned, ocrFlags: [...scanned.ocrFlags, 'independent_read_disagrees_netPayable=112'] }, extraction: extraction(ALL) });
      await findLineRow(1);
      expect(await screen.findAllByText('Net payable is missing.')).not.toHaveLength(0);
      const words: string[] = [];
      const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) if (!node.parentElement?.closest('textarea, [data-field-mirror], option, script')) words.push(node.textContent ?? '');
      expect(words.filter(text => /\b[a-z]+_[A-Za-z_]+\b|\b(?:netPayable|taxableAmount)\b/.test(text))).toEqual([]);
    });

    it('agrees when the bill printed only its net payable and that net matches', async () => {
      scan({ draft: { ...scanned, ocrFlags: ['missing_taxableAmount'] }, extraction: extraction(ALL.filter(key => key !== 'netPayable')) });
      await findLineRow(1);
      await waitFor(() => expect(totalsStatus()).toHaveTextContent('Totals agree with the bill'));
      expect(totalsStatus()).toHaveTextContent(/^Totals agree with the bill\s*Net payable$/);
      expect(within(totalsRow()).getByLabelText('Reported Net payable')).toHaveValue('112.00');
      expect(within(totalsRow()).getByLabelText('Reported Gross')).toHaveValue('');
    });

    it('reads a scan that names no unprinted totals as it always did', async () => {
      scan({ draft: { ...scanned, totalCgst: 6, totalSgst: 6, ocrFlags: [] }, extraction: extraction() });
      await findLineRow(1);
      await waitFor(() => expect(totalsStatus()).toHaveTextContent('Totals agree with the bill'));
      expect(totalsStatus()).toHaveTextContent('gross, taxable, GST and net');
    });

    it('still has none to compare after the tab reloads', async () => {
      const view = scan({ draft: scanned, extraction: extraction(ALL) });
      await findLineRow(1);
      await waitFor(() => expect(totalsStatus()).toHaveTextContent('No printed totals to compare'));
      expect(JSON.parse(sessionStorage.getItem('purchase-intake:branch-1:user-1:new')!).originalAmounts).toMatchObject({ grossAmount: null, totalGst: null, netPayable: null });
      view.unmount();
      render(<PurchaseInvoiceWorkbench />);
      await findLineRow(1);
      await waitFor(() => expect(totalsStatus()).toHaveTextContent('No printed totals to compare'));
    });

    it('saves which totals the bill did not print beside the invoice, so it reopens with none to compare', async () => {
      scan({ draft: scanned, extraction: extraction(ALL) });
      await findLineRow(1);
      await waitFor(() => expect(totalsStatus()).toHaveTextContent('No printed totals to compare'));
      fireEvent.click(screen.getByRole('button', { name: /^Save draft$/ }));
      await screen.findByText(/Invoice APX-001 saved/);
      const record = api.post.mock.calls.find(([url, body]) => url === '/inventory/workspace/intake' && (body as { requestKey?: string } | undefined)?.requestKey === 'review:pinv-1');
      expect(record?.[1]).toEqual(expect.objectContaining({ payload: expect.objectContaining({ totalsNotPrinted: ALL }) }));
    });

    it('has none to compare for a scan that arrives from Gmail', async () => {
      render(<PurchaseInvoiceWorkbench importedDraft={{ draft: { ...scanned, source: 'GMAIL' }, extraction: extraction(ALL) }} />);
      await findLineRow(1);
      await waitFor(() => expect(totalsStatus()).toHaveTextContent('No printed totals to compare'));
    });

    it('has none to compare when an automatic import saves the bill for review', async () => {
      const saved = { ...draftInvoice, ...scanned, id: 'pinv-1', status: 'OCR_REVIEW_REQUIRED', invoiceDate: '2026-05-01T00:00:00.000Z', goodsReceivedDate: '2026-05-02T00:00:00.000Z', items: draftInvoice.items };
      api.getPharmacyPurchaseInvoiceById.mockResolvedValue(saved);
      scan({ draft: scanned, extraction: extraction(ALL), invoice: saved, automation: { status: 'SAVED_FOR_REVIEW', issues: ['Line 1: check it'] } }, true);
      await findLineRow(1);
      await waitFor(() => expect(totalsStatus()).toHaveTextContent('No printed totals to compare'));
    });
  });

  describe('verified rows across Save draft', () => {
    const before = '2026-12-01T08:00:00.000Z';
    const after = '2026-12-01T09:00:00.000Z';
    const twoLines = {
      ...draftInvoice, updatedAt: before, grossAmount: 200, taxableAmount: 200, totalGst: 24, netPayable: 224,
      items: [draftInvoice.items[0], { ...draftInvoice.items[0], id: 'line-2', lineNumber: 2, productName: 'Dolo 650 Tablet', batchNumber: 'DL650A' }],
    };
    const saved = { ...twoLines, updatedAt: after };
    const sessionKey = 'purchase-intake:branch-1:user-1:pinv-1';
    let stored: any;
    const sidecarWrites = () => api.post.mock.calls.filter(([url, body]: any[]) => url === '/inventory/workspace/intake' && body?.requestKey === 'review:pinv-1');
    const statuses = () => [headerRow(), lineRow(1), lineRow(2)].map(row => row.dataset.status);
    const allGreen = () => waitFor(() => expect(statuses()).toEqual(['verified', 'verified', 'verified']));
    async function allRed() {
      await settle();
      await waitFor(() => expect(lineRow(2)).toBeInTheDocument());
      await settle();
      expect(statuses().filter(status => status === 'verified')).toEqual([]);
    }

    beforeEach(() => {
      stored = null;
      api.get.mockImplementation(async (url: string) => url === '/inventory/workspace/intake/review/pinv-1' ? { record: stored } : []);
      api.post.mockImplementation(async (url: string, body: any) => {
        if (url !== '/inventory/workspace/intake') return {};
        if (body.requestKey === 'review:pinv-1') {
          if ((stored?.version ?? undefined) !== body.version) throw new Error('The recovered intake draft changed in another tab. Reload before saving.');
          stored = { ...body, id: 'review-1', version: (stored?.version ?? 0) + 1 };
          return stored;
        }
        return { ...body, id: 'intake-1', version: 1 };
      });
      api.updatePharmacyPurchaseInvoiceDraft.mockResolvedValue(saved);
    });

    async function verifyAndSave() {
      const view = renderSavedInvoice(twoLines);
      await editSelectedInvoice();
      await waitFor(() => { verifyAllRows(); expect(statuses()).toEqual(['verified', 'verified', 'verified']); });
      fireEvent.click(screen.getByRole('button', { name: /^Save draft$/ }));
      await screen.findByText(/Invoice APX-001 saved/);
      return view;
    }

    /** A fresh browser context: nothing in sessionStorage, the bill opened by its id as Recent invoices does. */
    async function reopenElsewhere(view: { unmount(): void }, invoice: any = saved) {
      view.unmount();
      sessionStorage.clear();
      api.getPharmacyPurchaseInvoiceById.mockResolvedValue(invoice);
      render(<PurchaseInvoiceWorkbench invoiceId="pinv-1" />);
      await editSelectedInvoice();
    }

    it('keeps 3 verified rows green when the saved bill is reopened in a new browser', async () => {
      const view = await verifyAndSave();
      expect(sidecarWrites()).toHaveLength(1);
      expect(sidecarWrites()[0][1]).toEqual(expect.objectContaining({ invoiceId: 'pinv-1', payload: expect.objectContaining({ version: 1, revision: after }) }));
      await reopenElsewhere(view);
      await allGreen();
    });

    it('reads the saved checks when a recovered tab confirms its revision', async () => {
      const view = await verifyAndSave();
      const recovered = JSON.parse(sessionStorage.getItem(sessionKey)!);
      delete recovered.evidence;
      view.unmount();
      sessionStorage.setItem(sessionKey, JSON.stringify(recovered));
      api.getPharmacyPurchaseInvoiceById.mockResolvedValue(saved);
      render(<PurchaseInvoiceWorkbench invoiceId="pinv-1" />);
      await allGreen();
    });

    it.each([
      ['the invoice was saved again since', (record: any) => record, { ...saved, updatedAt: '2026-12-01T10:00:00.000Z' }],
      ['the record has an unknown version', (record: any) => ({ ...record, payload: { ...record.payload, version: 2 } }), saved],
      ['the record is unreadable', (record: any) => ({ ...record, payload: 'not a record' }), saved],
    ])('opens every row needing verification when %s', async (_case, alter, invoice) => {
      const view = await verifyAndSave();
      stored = alter(stored);
      await reopenElsewhere(view, invoice);
      await allRed();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('still saves the bill when the checks cannot be saved, says so, and reopens every row needing verification', async () => {
      api.post.mockImplementation(async (url: string, body: any) => {
        if (body?.requestKey === 'review:pinv-1') throw new Error('Network unavailable');
        return url === '/inventory/workspace/intake' ? { ...body, id: 'intake-1', version: 1 } : {};
      });
      const view = await verifyAndSave();
      expect(api.updatePharmacyPurchaseInvoiceDraft).toHaveBeenCalledTimes(1);
      expect(screen.getByText(/Invoice APX-001 saved\. Stock not added\..*Review checks were not saved, so rows will need verifying again and totals checking against the bill when this bill is reopened\./)).toBeInTheDocument();
      await reopenElsewhere(view);
      await allRed();
    });

    describe('a bill that printed no totals', () => {
      const totalsStatus = () => within(totalsRow()).getByRole('status');
      const noTotals = () => waitFor(() => {
        expect(totalsStatus()).toHaveTextContent('No printed totals to compare');
        expect(totalsRow()).toHaveAttribute('data-status', 'differ');
      });

      async function saveWithoutTotals(verifyRows: boolean) {
        const view = renderSavedInvoice(twoLines);
        await editSelectedInvoice();
        for (const label of ['Reported Gross', 'Reported Taxable', 'Reported GST total', 'Reported Net payable']) {
          fireEvent.change(within(totalsRow()).getByLabelText(label), { target: { value: '' } });
        }
        await noTotals();
        if (verifyRows) await waitFor(() => { verifyAllRows(); expect(statuses()).toEqual(['verified', 'verified', 'verified']); });
        fireEvent.click(screen.getByRole('button', { name: /^Save draft$/ }));
        await screen.findByText(/Invoice APX-001 saved/);
        expect(api.updatePharmacyPurchaseInvoiceDraft).toHaveBeenCalledWith('pinv-1', expect.objectContaining({ netPayable: 224 }));
        return view;
      }

      it.each([['no row', false], ['every row', true]])('still has none to compare when reopened in a new browser with %s verified, until the net is entered', async (_case, verifyRows) => {
        const view = await saveWithoutTotals(verifyRows);
        await reopenElsewhere(view);
        await noTotals();
        await settle();
        await noTotals();
        fireEvent.change(screen.getByLabelText('Reported Net payable'), { target: { value: '224' } });
        expect(totalsStatus()).toHaveTextContent('Totals agree with the bill');
      });

      it('still has none to compare for a user who can review but not create', async () => {
        const view = await saveWithoutTotals(false);
        mockPurchaseAccess = { read: true, create: false, review: true, commit: false, automate: false };
        await reopenElsewhere(view);
        await noTotals();
        await settle();
        await noTotals();
      });

      it('still has none to compare when an intake draft saved from the reopened bill is restored', async () => {
        const view = await saveWithoutTotals(false);
        await reopenElsewhere(view);
        await noTotals();
        fireEvent.change(screen.getAllByLabelText('Product')[1], { target: { value: '' } });
        fireEvent.click(screen.getByRole('button', { name: /^Save draft$/ }));
        await screen.findByText(/Unfinished invoice saved to the server/);
        const intake = api.post.mock.calls.map(([, body]: any[]) => body).filter(body => body?.payload?.originalAmounts).at(-1);
        expect(intake.payload.originalAmounts).toMatchObject({ grossAmount: null, taxableAmount: null, totalGst: null, netPayable: null });

        cleanup();
        sessionStorage.clear();
        api.get.mockImplementation(async (url: string) => url === '/inventory/workspace/intake' ? [{ ...intake, id: 'intake-1', version: 1 }]
          : url === '/inventory/workspace/intake/review/pinv-1' ? { record: stored } : []);
        api.getPharmacyPurchaseInvoiceById.mockResolvedValue(saved);
        render(<PurchaseInvoiceWorkbench intakeId="intake-1" />);
        await findLineRow(2);
        await noTotals();
        await settle();
        await noTotals();
      });
    });

    it('reopens with the saved checks for a user who can review but not create, and writes nothing', async () => {
      const view = await verifyAndSave();
      mockPurchaseAccess = { read: true, create: false, review: true, commit: false, automate: false };
      api.reviewPharmacyPurchaseInvoice.mockResolvedValue({ ...saved, status: 'REVIEWED' });
      await reopenElsewhere(view);
      await allGreen();
      fireEvent.click(await reviewOnlyConfirmation());
      await waitFor(() => expect(api.reviewPharmacyPurchaseInvoice).toHaveBeenCalledWith('pinv-1', expect.objectContaining({ expectedUpdatedAt: after })));
      expect(sidecarWrites()).toHaveLength(1);
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });
  });

  describe('a settled bill opens as the locked table', () => {
    const settled = {
      committed: { ...draftInvoice, status: 'STOCK_COMMITTED', stockCommittedAt: '2026-10-19T00:00:00Z', stockCommitReference: 'LOCKED-VIEW' },
      reviewed: { ...draftInvoice, status: 'REVIEWED' },
      cancelled: { ...draftInvoice, status: 'CANCELLED' },
    };
    const flagged = (invoice: object) => ({ ...invoice, unresolvedOcrFlags: 1, ocrFlags: ['uncertain_distributorGstin'], items: [{ ...draftInvoice.items[0], ocrFlags: ['uncertain_batchNumber'] }],
      documents: [{ id: 'locked-original', fileName: 'locked.pdf', mimeType: 'application/pdf', sizeBytes: 1024 }] });
    const rows = () => [screen.getByRole('group', { name: 'Bill header' }), lineRow()];
    const expectLocked = () => {
      for (const row of rows()) {
        expect(verifyOf(row)).not.toBeInTheDocument();
        expect(within(row).queryByRole('button', { name: /needing verification again|^→|Create as cosmetic|Create new item|Confirm Match/ })).not.toBeInTheDocument();
      }
      expect(screen.getByLabelText('Distributor')).toHaveAttribute('readonly');
      expect(screen.getByLabelText('Batch')).toHaveAttribute('readonly');
      expect(screen.queryByRole('button', { name: /Add line|Remove line/ })).not.toBeInTheDocument();
      expect(screen.queryByText('Saved invoice details')).not.toBeInTheDocument();
    };

    it.each([['committed', 'Posted'], ['reviewed', 'Reviewed']] as const)('shows every row of a %s bill green as %s from the server status, with OCR flags still on it', async (kind, words) => {
      renderSavedInvoice(flagged(settled[kind]));
      await screen.findByRole('status', { name: 'Stock status' });
      await waitFor(() => expect(lineRow()).toHaveAttribute('data-status', kind));
      for (const row of rows()) {
        expect(row).toHaveAttribute('data-status', kind);
        expect(row).toHaveTextContent(words);
        expect(row).not.toHaveTextContent(/Needs verification|Verified|open/);
      }
      expectLocked();
      expect(screen.getByRole('link', { name: /Download original: locked.pdf/ })).toHaveAttribute('href', '/api/pharmacy/purchase-invoices/documents/locked-original');
    });

    it('shows a cancelled bill\'s rows as Cancelled, neither verified nor needing verification', async () => {
      renderSavedInvoice(flagged(settled.cancelled));
      await screen.findByRole('status', { name: 'Stock status' });
      await waitFor(() => expect(lineRow()).toHaveAttribute('data-status', 'cancelled'));
      for (const row of rows()) {
        expect(row).toHaveTextContent('Cancelled');
        expect(row).not.toHaveTextContent(/Needs verification|Verified|Reviewed|Posted/);
      }
      expectLocked();
    });

    it('reads Cancelled on every row right after Reject, from the rejected bill\'s status', async () => {
      const rejected = { ...draftInvoice, status: 'CANCELLED', updatedAt: '2026-09-14T09:00:00.000Z' };
      api.post.mockImplementation(async (url: string) => url === `/pharmacy/purchase-invoices/${draftInvoice.id}/reject` ? rejected : {});
      renderSavedInvoice(draftInvoice);
      await editSelectedInvoice();
      if (!screen.queryByRole('button', { name: 'Reject invoice' })) openMoreOptions();
      fireEvent.click(screen.getByRole('button', { name: 'Reject invoice' }));
      fireEvent.change(await screen.findByLabelText('Why is this invoice being rejected?'), { target: { value: 'Synthetic duplicate' } });
      fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Reject invoice' }));
      expect(await screen.findByText(/Invoice rejected\. No stock was added/)).toBeInTheDocument();
      for (const row of rows()) {
        expect(row).toHaveAttribute('data-status', 'cancelled');
        expect(row).toHaveTextContent('Cancelled');
        expect(row).not.toHaveTextContent(/Needs verification|Verified/);
      }
      expectLocked();
    });

    it('keeps a draft\'s rows needing verification, so only the server status turns a saved bill green', async () => {
      renderSavedInvoice(flagged(draftInvoice));
      await screen.findByRole('status', { name: 'Stock status' });
      await waitFor(() => expect(lineRow()).toHaveAttribute('data-status', 'open'));
      expect(verifyOf(lineRow())).toBeInTheDocument();
    });
  });
});
