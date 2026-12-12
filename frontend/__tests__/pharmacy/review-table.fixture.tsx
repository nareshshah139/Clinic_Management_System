import { useMemo, useReducer, useRef, useState } from 'react';
import { ReviewTable, type ReviewSource, type ReviewTableHandle, type Settled } from '@/components/pharmacy/review-table/ReviewTable';
import type { CatalogueRow } from '@/lib/purchase-invoice-catalogue';
import type { PurchaseSourceMap, SourceBox } from '@/lib/purchase-invoice-source';
import type { HeaderForm, LineForm, MasterMatch } from '@/lib/purchase-invoice-types';
import { calculateTotals } from '@/lib/purchase-review/calc';
import { nextStep, type ReviewContext } from '@/lib/purchase-review/checks';
import { emptyLine, loadReview, reviewReducer, type ReviewLoad, type ReviewState } from '@/lib/purchase-review/model';
import { suggestedFixes, type SavedSupplier, type SuggestedFix } from '@/lib/purchase-suggested-fixes';
import type { CosmeticCreateGroup } from '@/lib/purchase-product-kind';

/** Synthetic bills shaped like the prototype's two real bills. Every name and number here is made up. */

export const DOCUMENT_ID = 'doc-synthetic';
export const TODAY = '2026-12-10';

const header = (overrides: Partial<HeaderForm>): HeaderForm => ({
  distributorName: '', distributorAddress: '12 Test Lane, Hyderabad', distributorGstin: '', distributorDlNo: 'DL-SYN-01', distributorFoodLicense: '',
  invoiceNumber: '', invoiceDate: '', goodsReceivedDate: '', billType: 'CREDIT', dueDate: '', eWayBillNo: '', casesTransport: '',
  lrNo: '', salesmanName: '', salesmanContact: '', buyerCode: '', doctorNameOrRegNo: '', urcCode: '', handwrittenNotes: '', source: 'OCR',
  tradeDiscount: '0', specialDiscount: '0', cashDiscount: '0', damageAdjustment: '0', visibilityAmount: '0', creditDebitAdjustment: '0', tcsAmount: '0', rounding: '0',
  ...overrides,
});

type Row = [name: string, pack: string, unit: string, hsn: string, batch: string, month: string, year: string, qty: string, free: string, rate: string, mrp: string, disc: string, gst: [string, string, string]];

const line = (index: number, [name, pack, unit, hsn, batch, month, year, qty, free, rate, mrp, disc, [cgst, sgst, igst]]: Row): LineForm => ({
  localId: `l${index + 1}`, serialNumber: String(index + 1), productName: name, manufacturer: '', packSize: pack, packUnitType: unit, hsnCode: hsn,
  batchNumber: batch, expiryMonth: month, expiryYear: year, quantityPurchased: qty, freeQuantity: free, mrp, oldMrp: '', discountPercent: disc,
  specialDiscountPercent: '0', schemeAmount: '0', purchaseRate: rate, cgstPercent: cgst, sgstPercent: sgst, igstPercent: igst,
  ocrConfidence: '', ocrFlags: '', ocrSourceRef: `${DOCUMENT_ID}:${index}`,
});

const ZERO: [string, string, string] = ['0', '0', '0'];

/** Ten lines, every line read at 0% GST, printed line totals that include 18% GST, a GSTIN with one look-alike repair. */
const SKIN_ROWS: Row[] = [
  ['LUMEDERM CREME 200ML', '200ML', 'Tube', '330499', 'T1001', '3', '2029', '10', '5', '500.00', '699.00', '0', ZERO],
  ['LUMEDERM BALM (B)', '200ML', 'Tube', '330499', 'T1002', '11', '2028', '6', '3', '1200.00', '1649.00', '0', ZERO],
  ['LUMEDERM WASH', '200ML', 'Tube', '330499', 'T1003', '1', '2029', '4', '2', '550.00', '749.00', '0', ZERO],
  ['ARNIVA GEL+', '40ML', 'Tube', '330499', 'T1004', '1', '2029', '4', '2', '900.00', '1249.00', '0', ZERO],
  ['SOLAGUARD FLUID IN', '40ML', 'Bottle', '33049990', 'T1005', '12', '2028', '10', '5', '1400.00', '1949.00', '0', ZERO],
  ['SOLAGUARD FLUID TI', '40ML', 'Bottle', '33049990', 'T1006', '9', '2028', '2', '0', '1450.00', '1999.00', '0', ZERO],
  ['SOLAGUARD FLUID TI', '40ML', 'Bottle', '33049990', 'T1006', '9', '2028', '4', '2', '1450.00', '1999.00', '0', ZERO],
  ['SOLAGUARD FLUID TI', '40ML', 'Bottle', '33049990', 'T1006', '9', '2028', '0', '1', '1450.00', '1999.00', '0', ZERO],
  ['SEBALANCE HYDRA', '40ML', 'Tube', '330499', 'T1009', '3', '2029', '10', '5', '850.00', '1199.00', '0', ZERO],
  ['SEBALANCE FOAM', '200ML', 'Tube', '330499', 'T1010', '4', '2028', '10', '5', '1100.00', '1499.00', '0', ZERO],
];
const SKIN_LINE_TOTALS = ['5900.00', '8496.00', '2596.00', '4248.00', '16520.00', '3422.00', '6844.00', '0.00', '10030.00', '12980.00'];

