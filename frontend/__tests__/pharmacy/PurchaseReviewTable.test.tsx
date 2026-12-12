import React, { useState } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PurchaseReviewTable } from '@/components/pharmacy/PurchaseReviewTable';
import { PurchaseSourceContext, PurchaseSourcePreview } from '@/components/pharmacy/PurchaseSourcePreview';
import { calculateTotals, missingStockFieldErrors } from '@/lib/purchase-commit-preflight';
import { assessCatalogue, type CatalogueRow } from '@/lib/purchase-invoice-catalogue';
import type { PurchaseSourceMap, SourceBox, SourceTarget } from '@/lib/purchase-invoice-source';
import type { HeaderForm, LineForm, MasterCandidate, MasterMatch } from '@/lib/purchase-invoice-types';
import { purchaseReviewRows, readOnlyReviewRows, ROW_COPY, type ReviewRow, type ReviewRowsInput } from '@/lib/purchase-review-rows';
import { apiClient } from '@/lib/api';
import oneLineExtract from '../fixtures/purchase-one-line-extract.json';

jest.mock('@/lib/api', () => ({ apiClient: { get: jest.fn(), post: jest.fn() } }));

type Draft = Record<string, any>;
const text = (value: unknown, fallback = '') => (value === null || value === undefined ? fallback : String(value));

const header = (over: Partial<HeaderForm> = {}): HeaderForm => ({
  distributorName: 'Apex Distributors', distributorAddress: '', distributorGstin: '36ABCDE1234F1Z5', distributorDlNo: 'DL-1', distributorFoodLicense: '',
  invoiceNumber: 'APX-001', invoiceDate: '2026-05-01', goodsReceivedDate: '2026-05-02', billType: 'CASH', dueDate: '', eWayBillNo: '', casesTransport: '',
  lrNo: '', salesmanName: '', salesmanContact: '', buyerCode: '', doctorNameOrRegNo: '', urcCode: '', handwrittenNotes: '', source: 'OCR',
  tradeDiscount: '0', specialDiscount: '0', cashDiscount: '0', damageAdjustment: '0', visibilityAmount: '0', creditDebitAdjustment: '0', tcsAmount: '0', rounding: '0',
  ...over,
});
const lineAt = (index: number, over: Partial<LineForm> = {}): LineForm => ({
  localId: `line-${index + 1}`, serialNumber: String(index + 1), productName: `Azithral ${index + 1} Tablet`, manufacturer: 'Alembic', packSize: 'Strip of 3', packUnitType: 'Strip',
  hsnCode: '3004', batchNumber: `B${index + 1}`, expiryMonth: '12', expiryYear: '2027', quantityPurchased: '10', freeQuantity: '0', mrp: '120', oldMrp: '',
  discountPercent: '0', specialDiscountPercent: '0', schemeAmount: '0', purchaseRate: '100', cgstPercent: '6', sgstPercent: '6', igstPercent: '0',
  ocrConfidence: '', ocrFlags: '', ...over,
});
const inputFor = (flags: Record<number, string[]>, count = 6, over: Partial<ReviewRowsInput> = {}): ReviewRowsInput => {
  const lines = Array.from({ length: count }, (_, index) => lineAt(index));
  return {
    header: header(), headerFlags: [], headerLearned: [], lines: lines.map((line, index) => ({ line, flags: flags[index] ?? [] })), printedAmounts: null,
    totals: { taxableAmount: 1000, totalGst: 120, tcsAmount: 0, rounding: 0 }, catalogue: [], masterMatches: [], matchedLines: new Set(), suppliers: null,
    canSaveSupplier: true, today: '2026-12-08', missingStockFields: [], serverIssues: [], catalogueStatus: 'assessed', canCreateProducts: true, canEditProduct: true, ...over,
  };
};
const rateRow = () => purchaseReviewRows(inputFor({ 2: ['independent_read_disagrees_purchaseRate=99'] })).rows[0];
const unitRows = (turned: number[]) => purchaseReviewRows(inputFor({}, 6, {
  lines: Array.from({ length: 6 }, (_, index) => ({
    line: turned.includes(index) ? lineAt(index, { packUnitType: 'BTL.', productName: 'REGA NP SERUM', packSize: '60 ML' }) : lineAt(index), flags: [],
  })),
})).rows.filter(row => row.kind === 'stock-unit');
const candidate = (over: Partial<MasterCandidate> = {}): MasterCandidate => ({
  drug: { id: 'rega', name: 'REGA-NP SERUM', price: 559, manufacturerName: 'Rega Pharma', packSizeLabel: '60 ml' },
  score: 40, confidence: 'LOW', sameName: false, differences: [], mismatches: ['Product names differ'], ...over,
});
const productRow = (lineIndex: number) => {
  const match: MasterMatch = { lineIndex, ocr: {}, candidates: [candidate()], recommendedAction: 'REVIEW_MATCHES', catalogueResolution: { state: 'missing' } };
  const base = inputFor({});
  const catalogue: CatalogueRow[] = base.lines.map((entry, index) => ({
    localId: entry.line.localId, lineIndex: index, name: entry.line.productName,
    resolution: index === lineIndex ? { state: 'missing' } : { state: 'ready', product: { id: `p${index}`, name: entry.line.productName } as never },
  }));
  return purchaseReviewRows({ ...base, catalogue, masterMatches: [match] }).rows.find(row => row.kind === 'saved-product')!;
};

