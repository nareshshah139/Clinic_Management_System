import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { PurchaseSuggestedFixes } from '@/components/pharmacy/PurchaseSuggestedFixes';
import { PurchaseSourceContext, PurchaseSourcePreview } from '@/components/pharmacy/PurchaseSourcePreview';
import { suggestedFixes, type SuggestedFix, type SuggestedFixInput } from '@/lib/purchase-suggested-fixes';
import type { HeaderForm, LineForm, MasterCandidate, MasterMatch } from '@/lib/purchase-invoice-types';
import type { PurchaseSourceMap, SourceBox, SourceTarget } from '@/lib/purchase-invoice-source';
import { apiClient } from '@/lib/api';

jest.mock('@/lib/api', () => ({ apiClient: { get: jest.fn(), post: jest.fn() } }));

const header = (): HeaderForm => ({
  distributorName: 'Apex Distributors', distributorAddress: '', distributorGstin: '36ABCDE1234F1Z5', distributorDlNo: 'DL-1', distributorFoodLicense: '',
  invoiceNumber: 'APX-001', invoiceDate: '2026-05-01', goodsReceivedDate: '2026-05-02', billType: 'CASH', dueDate: '', eWayBillNo: '', casesTransport: '',
  lrNo: '', salesmanName: '', salesmanContact: '', buyerCode: '', doctorNameOrRegNo: '', urcCode: '', handwrittenNotes: '', source: 'OCR',
  tradeDiscount: '0', specialDiscount: '0', cashDiscount: '0', damageAdjustment: '0', visibilityAmount: '0', creditDebitAdjustment: '0', tcsAmount: '0', rounding: '0',
});
const lineAt = (index: number): LineForm => ({
  localId: `line-${index + 1}`, serialNumber: String(index + 1), productName: `Azithral ${index + 1} Tablet`, manufacturer: 'Alembic', packSize: 'Strip of 3', packUnitType: 'Strip',
  hsnCode: '3004', batchNumber: `B${index + 1}`, expiryMonth: '12', expiryYear: '2027', quantityPurchased: '10', freeQuantity: '0', mrp: '120', oldMrp: '',
  discountPercent: '0', specialDiscountPercent: '0', schemeAmount: '0', purchaseRate: '100', cgstPercent: '6', sgstPercent: '6', igstPercent: '0',
  ocrConfidence: '', ocrFlags: '',
});
const input = (flags: Record<number, string[]>, count = 6, overrides: Partial<SuggestedFixInput> = {}): SuggestedFixInput => ({
  header: header(), headerFlags: [], headerLearned: [],
  lines: Array.from({ length: count }, (_, index) => ({ line: lineAt(index), flags: flags[index] ?? [] })),
  printedAmounts: null, totals: { taxableAmount: 1000, totalGst: 120, tcsAmount: 0, rounding: 0 }, catalogue: [], masterMatches: [],
  matchedLines: new Set(), suppliers: null, canSaveSupplier: true, today: '2026-12-08', ...overrides,
});
const candidate = (overrides: Partial<MasterCandidate> = {}): MasterCandidate => ({
  drug: { id: 'rega', name: 'REGA-NP SERUM', price: 559, manufacturerName: 'Rega Pharma', packSizeLabel: '60 ml' },
  score: 40, confidence: 'LOW', sameName: false, differences: [], mismatches: ['Product names differ'], ...overrides,
});
const productFix = (lineIndex: number, overrides: Partial<MasterCandidate> = {}) => {
  const match: MasterMatch = { lineIndex, ocr: {}, candidates: [candidate(overrides)], recommendedAction: 'REVIEW_MATCHES', catalogueResolution: { state: 'missing' } };
  const row = { localId: `line-${lineIndex + 1}`, lineIndex, name: 'REGA NP SERUM', resolution: { state: 'missing' } as const };
  const [fix] = suggestedFixes(input({}, 6, { catalogue: [row], masterMatches: [match] }));
  return fix;
};
const rateFix = () => suggestedFixes(input({ 2: ['independent_read_disagrees_purchaseRate=99'] }))[0];
const unitFix = () => suggestedFixes(input({}, 6, {
  lines: Array.from({ length: 6 }, (_, index) => ({
    line: [1, 2, 4].includes(index) ? { ...lineAt(index), packUnitType: '', productName: 'MAXRICH YU CREAM', packSize: '100 G' } : lineAt(index), flags: [],
  })),
}))[0];