export const SKIN_GSTIN_READ = '36AAOFS4321K1ZU';
export const SKIN_GSTIN_FIXED = '36AAQFS4321K1ZU';

export const skinBill: ReviewLoad = {
  header: header({
    distributorName: 'SYNTHETIC SKIN DISTRIBUTORS', distributorGstin: SKIN_GSTIN_READ, invoiceNumber: 'SYN4001',
    invoiceDate: '2026-11-30', goodsReceivedDate: '2026-12-07', dueDate: '2027-01-07',
  }),
  lines: SKIN_ROWS.map((row, index) => line(index, row)),
  headerFlags: [],
  reported: {
    grossAmount: '60200.00', taxableAmount: '60200.00', totalGst: '10836.00', netPayable: '71036.00',
    items: SKIN_LINE_TOTALS.map(lineTotal => ({ lineTotal })),
  },
  revision: '2026-12-08T09:00:00.000Z',
};

export const PHARMA_GSTIN = '36AABCT5521R1ZW';

/** One discounted line whose printed line total is quantity × rate; a saved supplier; a printed net rounded to the rupee. */
export const serumBill: ReviewLoad = {
  header: header({
    distributorName: 'SYNTHETIC PHARMA TRADERS PRIVATE LIMITED', distributorGstin: PHARMA_GSTIN, invoiceNumber: 'SP-26-7001',
    invoiceDate: '2026-11-21', goodsReceivedDate: '2026-11-21', dueDate: '2026-12-26',
  }),
  lines: [line(0, ['LUMINA DUAL SERUM 30ML', '30ML', 'Tube', '33041000', 'B7700123', '5', '2029', '10', '4', '2480.50', '3480.00', '5', ['9', '9', '0']])],
  headerFlags: [],
  reported: { grossAmount: '23564.75', taxableAmount: '23564.75', totalGst: '4241.66', netPayable: '27806.00', items: [{ lineTotal: '24805.00' }] },
  revision: '2026-12-08T09:00:00.000Z',
};

export const serumSuppliers: SavedSupplier[] = [{ id: 'sup-pharma', name: 'SYNTHETIC PHARMA TRADERS PRIVATE LIMITED', gstNumber: PHARMA_GSTIN, creditDays: 35 }];

const matchesFor = (bill: ReviewLoad): MasterMatch[] =>
  bill.lines.map((_, lineIndex) => ({ lineIndex, ocr: {}, candidates: [], recommendedAction: 'CREATE_NEW', catalogueResolution: { state: 'missing' } }));

const PAGE = { page: 1, width: 2000, height: 1125, rotation: 0 };

const HEADER_BOXES = {
  distributorName: { value: '', box: [1, 60, 40, 420, 70] },
  distributorGstin: { value: '', box: [1, 60, 80, 260, 96] },
  invoiceNumber: { value: '', box: [1, 700, 40, 820, 56] },
  invoiceDate: { value: '', box: [1, 700, 62, 820, 78] },
  grossAmount: { value: '', box: [1, 800, 820, 900, 836] },
  totalGst: { value: '', box: [1, 800, 842, 900, 858] },
  netPayable: { value: '', box: [1, 800, 880, 900, 898] },
} satisfies PurchaseSourceMap['headers'];
const rowRegions = (top: number, height: number): Record<string, SourceBox> => ({
  quantityPurchased: [1, 60, top, 90, top + height], productName: [1, 120, top, 460, top + height], batchNumber: [1, 600, top, 680, top + height],
});

/** Skin bill rows are 16 px apart with 34 px tall boxes, so every line box overlaps its neighbours and crops are approximate. */
export const skinMap: PurchaseSourceMap = {
  version: 1,
  pages: [PAGE],
  headers: HEADER_BOXES,
  rows: SKIN_ROWS.map((row, index) => ({ index, values: { productName: row[0], batchNumber: row[4] }, regions: rowRegions(300 + index * 14, 30) })),
};

/** One well-separated row, so its crop frames the row's boxes. */
export const serumMap: PurchaseSourceMap = {
  version: 1,
  pages: [PAGE],
  headers: HEADER_BOXES,
  rows: [{ index: 0, values: { productName: 'LUMINA DUAL SERUM 30ML', batchNumber: 'B7700123' }, regions: rowRegions(300, 22) }],
};

export type SyntheticBill = { load: ReviewLoad; map: PurchaseSourceMap; suppliers: SavedSupplier[]; title: string };
export const BILLS: Record<'skin' | 'serum', SyntheticBill> = {
  skin: { load: skinBill, map: skinMap, suppliers: [], title: 'SYNTHETIC SKIN DISTRIBUTORS · SYN4001 · 10 lines · synthetic' },
  serum: { load: serumBill, map: serumMap, suppliers: serumSuppliers, title: 'SYNTHETIC PHARMA TRADERS PRIVATE LIMITED · SP-26-7001 · 1 line · synthetic' },
};