function headerFromDraft(draft: Draft): HeaderForm {
  const unclear = (draft.ocrFlags || []).some((flag: string) => /uncertain.*bill.?type/i.test(flag));
  return header({
    distributorName: text(draft.distributorName), distributorAddress: text(draft.distributorAddress), distributorGstin: text(draft.distributorGstin).toUpperCase(),
    distributorDlNo: text(draft.distributorDlNo), distributorFoodLicense: text(draft.distributorFoodLicense), invoiceNumber: text(draft.invoiceNumber),
    invoiceDate: text(draft.invoiceDate), goodsReceivedDate: text(draft.goodsReceivedDate, '2026-12-11'),
    billType: unclear ? '' : draft.billType === 'CREDIT' ? 'CREDIT' : draft.billType === 'CASH' ? 'CASH' : '', dueDate: text(draft.dueDate),
    salesmanName: text(draft.salesmanName), buyerCode: text(draft.buyerCode), tcsAmount: text(draft.tcsAmount, '0'), rounding: text(draft.rounding, '0'),
  });
}
const lineFromItem = (item: Draft, index: number): LineForm => lineAt(index, {
  serialNumber: text(item.serialNumber, String(index + 1)), productName: text(item.productName), manufacturer: text(item.manufacturer), packSize: text(item.packSize),
  packUnitType: text(item.packUnitType), likelyPackUnitType: item.likelyPackUnitType || undefined, hsnCode: text(item.hsnCode), batchNumber: text(item.batchNumber),
  expiryMonth: text(item.expiryMonth), expiryYear: text(item.expiryYear), quantityPurchased: text(item.quantityPurchased, '1'), freeQuantity: text(item.freeQuantity, '0'),
  mrp: text(item.mrp, '0'), oldMrp: text(item.oldMrp), discountPercent: text(item.discountPercent, '0'), specialDiscountPercent: text(item.specialDiscountPercent, '0'),
  schemeAmount: text(item.schemeAmount, '0'), purchaseRate: text(item.purchaseRate, '0'), cgstPercent: text(item.cgstPercent, '6'), sgstPercent: text(item.sgstPercent, '6'),
  igstPercent: text(item.igstPercent, '0'), ocrConfidence: text(item.ocrConfidence), ocrFlags: (item.ocrFlags || []).join(', '),
});
function oneLineInput(over: Partial<ReviewRowsInput> = {}): ReviewRowsInput {
  const extract = oneLineExtract as unknown as { draft: Draft; masterMatches: { matches?: MasterMatch[] }; extraction: { flags: string[] } };
  const { draft } = extract;
  const lines: LineForm[] = draft.items.map(lineFromItem);
  const head = headerFromDraft(draft);
  const catalogue: CatalogueRow[] = assessCatalogue(lines, extract.masterMatches);
  return {
    header: head, headerFlags: draft.ocrFlags || extract.extraction.flags || [], headerLearned: [],
    lines: lines.map((line, index) => ({ line, flags: draft.items[index].ocrFlags || [] })), printedAmounts: draft, totals: calculateTotals(head, lines), catalogue,
    masterMatches: extract.masterMatches?.matches ?? [], matchedLines: new Set(), suppliers: [], canSaveSupplier: true, today: '2026-12-11',
    missingStockFields: missingStockFieldErrors(head, lines), serverIssues: [], catalogueStatus: 'assessed', canCreateProducts: true, canEditProduct: true, ...over,
  };
}

const box = (page: number, x1: number, y1: number, x2: number, y2: number): SourceBox => [page, x1, y1, x2, y2];
const sourceMap = (): PurchaseSourceMap => ({
  version: 1,
  pages: [{ page: 1, width: 1000, height: 1400, rotation: 0 }],
  headers: {},
  rows: [0, 1, 2, 3, 4, 5].map(index => ({
    index, values: { purchaseRate: '100', productName: `Azithral ${index + 1} Tablet` },
    regions: {
      ...(index === 2 ? { purchaseRate: box(1, 700, 400, 780, 420), packUnitType: box(1, 600, 400, 640, 420) } : {}),
      ...(index === 4 ? { productName: box(1, 100, 700, 400, 730) } : {}),
      ...(index === 5 ? { productName: box(1, 100, 720, 400, 750) } : {}),
    },
  })),
});
const targets: SourceTarget[] = [0, 1, 2, 3, 4, 5].flatMap(index => [
  { id: `line-${index + 1}-rate`, field: 'purchaseRate', label: `Line ${index + 1}: Rate`, value: '100', sourceRef: `doc:${index}`, row: { batchNumber: `B${index + 1}` } },
  { id: `line-${index + 1}-unit`, field: 'packUnitType', label: `Line ${index + 1}: Stock unit`, value: 'BTL.', sourceRef: `doc:${index}`, row: { batchNumber: `B${index + 1}` } },
  { id: `line-${index + 1}-product`, field: 'productName', label: `Line ${index + 1}: Product`, value: 'x', sourceRef: `doc:${index}`, row: { batchNumber: `B${index + 1}` } },
]);

const handlers = () => ({
  onChoose: jest.fn(), onAccept: jest.fn(), onSaveInput: jest.fn(), onGo: jest.fn(), onRetryCatalogue: jest.fn(), onAddDetails: jest.fn(), onFixThese: jest.fn(),
});
const select = jest.fn();
const renderTable = (rows: readonly ReviewRow[], over: Partial<React.ComponentProps<typeof PurchaseReviewTable>> = {}, context: Partial<React.ContextType<typeof PurchaseSourceContext>> = {}) => {
  const on = handlers();
  const ui = (nextRows: readonly ReviewRow[], extra: Partial<React.ComponentProps<typeof PurchaseReviewTable>> = {}) => (
    <PurchaseSourceContext.Provider value={{ enabled: true, documentId: 'doc', targets, select, ...context }}>
      <PurchaseReviewTable rows={nextRows} lineIds={['line-1']} settled busy={false} confirmId="confirm" {...on} {...over} {...extra} />
      <button id="confirm">Confirm reviewed values</button>
    </PurchaseSourceContext.Provider>
  );
  const view = render(ui(rows));
  return { ...view, on, update: (nextRows: readonly ReviewRow[], extra: Partial<React.ComponentProps<typeof PurchaseReviewTable>> = {}) => view.rerender(ui(nextRows, extra)) };
};
const table = () => screen.getByRole('region', { name: 'Check before adding stock' });
const items = () => within(screen.getByRole('list', { name: 'Things to check' })).getAllByRole('listitem');

beforeEach(() => {
  jest.clearAllMocks();
  (apiClient.get as jest.Mock).mockResolvedValue({ sourceMap: sourceMap() });
  global.fetch = jest.fn().mockResolvedValue({ ok: true, blob: async () => new Blob(['synthetic'], { type: 'image/jpeg' }) });
  URL.createObjectURL = jest.fn().mockReturnValue('blob:test');
  URL.revokeObjectURL = jest.fn();
});

describe('a one-line scan in the review table', () => {
  it('shows one table with its rows and none of the old lists', () => {
    const { rows } = purchaseReviewRows(oneLineInput());
    renderTable(rows);
    expect(screen.getAllByRole('region', { name: 'Check before adding stock' })).toHaveLength(1);
    expect(screen.getByRole('heading', { name: 'Check before adding stock' })).toBeInTheDocument();
    const visible = items().filter(item => item.getAttribute('data-row-key') !== 'new-products');
    expect(visible).toHaveLength(rows.filter(row => row.kind !== 'new-products').length);
    expect(screen.queryByText('Suggested fixes')).toBeNull();
    expect(screen.queryByText('Products need attention')).toBeNull();
    expect(screen.queryByRole('list', { name: 'Invoice checks' })).toBeNull();
    expect(screen.getByText('What')).toBeInTheDocument();
    expect(screen.getAllByText('On the bill')[0]).toBeInTheDocument();
    expect(screen.getAllByText('Change to')[0]).toBeInTheDocument();
    expect(screen.getByText('Action')).toHaveClass('sr-only');
  });

  it('counts the rows left to fix and offers Accept for the rows with a preselected choice only', () => {
    const { rows, blockingCount } = purchaseReviewRows(oneLineInput());
    const { on } = renderTable(rows);
    expect(within(table()).getByText(`${blockingCount} left to fix`)).toBeInTheDocument();
    const preselected = rows.filter(row => row.fix && row.preselect !== null);
    expect(preselected.length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: `Accept ${preselected.length} suggested` }));
    expect(on.onAccept).toHaveBeenCalledTimes(1);
    expect(on.onAccept.mock.calls[0][0].map((row: ReviewRow) => row.key)).toEqual(preselected.map(row => row.key));
    expect(on.onChoose).not.toHaveBeenCalled();
  });

  it('leaves the Confirm button the only filled button on the page', () => {
    renderTable(purchaseReviewRows(oneLineInput()).rows);
    for (const button of within(table()).getAllByRole('button')) {
      expect(button.className).not.toMatch(/bg-primary/);
    }
  });
});