const unitLines = (turned: number[], over: Partial<LineForm> = {}) => Array.from({ length: 6 }, (_, index) => ({
  line: turned.includes(index) ? { ...lineAt(index), packUnitType: 'BTL.', productName: 'REGA NP SERUM', packSize: '60 ML', ...over } : lineAt(index), flags: [],
}));
const unitFixOver = (turned: number[]) => suggestedFixes(input({}, 6, { lines: unitLines(turned) }))[0];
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

const onPick = jest.fn(), onApply = jest.fn(), onEdit = jest.fn(), select = jest.fn();
const renderFixes = (fixes: SuggestedFix[], context: Partial<React.ContextType<typeof PurchaseSourceContext>> = {}, picks = {}) => render(
  <PurchaseSourceContext.Provider value={{ enabled: true, documentId: 'doc', targets, select, ...context }}>
    <PurchaseSuggestedFixes fixes={fixes} picks={picks} disabled={false} onPick={onPick} onApply={onApply} onEdit={onEdit} />
  </PurchaseSourceContext.Provider>,
);
const withPreview = (fixes: SuggestedFix[]) => render(
  <PurchaseSourceContext.Provider value={{ enabled: true, documentId: 'doc', targets, select }}>
    <PurchaseSuggestedFixes fixes={fixes} picks={{}} disabled={false} onPick={onPick} onApply={onApply} onEdit={onEdit} />
    <PurchaseSourcePreview document={{ id: 'doc', fileName: 'bill.pdf', mimeType: 'application/pdf' }} targets={targets}
      selectedId="line-3-rate" onSelect={select} canLocate />
  </PurchaseSourceContext.Provider>,
);
const NO_LOCATION = 'No reliable printed location — compare with the original';
const CROP_RATE = { name: 'Where the scan read Line 3 Rate' };

function WithPreview({ fixes }: { fixes: SuggestedFix[] }) {
  const [selectedId, setSelectedId] = React.useState('line-3-rate');
  return <PurchaseSourceContext.Provider value={{ enabled: true, documentId: 'doc', targets, selectedId, select: setSelectedId }}>
    <PurchaseSuggestedFixes fixes={fixes} picks={{}} disabled={false} onPick={onPick} onApply={onApply} onEdit={onEdit} />
    <PurchaseSourcePreview document={{ id: 'doc', fileName: 'bill.pdf', mimeType: 'application/pdf' }} targets={targets}
      selectedId={selectedId} onSelect={setSelectedId} canLocate />
  </PurchaseSourceContext.Provider>;
}
const twoPageMap = () => {
  const map = sourceMap();
  map.pages.push({ page: 2, width: 800, height: 1000, rotation: 0 });
  return map;
};

beforeEach(() => {
  jest.clearAllMocks();
  (apiClient.get as jest.Mock).mockResolvedValue({ sourceMap: sourceMap() });
  global.fetch = jest.fn().mockResolvedValue({ ok: true, blob: async () => new Blob(['synthetic'], { type: 'image/jpeg' }) });
  URL.createObjectURL = jest.fn().mockReturnValue('blob:test');
  URL.revokeObjectURL = jest.fn();
});