const blankPage = 'data:image/svg+xml;utf8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="2000" height="1125"><rect width="2000" height="1125" fill="#eee"/></svg>');

/** The suggested-fix input the Workbench builds today, from the review state. */
export function fixesFor(state: ReviewState, suppliers: readonly SavedSupplier[] | null, catalogue: readonly CatalogueRow[], masterMatches: readonly MasterMatch[]): SuggestedFix[] {
  const totals = calculateTotals(state.header, state.lines);
  return suggestedFixes({
    header: state.header, headerFlags: state.flags.header, headerLearned: state.headerLearned,
    lines: state.lines.map(entry => ({ line: entry, flags: state.flags.lines[entry.localId] ?? [] })),
    printedAmounts: { ...state.printed.header, items: state.lines.map(entry => state.printed.lines[entry.localId] ?? {}) },
    totals: { taxableAmount: totals.taxableAmount, totalGst: totals.totalGst, tcsAmount: totals.tcsAmount, rounding: totals.rounding },
    catalogue, masterMatches, matchedLines: new Set(), suppliers, canSaveSupplier: true, today: TODAY,
  });
}

const missingAll = (state: ReviewState) =>
  state.lines.reduce((next, entry) => reviewReducer(next, { type: 'productResolved', id: entry.localId, resolution: { state: 'missing' } }), state);

/**
 * Stand-in for the Workbench in T3: owns the reducer, runs the catalogue and supplier effects synchronously, and renders
 * the bar's main button from `nextStep`. Picked bill-wide fixes stay listed after the fixes are rebuilt.
 */
export function ReviewHost({ bill, withSource = true, bar = true, locked = false, settled, pageUrl = blankPage, userId }: { bill: SyntheticBill; withSource?: boolean; bar?: boolean; locked?: boolean; settled?: Settled; pageUrl?: string; userId?: string }) {
  const [state, dispatch] = useReducer(reviewReducer, bill.load, load => missingAll(loadReview(load)));
  const [suppliers, setSuppliers] = useState<SavedSupplier[]>(bill.suppliers);
  const [whole, setWhole] = useState(false);
  const table = useRef<ReviewTableHandle>(null);
  const kept = useRef(new Map<string, SuggestedFix>());
  const matches = useMemo(() => matchesFor(bill.load), [bill.load]);
  const catalogue = useMemo<CatalogueRow[]>(() => state.lines.map((entry, lineIndex) => ({ localId: entry.localId, lineIndex, name: entry.productName, resolution: state.products[entry.localId] ?? { state: 'unchecked' } })), [state.lines, state.products]);
  const fixes = useMemo(() => {
    const live = fixesFor(state, suppliers, catalogue, matches);
    for (const fix of live) kept.current.set(fix.id, fix);
    const picked = Object.keys(state.billWide).filter(id => !live.some(fix => fix.id === id)).flatMap(id => kept.current.get(id) ?? []);
    return [...picked, ...live];
  }, [state, suppliers, catalogue, matches]);
  const ctx: ReviewContext = { suppliers, fixes };
  const source: ReviewSource | undefined = withSource ? { documentId: DOCUMENT_ID, map: bill.map, pages: { 1: { status: 'ready', url: pageUrl } }, loadPage: () => {} } : undefined;
  const step = nextStep(state, ctx);
  const serial = useRef(bill.load.lines.length);
  const create = (group: CosmeticCreateGroup) => group.localIds.forEach(id => dispatch({
    type: 'productResolved', id, resolution: { state: 'ready', product: { id: `p-${id}`, name: state.lines.find(entry => entry.localId === id)!.productName, price: 0, manufacturerName: '', packSizeLabel: '', productKind: 'COSMETIC' } },
  }));
  return <>
    <ReviewTable
      ref={table} state={state} dispatch={dispatch} ctx={ctx} source={source} matches={matches} title={bill.title} locked={locked} settled={settled} userId={userId}
      access={{ edit: true, verify: true, catalogDetails: true, sourceHighlights: true }}
      newLine={() => { serial.current += 1; return emptyLine(`l${serial.current}`, serial.current, '2028'); }}
      onSaveSupplier={supplier => setSuppliers(list => [...list, { id: `sup-${list.length + 1}`, name: supplier.name, gstNumber: supplier.gstNumber }])}
      onCreateCosmetic={create}
      onWholeBill={() => setWhole(true)}
    />
    {whole && <div role="dialog" aria-modal="true" aria-label="Whole bill" className="fixed inset-0 z-[70] flex items-center justify-center bg-black/60 p-5" onClick={() => setWhole(false)}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={pageUrl} alt="Whole bill" className="max-h-[calc(100vh-80px)] max-w-full rounded-md" />
    </div>}
    {bar && <footer aria-label="Invoice actions" className="sticky bottom-0 z-40 mt-auto flex items-center gap-3 border-t bg-background px-6 py-3">
      <button type="button" className="ml-auto h-10 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground" onClick={() => table.current?.goTo(step)}>
        {step.kind === 'final' ? 'Add stock' : step.label}
      </button>
    </footer>}
  </>;
}
