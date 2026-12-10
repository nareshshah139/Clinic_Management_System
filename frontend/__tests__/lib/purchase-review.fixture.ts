import type { HeaderForm, LineForm } from '@/lib/purchase-invoice-types';
import { loadReview, reviewReducer, type ReviewAction, type ReviewLoad, type ReviewState } from '@/lib/purchase-review/model';

export const GSTIN = '36ABCDE1234F1Z1';
export const FAILS_CHECK = '36ABCDE1234F1Z5';

export const header = (overrides: Partial<HeaderForm> = {}): HeaderForm => ({
  distributorName: 'Synthetic Traders', distributorAddress: '', distributorGstin: GSTIN, distributorDlNo: 'DL-TEST', distributorFoodLicense: '',
  invoiceNumber: 'SYN-001', invoiceDate: '2026-05-01', goodsReceivedDate: '2026-05-02', billType: 'CASH', dueDate: '', eWayBillNo: '', casesTransport: '',
  lrNo: '', salesmanName: '', salesmanContact: '', buyerCode: '', doctorNameOrRegNo: '', urcCode: '', handwrittenNotes: '', source: 'OCR',
  tradeDiscount: '0', specialDiscount: '0', cashDiscount: '0', damageAdjustment: '0', visibilityAmount: '0', creditDebitAdjustment: '0', tcsAmount: '0', rounding: '0',
  ...overrides,
});

export const line = (localId: string, overrides: Partial<LineForm> = {}): LineForm => ({
  localId, serialNumber: '1', productName: `Testcream ${localId}`, manufacturer: 'Testlabs', packSize: '50G', packUnitType: 'Tube',
  hsnCode: '3304', batchNumber: `TB-${localId}`, expiryMonth: '12', expiryYear: '2028', quantityPurchased: '10', freeQuantity: '0', mrp: '150', oldMrp: '',
  discountPercent: '0', specialDiscountPercent: '0', schemeAmount: '0', purchaseRate: '100', cgstPercent: '6', sgstPercent: '6', igstPercent: '0',
  ocrConfidence: '', ocrFlags: '', ...overrides,
});

/** Two lines of 10 × Rs 100 at 6+6 GST: Rs 1000 taxable and Rs 120 GST each. */
export const bill = (overrides: Partial<ReviewLoad> = {}): ReviewLoad => ({
  header: header(), lines: [line('a'), line('b', { serialNumber: '2' })], headerFlags: [],
  reported: { grossAmount: 2000, taxableAmount: 2000, totalGst: 240, netPayable: 2240, items: [{ taxableAmount: 1000, gstAmount: 120, lineTotal: 1120 }, { taxableAmount: 1000, gstAmount: 120, lineTotal: 1120 }] },
  revision: '2026-12-01T08:00:00.000Z',
  ...overrides,
});

const ready = (id: string) => ({ state: 'ready' as const, product: { id: `product-${id}`, name: `Testcream ${id}`, price: 0, manufacturerName: 'Testlabs', packSizeLabel: '50G' } });

/** A loaded bill whose products are all exact-ready. */
export function loaded(overrides: Partial<ReviewLoad> = {}): ReviewState {
  const state = loadReview(bill(overrides));
  return state.lines.reduce((next, entry) => reviewReducer(next, { type: 'productResolved', id: entry.localId, resolution: ready(entry.localId) }), state);
}

export const act = (state: ReviewState, ...actions: ReviewAction[]) => actions.reduce(reviewReducer, state);
export const verify = (row: string, crop = false): ReviewAction => ({ type: 'verify', row, crop, at: '2026-12-10T10:00:00.000Z' });
