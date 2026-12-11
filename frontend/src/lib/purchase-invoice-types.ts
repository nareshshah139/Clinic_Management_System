import type { CatalogueProduct, CatalogueResolution } from './purchase-invoice-catalogue';

export type BillType = 'CASH' | 'CREDIT' | '';
export type SourceType = 'MANUAL' | 'OCR' | 'CSV' | 'GMAIL';

export type HeaderForm = {
  distributorName: string;
  distributorAddress: string;
  distributorGstin: string;
  distributorDlNo: string;
  distributorFoodLicense: string;
  invoiceNumber: string;
  invoiceDate: string;
  goodsReceivedDate: string;
  billType: BillType;
  dueDate: string;
  eWayBillNo: string;
  casesTransport: string;
  lrNo: string;
  salesmanName: string;
  salesmanContact: string;
  buyerCode: string;
  doctorNameOrRegNo: string;
  urcCode: string;
  handwrittenNotes: string;
  source: SourceType;
  tradeDiscount: string;
  specialDiscount: string;
  cashDiscount: string;
  damageAdjustment: string;
  visibilityAmount: string;
  creditDebitAdjustment: string;
  tcsAmount: string;
  rounding: string;
};

export type LineForm = {
  productKind?: NonNullable<CatalogueProduct['productKind']>;
  recordPackOnProduct?: string;
  ocrSourceRef?: string;
  ocrLineKey?: string;
  learnedCorrections?: string;
  localId: string;
  serialNumber: string;
  productName: string;
  manufacturer: string;
  packSize: string;
  packUnitType: string;
  likelyPackUnitType?: string;
  hsnCode: string;
  batchNumber: string;
  expiryMonth: string;
  expiryYear: string;
  quantityPurchased: string;
  freeQuantity: string;
  mrp: string;
  oldMrp: string;
  discountPercent: string;
  specialDiscountPercent: string;
  schemeAmount: string;
  purchaseRate: string;
  cgstPercent: string;
  sgstPercent: string;
  igstPercent: string;
  ocrConfidence: string;
  ocrFlags: string;
  /** 'yes' when staff explicitly confirmed this line as 0% GST; any rate edit clears it. */
  gstZeroConfirmed?: string;
};

type TextKeys<T> = { [K in keyof T]-?: T[K] extends string ? K : never }[keyof T];
export type HeaderField = TextKeys<HeaderForm>;
export type LineField = TextKeys<LineForm>;

export type MasterDrug = CatalogueProduct;

export type MasterCandidate = {
  drug: MasterDrug;
  score: number;
  confidence: 'HIGH' | 'MEDIUM' | 'LOW';
  reasons?: string[];
  sameName?: boolean;
  differences?: string[];
  mismatches?: string[];
};

export type MasterMatch = {
  catalogueResolution?: CatalogueResolution;
  matchLabel?: 'Same product' | 'Possible match' | 'Not in inventory';
  lineIndex: number;
  ocr: Record<string, unknown>;
  candidates: MasterCandidate[];
  recommendedAction: 'MATCH_EXISTING' | 'REVIEW_MATCHES' | 'CREATE_NEW';
};