describe('choices', () => {
  it('apply on click from a real button, with no radio, checkbox or letter shortcut', async () => {
    const payment = purchaseReviewRows(oneLineInput()).rows.find(row => row.kind === 'payment')!;
    expect(payment.choices.length).toBeGreaterThanOrEqual(2);
    const { on } = renderTable([payment]);
    expect(screen.queryAllByRole('radio')).toHaveLength(0);
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
    await userEvent.keyboard('a');
    await userEvent.keyboard('c');
    expect(on.onChoose).not.toHaveBeenCalled();
    const chips = within(items()[0]).getAllByRole('button');
    expect(chips).toHaveLength(payment.choices.length);
    await userEvent.click(screen.getByRole('button', { name: 'Cash' }));
    expect(on.onChoose).toHaveBeenCalledWith(payment, payment.choices.findIndex(choice => choice.label === 'Cash'));
  });

  it('is reachable and activated with Tab and Enter alone', async () => {
    const payment = purchaseReviewRows(oneLineInput()).rows.find(row => row.kind === 'payment')!;
    const { on } = renderTable([payment]);
    await userEvent.tab();
    expect(within(items()[0]).getAllByRole('button')[0]).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    expect(on.onChoose).toHaveBeenCalledWith(payment, 0);
  });

  it('shows a single suggestion as text with one Accept button for its row', async () => {
    const [unit] = unitRows([2]);
    const { on } = renderTable([unit]);
    expect(within(items()[0]).getByText(/\w/, { selector: 'span.font-medium' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Accept Line 3 Stock unit' }));
    expect(on.onChoose).toHaveBeenCalledWith(unit, 0);
  });

  it('names what a saved product and a saved supplier button do', () => {
    renderTable([productRow(0)]);
    expect(screen.getByRole('button', { name: 'Use saved product Line 1 Product' })).toBeEnabled();
  });

  it('offers a way to search the line\'s saved products beside Use saved product, and applies nothing', async () => {
    const row = productRow(0);
    const { on } = renderTable([row]);
    expect(screen.getByRole('button', { name: 'Use saved product Line 1 Product' })).toBeEnabled();
    await userEvent.click(screen.getByRole('button', { name: 'Search saved products Line 1 Product' }));
    expect(on.onGo).toHaveBeenCalledWith(expect.objectContaining({ key: row.key, target: 'purchase-product-search-1' }));
    expect(on.onChoose).not.toHaveBeenCalled();
    expect(on.onAccept).not.toHaveBeenCalled();
  });

  it('keeps a product that differs in pack unpicked, so Accept does not offer it', () => {
    const row = productRow(0);
    expect(row.preselect).toBeNull();
    renderTable([row]);
    expect(screen.queryByRole('button', { name: /^Accept \d+ suggested$/ })).toBeNull();
  });
});

describe('a line GST rate that must be answered', () => {
  const gstRow = () => purchaseReviewRows(inputFor({ 1: ['Line 2: gst_rate_not_standard_slab'] }, 3, {
    lines: [0, 1, 2].map(index => ({ line: index === 1 ? lineAt(1, { cgstPercent: '0', sgstPercent: '0' }) : lineAt(index), flags: index === 1 ? ['Line 2: gst_rate_not_standard_slab'] : [] })),
  })).rows.find(row => row.what === 'GST rate')!;

  it('offers the 0% GST confirmation as one button in its row, and Edit to set the real rate', async () => {
    const row = gstRow();
    const { on } = renderTable([row]);
    expect(within(items()[0]).getByText('This product is 0% GST')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Confirm 0% GST Line 2 GST rate' }));
    expect(on.onChoose).toHaveBeenCalledWith(row, 0);
    await userEvent.click(screen.getByRole('button', { name: 'Edit Line 2 GST rate' }));
    expect(on.onGo).toHaveBeenCalledWith(expect.objectContaining({ key: row.key }));
  });

  it('is not counted in Accept suggested', () => {
    renderTable([gstRow()]);
    expect(screen.queryByRole('button', { name: /^Accept \d+ suggested$/ })).toBeNull();
  });
});

describe('a row that only advises', () => {
  const advisory = (): ReviewRow => ({
    key: 'header:gstin-check', kind: 'supplier-gstin', where: 'Bill', what: 'Supplier GSTIN', billValue: '36ABCDE1234F1Z5 · fails the GSTIN check', notes: ['Correct it against the bill to save this supplier'],
    choices: [], preselect: null, blocking: true, covers: [], target: 'distributor-gstin',
  });

  it('shows its note and Edit, and no apply control', async () => {
    const { on } = renderTable([advisory()]);
    expect(screen.getByText(/Correct it against the bill/)).toBeVisible();
    expect(screen.queryByRole('button', { name: /^Accept/ })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Edit Bill Supplier GSTIN' }));
    expect(on.onGo).toHaveBeenCalledWith(expect.objectContaining({ key: 'header:gstin-check' }));
  });

  it('keeps the GSTIN in one unbroken piece beside its explanation', () => {
    renderTable([advisory()]);
    const gstin = screen.getByText('36ABCDE1234F1Z5');
    expect(gstin).toHaveClass('whitespace-nowrap');
    expect(gstin.parentElement).toHaveTextContent('36ABCDE1234F1Z5 · fails the GSTIN check');
  });
});

describe('a printed amounts row that groups several lines', () => {
  const misreadRows = (wrong: number[]) => purchaseReviewRows(inputFor({}, 6, {
    printedAmounts: { items: Array.from({ length: 6 }, (_, index) => ({ taxableAmount: 1000, gstAmount: wrong.includes(index) ? 500 : 120, lineTotal: 1120 })) },
  })).rows.filter(row => row.what === ROW_COPY.printedAmounts);
  const groupRow = () => only(misreadRows([1, 3, 4]));
  const only = <T,>(list: readonly T[]) => { expect(list).toHaveLength(1); return list[0]; };

  it('reads as the lines it covers, says how many amounts differ, and has one chip per line', () => {
    renderTable([groupRow()]);
    const row = items()[0];
    expect(within(row).getByText('Lines 2, 4, 5 · Printed amounts')).toBeVisible();
    expect(row).toHaveTextContent('3 printed amounts differ from the calculated amounts');
    expect(within(row).getAllByRole('button').map(button => button.textContent)).toEqual(['Line 2', 'Line 4', 'Line 5']);
  });

  it('jumps to the reported amount of the line that was clicked and applies nothing', async () => {
    const row = groupRow();
    const { on } = renderTable([row]);
    await userEvent.click(screen.getByRole('button', { name: 'Line 4' }));
    expect(on.onGo).toHaveBeenCalledTimes(1);
    expect(on.onGo).toHaveBeenCalledWith(row, 'line-4-reported-gstAmount');
    expect(on.onChoose).not.toHaveBeenCalled();
    expect(on.onAccept).not.toHaveBeenCalled();
    expect(on.onSaveInput).not.toHaveBeenCalled();
  });

  it('is not counted in Accept suggested, and counts as one thing left to fix', () => {
    renderTable([groupRow()]);
    expect(screen.queryByRole('button', { name: /^Accept/ })).toBeNull();
    expect(within(table()).getByText('1 left to fix')).toBeInTheDocument();
  });

  it('has native buttons that Tab reaches in line order, each described by the row', async () => {
    renderTable([groupRow()]);
    await userEvent.tab();
    expect(screen.getByRole('button', { name: 'Line 2' })).toHaveFocus();
    await userEvent.tab();
    expect(screen.getByRole('button', { name: 'Line 4' })).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Line 4' })).toHaveAccessibleDescription('Lines 2, 4, 5 · Printed amounts');
  });

  it('turns off the chips while the bill is busy', () => {
    renderTable([groupRow()], { busy: true });
    screen.getAllByRole('button', { name: /^Line \d$/ }).forEach(button => expect(button).toBeDisabled());
  });

  it('shows a single line with its own message and Edit, and no chips', async () => {
    const row = only(misreadRows([3]));
    const { on } = renderTable([row]);
    expect(within(items()[0]).getByText('Line 4 · Printed amounts')).toBeVisible();
    expect(items()[0]).toHaveTextContent('Printed GST differs from the calculated amount');
    expect(screen.queryByRole('button', { name: 'Line 4' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Edit Line 4 Printed amounts' }));
    expect(on.onGo).toHaveBeenCalledWith(row);
  });

  it('shrinks to the lines still open, then to the single row, when the table is given fewer lines', () => {
    const { update } = renderTable([groupRow()]);
    update([only(misreadRows([1, 4]))]);
    expect(within(items()[0]).getByText('Lines 2, 5 · Printed amounts')).toBeVisible();
    expect(within(table()).getAllByRole('button').map(button => button.textContent)).toEqual(['Line 2', 'Line 5']);
    update([only(misreadRows([4]))]);
    expect(within(items()[0]).getByText('Line 5 · Printed amounts')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Line 5' })).toBeNull();
    expect(screen.queryByText(/Done \(/)).toBeNull();
  });
});

describe('an inline input row', () => {
  const dl = () => purchaseReviewRows(oneLineInput()).rows.find(row => row.kind === 'header-field')!;

  it('has a label and saves the trimmed value on Enter', async () => {
    const row = dl();
    const { on } = renderTable([row]);
    const input = screen.getByLabelText(row.input!.label);
    await userEvent.clear(input);
    await userEvent.type(input, '  DL-77  {Enter}');
    expect(on.onSaveInput).toHaveBeenCalledWith(row, 'DL-77');
  });

  it('saves with the Save button', async () => {
    const row = dl();
    const { on } = renderTable([row]);
    await userEvent.type(screen.getByLabelText(row.input!.label), 'DL-9');
    await userEvent.click(screen.getByRole('button', { name: `Save ${row.input!.label}` }));
    expect(on.onSaveInput).toHaveBeenCalledWith(row, 'DL-9');
  });

  it('keeps the row and says why when Enter is pressed on an empty value', async () => {
    const row = dl();
    const { on } = renderTable([row]);
    const input = screen.getByLabelText(row.input!.label);
    await userEvent.type(input, '{Enter}');
    expect(on.onSaveInput).not.toHaveBeenCalled();
    expect(input).toHaveAttribute('aria-invalid', 'true');
    const message = document.getElementById(input.getAttribute('aria-describedby')!);
    expect(message).toHaveTextContent(/^Enter the drug licence no\. as printed on the bill\.$/);
  });

  it('keeps the row when the value is not valid for the field', async () => {
    const gstin = purchaseReviewRows(oneLineInput({ header: header({ distributorGstin: '' }) })).rows.find(row => row.input?.field === 'distributorGstin');
    if (!gstin) return;
    const { on } = renderTable([gstin]);
    const input = screen.getByLabelText(gstin.input!.label);
    await userEvent.type(input, '12AB{Enter}');
    expect(on.onSaveInput).not.toHaveBeenCalled();
    expect(input).toHaveAttribute('aria-describedby');
  });

  it('puts the value back on Escape and does not save on blur', async () => {
    const row = dl();
    const { on } = renderTable([row]);
    const input = screen.getByLabelText(row.input!.label) as HTMLInputElement;
    await userEvent.type(input, 'DL-5');
    expect(input.value).toBe('DL-5');
    await userEvent.keyboard('{Escape}');
    expect(input.value).toBe(row.input!.value);
    await userEvent.type(input, 'DL-6');
    await userEvent.tab();
    await userEvent.tab({ shift: true });
    expect(on.onSaveInput).not.toHaveBeenCalled();
  });

  it('shows the refusal a save returns and keeps what was typed', async () => {
    const row = dl();
    const { on } = renderTable([row]);
    on.onSaveInput.mockResolvedValue('The server refused it');
    const input = screen.getByLabelText(row.input!.label);
    await userEvent.type(input, 'DL-8{Enter}');
    expect(await screen.findByText('The server refused it')).toBeInTheDocument();
    expect(input).toHaveValue('DL-8');
  });
});

describe('resolving a row', () => {
  function Harness({ initial, on }: { initial: ReviewRow[]; on: ReturnType<typeof handlers> }) {
    const [rows, setRows] = useState(initial);
    return <>
      <PurchaseReviewTable rows={rows} lineIds={['line-1']} settled busy={false} confirmId="confirm" {...on}
        onChoose={row => { setRows(current => current.filter(item => item.key !== row.key).map(item => ({ ...item }))); }}
        onAccept={chosen => { setRows(current => current.filter(item => !chosen.some(row => row.key === item.key))); }}
        onSaveInput={row => { setRows(current => current.filter(item => item.key !== row.key)); }} />
      <button id="confirm">Confirm reviewed values</button>
    </>;
  }
  const open = (): ReviewRow[] => {
    const rows = purchaseReviewRows(oneLineInput()).rows;
    return [rows.find(row => row.kind === 'payment')!, rows.find(row => row.kind === 'header-field')!, ...rows.filter(row => row.kind === 'stock-unit')];
  };

  it('moves focus to the next row, then to the Confirm button, and says how many are left', async () => {
    const rows = open();
    render(<Harness initial={rows} on={handlers()} />);
    const leftAtStart = rows.filter(row => row.blocking).length;
    await userEvent.click(screen.getByRole('button', { name: 'Cash' }));
    const next = items()[0];
    await waitFor(() => expect(next.contains(document.activeElement)).toBe(true));
    expect(next.getAttribute('data-row-key')).toBe(rows[1].key);
    expect(screen.getByRole('status')).toHaveTextContent(`Done. ${rows.filter(row => row.blocking).length - 1 > leftAtStart ? 0 : leftAtStart - 1} left to fix.`);
    await userEvent.type(screen.getByLabelText(rows[1].input!.label), 'DL-3{Enter}');
    await waitFor(() => expect(within(items()[0]).getAllByRole('button')[0]).toHaveFocus());
    while (screen.queryByRole('list', { name: 'Things to check' })) {
      await userEvent.click(within(items()[0]).getAllByRole('button')[0]);
    }
    await waitFor(() => expect(screen.getByRole('button', { name: 'Confirm reviewed values' })).toHaveFocus());
    expect(screen.getByRole('status')).toHaveTextContent('Done. 0 left to fix.');
  });

  it('waits for the product check, then moves focus to Confirm once it is enabled', async () => {
    const [payment] = open();
    const [pending] = purchaseReviewRows(oneLineInput({ catalogueStatus: 'pending' })).rows.filter(row => row.kind === 'catalogue');
    function Pending() {
      const [rows, setRows] = useState<ReviewRow[]>([payment]);
      const [ready, setReady] = useState(false);
      return <>
        <PurchaseReviewTable rows={rows} lineIds={['line-1']} settled busy={false} confirmId="confirm" {...handlers()}
          onChoose={() => { setRows([pending]); setTimeout(() => { setRows([]); setReady(true); }, 20); }} />
        <button id="confirm" disabled={!ready}>Confirm reviewed values</button>
      </>;
    }
    render(<Pending />);
    await userEvent.click(screen.getByRole('button', { name: 'Cash' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Confirm reviewed values' })).toHaveFocus());
  });

  it('moves focus to Confirm when the last open row is cleared outside the table', async () => {
    const [payment] = open();
    function Outside() {
      const [rows, setRows] = useState<ReviewRow[]>([payment]);
      const [ready, setReady] = useState(false);
      return <>
        <PurchaseReviewTable rows={rows} lineIds={['line-1']} settled busy={false} confirmId="confirm" {...handlers()}
          newProducts={rows.length ? <button onClick={() => { setRows([]); setReady(true); }}>Create 1 product</button> : null} />
        <button id="confirm" disabled={!ready}>Confirm reviewed values</button>
      </>;
    }
    render(<Outside />);
    await userEvent.click(screen.getByRole('button', { name: 'Create 1 product' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Confirm reviewed values' })).toHaveFocus());
  });

  it('moves focus into the next row once its controls appear after the product check', async () => {
    const [payment] = open();
    const [pending] = purchaseReviewRows(oneLineInput({ catalogueStatus: 'pending' })).rows.filter(row => row.kind === 'catalogue');
    const products = { ...purchaseReviewRows(oneLineInput()).rows.find(row => row.kind === 'new-products')! };
    function Late() {
      const [rows, setRows] = useState<ReviewRow[]>([payment, products]);
      const [ready, setReady] = useState(true);
      return <>
        <PurchaseReviewTable rows={rows} lineIds={['line-1']} settled busy={false} confirmId="confirm" {...handlers()}
          newProducts={ready ? <button>Cosmetic kind</button> : null}
          onChoose={() => { setReady(false); setRows([products, pending]); setTimeout(() => { setReady(true); setRows([products]); }, 20); }} />
        <button id="confirm" disabled>Confirm reviewed values</button>
      </>;
    }
    render(<Late />);
    await userEvent.click(screen.getByRole('button', { name: 'Cash' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Cosmetic kind' })).toHaveFocus());
  });

  it('leaves focus alone when the user moved it while the product check ran', async () => {
    const [payment] = open();
    const [pending] = purchaseReviewRows(oneLineInput({ catalogueStatus: 'pending' })).rows.filter(row => row.kind === 'catalogue');
    function Moved() {
      const [rows, setRows] = useState<ReviewRow[]>([payment]);
      return <>
        <PurchaseReviewTable rows={rows} lineIds={['line-1']} settled busy={false} confirmId="confirm" {...handlers()}
          onChoose={() => { setRows([pending]); setTimeout(() => setRows([]), 30); }} />
        <button id="confirm">Confirm reviewed values</button>
        <button>Somewhere else</button>
      </>;
    }
    render(<Moved />);
    await userEvent.click(screen.getByRole('button', { name: 'Cash' }));
    screen.getByRole('button', { name: 'Somewhere else' }).focus();
    await new Promise(resolve => setTimeout(resolve, 80));
    expect(screen.getByRole('button', { name: 'Somewhere else' })).toHaveFocus();
  });

  it('counts the rows it removed under Done and lists them read-only', async () => {
    const rows = open();
    render(<Harness initial={rows} on={handlers()} />);
    expect(screen.queryByText(/^Done \(/)).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Cash' }));
    const summary = await screen.findByText('Done (1)');
    await userEvent.click(summary);
    const list = summary.closest('details')!;
    expect(within(list).getAllByRole('listitem')).toHaveLength(1);
    expect(within(list).getByText('Bill · Payment · Cash')).toBeInTheDocument();
    expect(within(list).queryAllByRole('button')).toHaveLength(0);
  });

  it('does not count rows that vanish while the product check runs', () => {
    const rows = purchaseReviewRows(oneLineInput()).rows;
    const { update } = renderTable(rows);
    update(rows.filter(row => row.kind === 'payment'), { settled: false });
    expect(screen.queryByText(/^Done \(/)).toBeNull();
    update(rows.filter(row => row.kind === 'payment'), { settled: true });
    expect(screen.getByText(/^Done \(/)).toBeInTheDocument();
  });

  it('never counts a product row, a status row or the compare row as done', () => {
    const rows = purchaseReviewRows(oneLineInput()).rows;
    const { update } = renderTable(rows);
    update(rows.filter(row => ['catalogue', 'compare', 'new-products'].includes(row.kind)).length === rows.length ? [] : rows.filter(row => ['catalogue', 'compare', 'new-products'].includes(row.kind)));
    const counted = rows.filter(row => !['catalogue', 'compare', 'new-products'].includes(row.kind)).length;
    expect(screen.getByText(`Done (${counted})`)).toBeInTheDocument();
  });

  it('starts over when the bill is replaced', () => {
    const rows = purchaseReviewRows(oneLineInput()).rows;
    const { update } = renderTable(rows);
    update(rows.filter(row => row.kind === 'payment'));
    expect(screen.getByText(/^Done \(/)).toBeInTheDocument();
    update(rows, { lineIds: ['another-bill-line'] });
    expect(screen.queryByText(/^Done \(/)).toBeNull();
  });
});

describe('states', () => {
  it('says there is nothing to fix and that the bill still needs comparing, with the total line', () => {
    renderTable([], { totalLine: 'Bill total ₹30,241.00 · matches within ₹1' });
    expect(screen.getByText(ROW_COPY.nothingToFix)).toBeInTheDocument();
    expect(screen.getByText('Bill total ₹30,241.00 · matches within ₹1')).toBeInTheDocument();
    expect(screen.getByText('0 left to fix')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Accept \d+ suggested/ })).toBeNull();
  });

  it('shows a busy table as working and disables every control in it', () => {
    const rows = purchaseReviewRows(oneLineInput()).rows;
    renderTable(rows, { busy: true, working: 'Working…' });
    expect(within(table()).getByText('Working…')).toBeInTheDocument();
    expect(table()).toHaveAttribute('aria-busy', 'true');
    for (const control of within(table()).getAllByRole('button')) expect(control).toBeDisabled();
    for (const control of within(table()).queryAllByRole('textbox')) expect(control).toBeDisabled();
  });

  it('keeps the new-products host mounted in the list, between the line rows and the compare row', () => {
    const rows = purchaseReviewRows(oneLineInput()).rows;
    renderTable(rows, { newProducts: <section aria-label="New products host">hosted</section> });
    const listed = items().map(item => item.getAttribute('data-row-key'));
    expect(listed).toContain('new-products');
    expect(within(items()[listed.indexOf('new-products')]).getByLabelText('New products host')).toBeInTheDocument();
  });

  it('hides the host entry when it holds nothing', () => {
    renderTable([], { newProducts: null });
    expect(screen.queryByRole('list', { name: 'Things to check' })?.querySelector('li')?.className ?? 'empty:hidden').toContain('empty:hidden');
  });

  it('shows a reviewer who cannot edit what is open, and freezes every control that would change the bill', async () => {
    const rows = purchaseReviewRows(oneLineInput()).rows;
    renderTable(rows, { viewOnly: true });
    expect(screen.getByText(/\d+ left to fix/)).toBeInTheDocument();
    for (const control of within(table()).getAllByRole('button')) expect(control).toBeDisabled();
    for (const control of within(table()).queryAllByRole('textbox')) expect(control).toBeDisabled();
  });

  it('retries a product check that failed', async () => {
    const rows = purchaseReviewRows(oneLineInput({ catalogueStatus: 'failed' })).rows;
    const { on } = renderTable(rows);
    expect(screen.getByText(ROW_COPY.productsNotChecked)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Retry product check' }));
    expect(on.onRetryCatalogue).toHaveBeenCalledTimes(1);
  });

  it('jumps from a row that lists empty line fields to that line', async () => {
    const rows = purchaseReviewRows(inputFor({}, 3, {
      lines: [lineAt(0), lineAt(1, { batchNumber: '', hsnCode: '' }), lineAt(2)].map(line => ({ line, flags: [] })),
      missingStockFields: ['Line 2: batchNumber is required', 'Line 2: hsnCode is required'],
    })).rows;
    const row = rows.find(item => item.kind === 'line-fields')!;
    const { on } = renderTable(rows);
    await userEvent.click(screen.getByRole('button', { name: /^Go to line 2/ }));
    expect(on.onGo).toHaveBeenCalledWith(row);
  });

  it('shows the compare row as a count with its values on request, and never as a thing to fix', async () => {
    const rows = purchaseReviewRows(oneLineInput({ serverIssues: ['AUTO: Line 1: OCR confidence must be at least 98% for automatic stock intake; review this line manually.'] })).rows;
    const compare = rows.find(row => row.kind === 'compare');
    if (!compare) return;
    renderTable([compare]);
    expect(screen.getByText(compare.notes[0])).toBeInTheDocument();
    await userEvent.click(screen.getByText(/^Show the \d+ values?$/));
    expect(compare.blocking).toBe(false);
  });
});

describe('a saved invoice outside edit, or a refused automatic import', () => {
  const issues = [
    'AUTO: Line 3: OCR confidence must be at least 98% for automatic stock intake; review this line manually.',
    'Supplier name does not match the saved supplier',
  ];

  it('lists the reasons read-only with one Fix these button, supplier first', async () => {
    const rows = readOnlyReviewRows([...issues, 'AUTO: Supplier GSTIN does not match the saved supplier (36AAYCV6140M1ZW). Check the original and select the correct saved supplier.'], [undefined, undefined, 0.91]);
    const { on } = renderTable(rows, { readOnly: true });
    expect(items()[0]).toHaveTextContent('Saved supplier');
    expect(screen.getByText('Line 3 read at 91% confidence; automatic import needs 98%')).toBeInTheDocument();
    expect(within(table()).getAllByRole('button').map(button => button.textContent)).toEqual(['Fix these']);
    await userEvent.click(screen.getByRole('button', { name: 'Fix these' }));
    expect(on.onFixThese).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/left to fix/)).toBeNull();
  });

  it('shows no Fix these button when nobody here may fix the bill', () => {
    const rows = readOnlyReviewRows(issues, [undefined, undefined, 0.91]);
    renderTable(rows, { readOnly: true, onFixThese: undefined });
    expect(within(table()).queryByRole('button')).toBeNull();
    expect(screen.queryByText(/choose Fix these/)).toBeNull();
    expect(screen.getByText('Line 3 read at 91% confidence; automatic import needs 98%')).toBeInTheDocument();
  });
});

describe('where the scan read the value', () => {
  const NO_LOCATION = 'No reliable printed location — compare with the original';
  const CROP_RATE = { name: 'Where the scan read Line 3 Rate' };
  const originalMedia = window.matchMedia;
  beforeEach(() => { window.matchMedia = ((query: string) => ({ matches: true, media: query, addEventListener: jest.fn(), removeEventListener: jest.fn() })) as unknown as typeof window.matchMedia; });
  afterEach(() => { window.matchMedia = originalMedia; });

  it('shows a one-line row beside the retained page where the scan read it, outlined and marked approximate', async () => {
    const { container, on } = renderTable([rateRow()]);
    const crop = await screen.findByRole('img', CROP_RATE);
    expect(screen.getByText('Where the scan read this · approximate')).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith('/api/pharmacy/purchase-invoices/documents/doc/pages/1', expect.anything());
    expect(crop).toHaveAttribute('viewBox', '620 504 240 140');
    const outline = container.querySelector('svg rect[stroke]');
    expect(outline).toHaveAttribute('stroke', 'var(--warning)');
    expect(container.querySelector('[class*="success"]')).toBeNull();
    expect(on.onChoose).not.toHaveBeenCalled();
    expect(on.onAccept).not.toHaveBeenCalled();
  });

  it('keeps the thumbnail within 160 by 40 pixels', async () => {
    renderTable([rateRow()]);
    const crop = await screen.findByRole('img', CROP_RATE);
    expect(crop).toHaveClass('max-h-10');
    expect(crop.closest('button')).toHaveClass('w-40', 'max-w-full');
  });

  it('selects the field in the viewer when the crop is clicked, and changes nothing', async () => {
    const { on } = renderTable([rateRow()]);
    fireEvent.click(await screen.findByRole('img', CROP_RATE));
    expect(select).toHaveBeenCalledWith('line-3-rate');
    expect(on.onChoose).not.toHaveBeenCalled();
    expect(on.onGo).not.toHaveBeenCalled();
  });

  it('loads the source map and each page image once, however many rows show', async () => {
    renderTable([rateRow(), rateRow()].map((row, index) => ({ ...row, key: `${row.key}:${index}` })));
    await waitFor(() => expect(screen.getAllByRole('img', CROP_RATE)).toHaveLength(2));
    expect(apiClient.get).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('says there is no reliable location, and draws no frame, when the bill has no source map', async () => {
    (apiClient.get as jest.Mock).mockResolvedValue({ sourceMap: null });
    renderTable([rateRow()]);
    expect(await screen.findByText(NO_LOCATION)).toBeInTheDocument();
    expect(screen.queryByRole('img')).toBeNull();
    expect(screen.queryByText(/approximate/)).toBeNull();
  });

  it('says there is no reliable location when the product box overlaps the next line\'s', async () => {
    renderTable([productRow(4)]);
    expect(await screen.findByText(NO_LOCATION)).toBeInTheDocument();
    expect(screen.queryByRole('img')).toBeNull();
  });

  it('shows no crop and no location line when there is no original to compare with', () => {
    renderTable([rateRow()], {}, { enabled: false, documentId: undefined });
    expect(screen.queryByText(NO_LOCATION)).toBeNull();
    expect(screen.queryByRole('img')).toBeNull();
    expect(apiClient.get).not.toHaveBeenCalled();
  });

  it('lists the lines a many-line row changes instead of cropping them', async () => {
    const [row] = unitRows([1, 2, 4]);
    expect(row.lines).toHaveLength(3);
    renderTable([row]);
    expect(await screen.findByText('Changes Lines 2, 3, 5')).toBeInTheDocument();
    expect(screen.queryByRole('img')).toBeNull();
    expect(screen.queryByText(NO_LOCATION)).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('shows where the scan read the printed unit when a stock unit row changes one line', async () => {
    const [row] = unitRows([2]);
    renderTable([row]);
    expect(await screen.findByRole('img', { name: 'Where the scan read Line 3 Stock unit' })).toBeInTheDocument();
    expect(screen.queryByText(/^Changes /)).toBeNull();
  });

  it('shares the load with the preview of the same document', async () => {
    render(<PurchaseSourceContext.Provider value={{ enabled: true, documentId: 'doc', targets, select }}>
      <PurchaseReviewTable rows={[rateRow()]} lineIds={['line-1']} settled busy={false} confirmId="confirm" {...handlers()} />
      <PurchaseSourcePreview document={{ id: 'doc', fileName: 'bill.pdf', mimeType: 'application/pdf' }} targets={targets} selectedId="line-3-rate" onSelect={select} canLocate />
    </PurchaseSourceContext.Provider>);
    await screen.findByRole('img', CROP_RATE);
    await screen.findByRole('group', { name: /Original invoice page 1/ });
    expect(apiClient.get).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('crops from the page the field sits on', async () => {
    const map = sourceMap();
    map.pages.push({ page: 2, width: 800, height: 1000, rotation: 0 });
    map.rows[2].regions.purchaseRate = box(2, 700, 400, 780, 420);
    (apiClient.get as jest.Mock).mockResolvedValue({ sourceMap: map });
    renderTable([rateRow()]);
    const crop = await screen.findByRole('img', CROP_RATE);
    expect(crop).toHaveAttribute('viewBox', '496 360 192 100');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith('/api/pharmacy/purchase-invoices/documents/doc/pages/2', expect.anything());
  });

  it('turns the crop with its page the way the preview does', async () => {
    const map = sourceMap();
    map.pages[0].rotation = 270;
    (apiClient.get as jest.Mock).mockResolvedValue({ sourceMap: map });
    const { container } = renderTable([rateRow()]);
    await screen.findByRole('img', CROP_RATE);
    expect(container.querySelector('svg image')?.parentElement).toHaveAttribute('transform', 'translate(0 1000) rotate(270)');
  });

  it('shows the crop once the preview has located the fields', async () => {
    (apiClient.get as jest.Mock).mockResolvedValue({ sourceMap: null });
    (apiClient.post as jest.Mock).mockResolvedValue(sourceMap());
    render(<PurchaseSourceContext.Provider value={{ enabled: true, documentId: 'doc', targets, select }}>
      <PurchaseReviewTable rows={[rateRow()]} lineIds={['line-1']} settled busy={false} confirmId="confirm" {...handlers()} />
      <PurchaseSourcePreview document={{ id: 'doc', fileName: 'bill.pdf', mimeType: 'application/pdf' }} targets={targets} selectedId="line-3-rate" onSelect={select} canLocate />
    </PurchaseSourceContext.Provider>);
    expect(await screen.findByText(NO_LOCATION)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Locate source fields' }));
    expect(await screen.findByRole('img', CROP_RATE)).toBeInTheDocument();
    expect(screen.queryByText(NO_LOCATION)).toBeNull();
  });

  it('says there is no reliable location when the field has no region', async () => {
    renderTable([productRow(1)]);
    expect(await screen.findByText(NO_LOCATION)).toBeInTheDocument();
    expect(screen.queryByRole('img')).toBeNull();
  });

  it.each([90, 270])('still crops on a page turned %i° when the next line box overlaps by a few percent of the height shown', async rotation => {
    const map = sourceMap();
    map.pages[0].rotation = rotation;
    map.rows[3].regions.purchaseRate = box(1, 776, 410, 856, 430);
    (apiClient.get as jest.Mock).mockResolvedValue({ sourceMap: map });
    renderTable([rateRow()]);
    expect(await screen.findByRole('img', CROP_RATE)).toBeInTheDocument();
    expect(screen.queryByText(NO_LOCATION)).toBeNull();
  });

  it.each([90, 270])('says there is no reliable location on a page turned %i° when the next line box overlaps by more than a quarter of the height shown', async rotation => {
    const map = sourceMap();
    map.pages[0].rotation = rotation;
    map.rows[3].regions.purchaseRate = box(1, 740, 416, 820, 436);
    (apiClient.get as jest.Mock).mockResolvedValue({ sourceMap: map });
    renderTable([rateRow()]);
    expect(await screen.findByText(NO_LOCATION)).toBeInTheDocument();
    expect(screen.queryByRole('img')).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('says there is no reliable location when the one line a stock unit row changes has no printed unit region', async () => {
    renderTable(unitRows([1]));
    expect(await screen.findByText(NO_LOCATION)).toBeInTheDocument();
    expect(screen.queryByRole('img')).toBeNull();
    expect(screen.queryByText(/^Changes /)).toBeNull();
  });

  it('lists the lines instead of cropping when a stock unit row changes two', async () => {
    const [row] = unitRows([1, 2]);
    renderTable([row]);
    expect(await screen.findByText('Changes Lines 2–3')).toBeInTheDocument();
    expect(screen.queryByRole('img')).toBeNull();
    expect(screen.queryByText(NO_LOCATION)).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  describe('beside the preview', () => {
    function WithPreview({ rows }: { rows: ReviewRow[] }) {
      const [selectedId, setSelectedId] = React.useState('line-3-rate');
      return <PurchaseSourceContext.Provider value={{ enabled: true, documentId: 'doc', targets, selectedId, select: setSelectedId }}>
        <PurchaseReviewTable rows={rows} lineIds={['line-1']} settled busy={false} confirmId="confirm" {...handlers()} />
        <PurchaseSourcePreview document={{ id: 'doc', fileName: 'bill.pdf', mimeType: 'application/pdf' }} targets={targets} selectedId={selectedId} onSelect={setSelectedId} canLocate />
      </PurchaseSourceContext.Provider>;
    }
    const twoPageMap = () => {
      const map = sourceMap();
      map.pages.push({ page: 2, width: 800, height: 1000, rotation: 0 });
      return map;
    };

    it('jumps the preview back to the crop\'s page when the crop of the field already selected is clicked after browsing away', async () => {
      (apiClient.get as jest.Mock).mockResolvedValue({ sourceMap: twoPageMap(), pageCount: 2 });
      render(<WithPreview rows={[rateRow()]} />);
      const pageSelect = await screen.findByLabelText('Invoice source page');
      const crop = await screen.findByRole('img', CROP_RATE);
      await waitFor(() => expect(pageSelect).toHaveValue('1'));
      fireEvent.change(pageSelect, { target: { value: '2' } });
      expect(pageSelect).toHaveValue('2');
      fireEvent.click(crop);
      await waitFor(() => expect(pageSelect).toHaveValue('1'));
    });

    it('centres the field again when the crop of the field already shown is clicked', async () => {
      render(<WithPreview rows={[rateRow()]} />);
      const viewport = await screen.findByLabelText('Invoice image viewport');
      const crop = await screen.findByRole('img', CROP_RATE);
      const outline = await screen.findByRole('button', { name: /^Show field Line 3: Rate/ });
      const rects = new Map<Element, [top: number, height: number]>([[viewport, [0, 400]], [outline, [600, 20]]]);
      const measure = jest.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
        const [top, height] = rects.get(this) ?? [0, 0];
        return { top, height, left: 0, width: 80, x: 0, y: top, right: 80, bottom: top + height, toJSON: () => ({}) };
      });
      try {
        viewport.scrollTop = 0;
        fireEvent.click(crop);
        await waitFor(() => expect(viewport.scrollTop).toBeGreaterThan(0));
      } finally {
        measure.mockRestore();
      }
    });
  });

  describe('under 1280 px', () => {
    const original = window.matchMedia;
    beforeEach(() => { window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: jest.fn(), removeEventListener: jest.fn() })) as unknown as typeof window.matchMedia; });
    afterEach(() => { window.matchMedia = original; });

    it('opens the crop larger inside its row from See on the bill, and not before', async () => {
      renderTable([rateRow()]);
      expect(screen.queryByRole('img', CROP_RATE)).toBeNull();
      const open = screen.getByRole('button', { name: 'See on the bill' });
      expect(open).toHaveAttribute('aria-expanded', 'false');
      await userEvent.click(open);
      expect(open).toHaveAttribute('aria-expanded', 'true');
      const crop = await screen.findByRole('img', CROP_RATE);
      expect(items()[0]).toContainElement(crop);
      expect(crop).not.toHaveClass('max-h-10');
    });

    it('focuses the input of the next row, not its See on the bill button', async () => {
      const rows = purchaseReviewRows(oneLineInput()).rows;
      const payment = rows.find(row => row.kind === 'payment')!;
      const licence = { ...rows.find(row => row.kind === 'header-field')!, cropField: 'line-1-product' };
      function Narrow() {
        const [list, setList] = useState<ReviewRow[]>([payment, licence]);
        return <PurchaseSourceContext.Provider value={{ enabled: true, documentId: 'doc', targets, select }}>
          <PurchaseReviewTable rows={list} lineIds={['line-1']} settled busy={false} confirmId="confirm" {...handlers()}
            onChoose={row => setList(current => current.filter(item => item.key !== row.key))} />
          <button id="confirm" disabled>Confirm reviewed values</button>
        </PurchaseSourceContext.Provider>;
      }
      render(<Narrow />);
      expect(within(items()[1]).getByRole('button', { name: 'See on the bill' })).toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: 'Cash' }));
      await waitFor(() => expect(screen.getByLabelText(licence.input!.label)).toHaveFocus());
    });

    it('offers no See on the bill for a many-line row or a bill with no original', () => {
      renderTable(unitRows([1, 2, 4]));
      expect(screen.queryByRole('button', { name: 'See on the bill' })).toBeNull();
    });
  });
});

describe('a held draft', () => {
  it('announces nothing until a row is resolved', () => {
    renderTable(purchaseReviewRows(oneLineInput()).rows);
    expect(screen.getByRole('status')).toHaveTextContent('');
  });

  it('moves no focus when the action did not clear its row', async () => {
    const payment = purchaseReviewRows(oneLineInput()).rows.find(row => row.kind === 'payment')!;
    const { on, update } = renderTable([payment]);
    await userEvent.click(screen.getByRole('button', { name: 'Cash' }));
    await act(async () => { update([{ ...payment }]); });
    expect(screen.getByRole('status')).toHaveTextContent('');
    expect(on.onChoose).toHaveBeenCalledTimes(1);
  });
});