describe('suggested fixes: where the scan read the value', () => {
  it('shows a rate fix beside the retained page where the scan read it, and changes nothing', async () => {
    const { container } = renderFixes([rateFix()]);
    const crop = await screen.findByRole('img', { name: 'Where the scan read Line 3 Rate' });
    expect(screen.getByText('Where the scan read this · approximate')).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith('/api/pharmacy/purchase-invoices/documents/doc/pages/1', expect.anything());
    expect(crop).toHaveAttribute('viewBox', '620 504 240 140');
    const outline = container.querySelector('svg rect[stroke]');
    expect(outline).toHaveAttribute('stroke', 'var(--warning)');
    expect(outline).toHaveAttribute('stroke-width', '2');
    expect(container.querySelector('[class*="success"]')).toBeNull();
    expect(screen.getAllByRole('radio').map(radio => (radio as HTMLInputElement).checked)).toEqual([false, false]);
    expect(onPick).not.toHaveBeenCalled();
    expect(onApply).not.toHaveBeenCalled();
  });

  it('crops from the page the field sits on', async () => {
    const map = sourceMap();
    map.pages.push({ page: 2, width: 800, height: 1000, rotation: 0 });
    map.rows[2].regions.purchaseRate = box(2, 700, 400, 780, 420);
    (apiClient.get as jest.Mock).mockResolvedValue({ sourceMap: map });
    renderFixes([rateFix()]);
    const crop = await screen.findByRole('img', { name: 'Where the scan read Line 3 Rate' });
    expect(crop).toHaveAttribute('viewBox', '496 360 192 100');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith('/api/pharmacy/purchase-invoices/documents/doc/pages/2', expect.anything());
  });

  it('turns the crop with its page the way the preview does', async () => {
    const map = sourceMap();
    map.pages[0].rotation = 270;
    (apiClient.get as jest.Mock).mockResolvedValue({ sourceMap: map });
    const { container } = renderFixes([rateFix()]);
    await screen.findByRole('img', { name: 'Where the scan read Line 3 Rate' });
    expect(container.querySelector('svg image')?.parentElement).toHaveAttribute('transform', 'translate(0 1000) rotate(270)');
  });

  it('selects the field in the full preview when the crop is clicked, and nothing else', async () => {
    renderFixes([rateFix()]);
    fireEvent.click(await screen.findByRole('img', { name: 'Where the scan read Line 3 Rate' }));
    expect(select).toHaveBeenCalledWith('line-3-rate');
    expect(onPick).not.toHaveBeenCalled();
    expect(onApply).not.toHaveBeenCalled();
    expect(onEdit).not.toHaveBeenCalled();
  });

  it('loads the source map and each page image once, however many fixes show', async () => {
    renderFixes([rateFix(), rateFix()].map((fix, index) => ({ ...fix, id: `${fix.id}:${index}` })));
    await waitFor(() => expect(screen.getAllByRole('img', { name: 'Where the scan read Line 3 Rate' })).toHaveLength(2));
    expect(apiClient.get).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('shares the load with the preview of the same document', async () => {
    withPreview([rateFix()]);
    await screen.findByRole('img', { name: 'Where the scan read Line 3 Rate' });
    await screen.findByRole('group', { name: /Original invoice page 1/ });
    expect(apiClient.get).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('shows the crop once the preview has located the fields', async () => {
    (apiClient.get as jest.Mock).mockResolvedValue({ sourceMap: null });
    (apiClient.post as jest.Mock).mockResolvedValue(sourceMap());
    withPreview([rateFix()]);
    expect(await screen.findByText(NO_LOCATION)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Locate source fields' }));
    expect(await screen.findByRole('img', { name: 'Where the scan read Line 3 Rate' })).toBeInTheDocument();
    expect(screen.queryByText(NO_LOCATION)).toBeNull();
  });

  it('says there is no reliable location when the product box overlaps the next line\'s', async () => {
    renderFixes([productFix(4)]);
    expect(await screen.findByText(NO_LOCATION)).toBeInTheDocument();
    expect(screen.queryByRole('img')).toBeNull();
    expect(screen.queryByText(/approximate/)).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('says there is no reliable location when the field has no region', async () => {
    renderFixes([productFix(1)]);
    expect(await screen.findByText(NO_LOCATION)).toBeInTheDocument();
    expect(screen.queryByRole('img')).toBeNull();
  });

  it('says there is no reliable location, and draws no frame, when the bill has no source map', async () => {
    (apiClient.get as jest.Mock).mockResolvedValue({ sourceMap: null });
    renderFixes([rateFix()]);
    expect(await screen.findByText(NO_LOCATION)).toBeInTheDocument();
    expect(screen.queryByRole('img')).toBeNull();
    expect(screen.queryByText(/approximate/)).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('shows no crop and no location line when there is no original to compare with', () => {
    renderFixes([rateFix()], { enabled: false, documentId: undefined });
    expect(screen.queryByText(NO_LOCATION)).toBeNull();
    expect(screen.queryByRole('img')).toBeNull();
    expect(apiClient.get).not.toHaveBeenCalled();
  });

  it('lists the lines a many-line fix changes instead of cropping them', async () => {
    renderFixes([unitFix()]);
    expect(await screen.findByText('Changes Lines 2, 3, 5')).toBeInTheDocument();
    expect(screen.queryByRole('img')).toBeNull();
    expect(screen.queryByText(NO_LOCATION)).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('keeps a product that differs in pack unpicked, with nothing applied until the pick', async () => {
    const fix = productFix(0, { mismatches: [], differences: ['Pack: bill 30ML, saved 60 ml'] });
    expect(fix.preselect).toBeNull();
    renderFixes([fix]);
    await screen.findByText(NO_LOCATION);
    expect(screen.getByRole('checkbox')).not.toBeChecked();
    expect(screen.getByRole('button', { name: 'Pick the fixes to apply' })).toBeDisabled();
    expect(onPick).not.toHaveBeenCalled();
    expect(onApply).not.toHaveBeenCalled();
  });

  it.each([90, 270])('still crops on a page turned %i° when the next line box overlaps by a few percent of the height shown', async rotation => {
    const map = sourceMap();
    map.pages[0].rotation = rotation;
    map.rows[3].regions.purchaseRate = box(1, 776, 410, 856, 430);
    (apiClient.get as jest.Mock).mockResolvedValue({ sourceMap: map });
    renderFixes([rateFix()]);
    expect(await screen.findByRole('img', CROP_RATE)).toBeInTheDocument();
    expect(screen.queryByText(NO_LOCATION)).toBeNull();
  });

  it.each([90, 270])('says there is no reliable location on a page turned %i° when the next line box overlaps by more than a quarter of the height shown', async rotation => {
    const map = sourceMap();
    map.pages[0].rotation = rotation;
    map.rows[3].regions.purchaseRate = box(1, 740, 416, 820, 436);
    (apiClient.get as jest.Mock).mockResolvedValue({ sourceMap: map });
    renderFixes([rateFix()]);
    expect(await screen.findByText(NO_LOCATION)).toBeInTheDocument();
    expect(screen.queryByRole('img')).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('shows where the scan read the printed unit when a stock unit fix changes one line', async () => {
    const fix = unitFixOver([2]);
    expect(fix.where).toBe('Line 3');
    renderFixes([fix]);
    expect(await screen.findByRole('img', { name: 'Where the scan read Line 3 Stock unit' })).toBeInTheDocument();
    expect(screen.getByText('Where the scan read this · approximate')).toBeInTheDocument();
    expect(screen.queryByText(/^Changes /)).toBeNull();
    expect(fetch).toHaveBeenCalledWith('/api/pharmacy/purchase-invoices/documents/doc/pages/1', expect.anything());
  });

  it('says there is no reliable location when the one line a stock unit fix changes has no printed unit region', async () => {
    renderFixes([unitFixOver([1])]);
    expect(await screen.findByText(NO_LOCATION)).toBeInTheDocument();
    expect(screen.queryByRole('img')).toBeNull();
    expect(screen.queryByText(/^Changes /)).toBeNull();
  });

  it('lists the lines instead of cropping when a stock unit fix changes two', async () => {
    const fix = unitFixOver([1, 2]);
    expect(Object.keys((fix.choices[0].patch as { values: object }).values)).toHaveLength(2);
    renderFixes([fix]);
    expect(await screen.findByText('Changes Lines 2–3')).toBeInTheDocument();
    expect(screen.queryByRole('img')).toBeNull();
    expect(screen.queryByText(NO_LOCATION)).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('jumps the preview back to the crop\'s page when the crop of the field already selected is clicked after browsing away', async () => {
    (apiClient.get as jest.Mock).mockResolvedValue({ sourceMap: twoPageMap(), pageCount: 2 });
    render(<WithPreview fixes={[rateFix()]} />);
    const pageSelect = await screen.findByLabelText('Invoice source page');
    const crop = await screen.findByRole('img', CROP_RATE);
    await waitFor(() => expect(pageSelect).toHaveValue('1'));
    fireEvent.change(pageSelect, { target: { value: '2' } });
    expect(pageSelect).toHaveValue('2');
    fireEvent.click(crop);
    await waitFor(() => expect(pageSelect).toHaveValue('1'));
    expect(onPick).not.toHaveBeenCalled();
    expect(onApply).not.toHaveBeenCalled();
  });

  it('centres the field again when the crop of the field already shown is clicked', async () => {
    render(<WithPreview fixes={[rateFix()]} />);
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

describe('a fix that only advises', () => {
  const advisory: SuggestedFix = {
    id: 'header:gstin-check', where: 'Bill', what: 'Supplier GSTIN', notes: ['Bill reads 36ABCDE1234F1Z5, which fails the GSTIN check'],
    preselect: null, choices: [], target: 'distributor-gstin',
  } as unknown as SuggestedFix;

  it('shows its note and Edit, and no apply button when nothing can be picked', () => {
    render(<PurchaseSuggestedFixes fixes={[advisory]} picks={{}} disabled={false} onPick={jest.fn()} onApply={jest.fn()} onEdit={jest.fn()} />);
    expect(screen.getByText(/fails the GSTIN check/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Edit Bill Supplier GSTIN' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: /Pick the fixes to apply|Apply \d/ })).not.toBeInTheDocument();
  });

  it('keeps the apply button when another fix can be picked', () => {
    render(<PurchaseSuggestedFixes fixes={[advisory, rateFix()]} picks={{}} disabled={false} onPick={jest.fn()} onApply={jest.fn()} onEdit={jest.fn()} />);
    expect(screen.getByRole('button', { name: 'Pick the fixes to apply' })).toBeDisabled();
  });
});
