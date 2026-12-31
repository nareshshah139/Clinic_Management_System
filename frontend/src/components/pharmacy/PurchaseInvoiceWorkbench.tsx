"use client";

import { displayUtcDate, displayClinicDate } from '@/lib/date-display';
import { Spinner } from '@/components/ui/spinner';
import { assessCatalogue, catalogueFieldLabels, catalogueFields, catalogueFingerprint, sameCatalogueRequest, type CatalogueAssessment, type CatalogueRequest, type CatalogueRow } from '@/lib/purchase-invoice-catalogue';
import { PurchaseDocumentActions } from "@/components/inventory/PurchaseDocumentActions";
import {
  Fragment,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ChevronDown,
  FileSearch,
  Plus,
  RefreshCw,
  Send,
  Trash2,
  Truck,
} from "lucide-react";
import {
  PurchaseSourceContext,
  PurchaseSourcePreview,
  SourceFieldLink,
} from "./PurchaseSourcePreview";
import {
  HEADER_SOURCE_IDS,
  LINE_SOURCE_IDS,
  sourceFieldLabel,
  type SourceTarget,
} from "@/lib/purchase-invoice-source";
import {
  PurchaseProductDetails, PurchaseProductKind,
  type PurchaseProductCatalog,
} from "./PurchaseProductDetails";
import { PurchaseManualMatchSearch } from "./PurchaseManualMatchSearch";
import { PurchaseSuggestedFixes } from "./PurchaseSuggestedFixes";
import { PurchaseSupplierReview } from "./PurchaseSupplierReview";
import { usePurchaseSuppliers } from "./usePurchaseSuppliers";
import { PurchaseLearnedChips } from "./PurchaseLearnedChip";
import { parseLearnedCorrections, readLearnedCorrections, serializeLearnedCorrections, undoLearnedCorrection, flagsAfterUndo, undoConflicts, type LearnedCorrection } from "@/lib/purchase-learning";
import { applyFixPlan, withoutLearnedCheck, withoutStaleScanUnit } from "./purchase-fix-apply";
import { PurchaseScanProgress } from "./PurchaseScanProgress";
import { appliedFixes, fixCoverage, pickFix, planFixes, suggestedFixes, type FixPicks, type SuggestedFix } from "@/lib/purchase-suggested-fixes";
import { nextStep } from "@/lib/purchase-next-step";
import { resolvedServerIssues } from "@/lib/purchase-current-issues";

const STALE_LINE_ISSUES = "Saved line checks are out of date because a row was removed. Save the bill to check it again.";
import { AgreedTermHint, AgreedTermsPanel, useAgreedTerms } from "./AgreedTerms";
import { PurchaseOcrChecklist } from "./PurchaseOcrChecklist";
import { PurchaseReviewSummary, checksLeftLabel, invoiceTotalState, reviewLeftLabel } from "./PurchaseReviewSummary";
import { PurchaseReviewSection, useReviewDisclosure } from "./PurchaseReviewSection";
import { ReviewStatus, ReviewLegend, reviewColors, type ReviewTone } from "@/components/ui/ReviewStatus";
import { PurchaseFieldReviewContext, PurchaseFieldStatus, usePurchaseFieldTone, purchaseCheckInvalid, purchaseExpiryInvalid, pendingPurchaseOcrFlags, purchaseCheckSnapshot, confirmPurchaseChecks, type PurchaseCheckedFields } from "./PurchaseFieldReview";
import { PurchaseHelp, PurchaseStatusCue } from "./PurchaseHelp";
import {
  TYPING_TARGET,
  CHECK_STOP_RING,
  focusPurchaseCheckStop,
  focusPurchaseField,
  groupPurchaseOcrFlags,
  purchaseCheckStops,
  purchaseBlockingIssues,
  purchaseInvoiceStatusLabel,
  purchaseInvoiceReviewTone,
  purchaseIssueText,
  purchaseReviewIssue,
  splitFlags,
  uniquePurchaseReviewIssues,
} from "@/lib/purchase-invoice-review";
import { purchaseRecovery, purchaseRecoveryTarget, purchaseDifferences, isPurchaseReadback, canCorrectPurchase, type PurchaseAttempt, type PurchaseRecovery } from "@/lib/purchase-invoice-recovery";
import { useDashboardUser } from "@/components/layout/dashboard-user-context";
import {
  preserveInvoiceTotals,
  amountsAsRead,
  headerReviewValues,
  reportedAmountErrors,
  reportedHeaderAmounts,
  printedHeaderAmounts,
  reportedLineAmounts,
} from "@/lib/purchase-invoice-totals";
import { usePurchasePermissions } from "@/hooks/usePurchasePermissions";
import { previewPurchaseTerms, applyPurchaseTerms, undoPurchaseTerms, type SharedTerms, type SharedTermPreview } from "@/lib/purchase-invoice-batch";
import { apiClient } from "@/lib/api";
import { handleUnauthorizedRedirect } from "@/lib/authRedirect";
import { getErrorMessage } from "@/lib/utils";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { LineCell, LineUnitCell, PurchaseLineViewToggle, usePurchaseLineView } from "./PurchaseLineTable";
import { Textarea } from "@/components/ui/textarea";
import { useConfirm, usePrompt } from "@/components/ui/confirm-dialog";
import { NativeSelect } from '@/components/ui/native-select';
import { STOCK_UNITS, stockUnitFor, stockUnitLabel } from '@/lib/stock-unit';
import type { BillType, HeaderForm, LineForm, MasterCandidate, MasterDrug, MasterMatch, SourceType } from '@/lib/purchase-invoice-types';

type PurchaseStatus =
  | "DRAFT"
  | "OCR_REVIEW_REQUIRED"
  | "RECONCILIATION_FAILED"
  | "REVIEWED"
  | "STOCK_COMMITTED"
  | "CANCELLED";

type PurchaseInvoiceItem = {
  ocrSourceRef?: string;
  ocrLineKey?: string;
  id?: string;
  lineNumber: number;
  ocrConfidence?: number | null;
  productName: string;
  manufacturer: string;
  packSize: string;
  hsnCode: string;
  batchNumber: string;
  expiryMonth: number;
  expiryYear: number;
  quantityPurchased: number;
  freeQuantity: number;
  mrp: number;
  purchaseRate: number;
  taxableAmount: number;
  gstAmount: number;
  lineTotal: number;
  ocrFlags?: string[];
};

type CommittedItem = {
  lineNumber: number;
  productName: string;
  inventoryItemId: string;
  quantityCommitted: number;
  purchasedQuantity: number;
  freeQuantity: number;
  batchNumber: string;
  expiryDate: string;
};

type OriginalDocument = {
  id: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  purchaseInvoiceId?: string | null;
};

type PurchaseInvoice = {
  id: string;
  updatedAt?: string;
  distributorName: string;
  distributorGstin: string;
  invoiceNumber: string;
  invoiceDate: string;
  goodsReceivedDate?: string | null;
  billType: BillType;
  source?: SourceType;
  dueDate?: string | null;
  status: PurchaseStatus;
  grossAmount: number;
  taxableAmount: number;
  totalGst: number;
  netPayable: number;
  ocrFlags?: string[];
  unresolvedOcrFlags?: number;
  reconciliationIssues?: string[];
  handwrittenNotes?: string | null;
  stockCommitReference?: string | null;
  workflowReceiptId?: string | null;
  stockCommittedAt?: string | null;
  items?: PurchaseInvoiceItem[];
  committedItems?: CommittedItem[];
  documents?: OriginalDocument[];
};

type PurchaseListResponse = {
  data?: PurchaseInvoice[];
  pagination?: {
    total?: number;
    page?: number;
    limit?: number;
    pages?: number;
  };
};

type ExtractedPurchaseLine = Partial<{
  productKind: PurchaseProductCatalog["productKind"];
  ocrSourceRef: string;
  ocrLineKey: string;
  learnedCorrections: unknown;
  serialNumber: number | string;
  productName: string;
  manufacturer: string;
  packSize: string;
  packUnitType: string;
  likelyPackUnitType: string | null;
  hsnCode: string;
  batchNumber: string;
  expiryMonth: number | string;
  expiryYear: number | string;
  quantityPurchased: number | string;
  freeQuantity: number | string;
  mrp: number | string;
  oldMrp: number | string;
  discountPercent: number | string;
  specialDiscountPercent: number | string;
  schemeAmount: number | string;
  purchaseRate: number | string;
  cgstPercent: number | string;
  sgstPercent: number | string;
  igstPercent: number | string;
  ocrConfidence: number | string;
  ocrFlags: string[];
}>;

type ExtractedPurchaseDraft = Partial<HeaderForm> &
  Partial<{
    ocrFlags: string[];
    learnedCorrections: unknown;
    items: ExtractedPurchaseLine[];
    sourceDocumentId: string;
  }>;

type OcrExtractionResponse = {
  sourceDocument?: OriginalDocument;
  draft?: ExtractedPurchaseDraft;
  masterMatches?: MasterMatchResponse;
  invoice?: PurchaseInvoice | null;
  automation?: {
    status: "NOT_SAVED" | "SAVED_FOR_REVIEW" | "STOCK_COMMITTED" | "DUPLICATE";
    issues: string[];
  };
  extraction?: {
    fileName?: string;
    pageCount?: number;
    includedPageCount?: number;
    flags?: string[];
    extractedAt?: string;
  };
};

type MasterMatchResponse = {
  matches?: MasterMatch[];
};

type MasterConfirmationResponse = {
  action: "MATCH_EXISTING" | "CREATE_NEW";
  drug: MasterDrug;
  linePatch?: Partial<
    Record<keyof LineForm, string | number | null | undefined>
  >;
  message?: string;
};

type MasterStatus = {
  action: "MATCH_EXISTING" | "CREATE_NEW";
  drug: MasterDrug;
  message?: string;
};

type LineAmounts = {
  gross: number;
  taxable: number;
  cgst: number;
  sgst: number;
  igst: number;
  gst: number;
  total: number;
};

type ImportAttemptOutcome = { attemptId?: string; outcome?: string; invoiceId?: string | null };

function liveImportAgreesWithAttempt(data: OcrExtractionResponse, attempt: ImportAttemptOutcome, attemptId: string) {
  if (attempt.attemptId !== attemptId) return false;
  if (data.automation?.status === "NOT_SAVED") return attempt.outcome === "NO_STOCK_WRITTEN" && attempt.invoiceId === null;
  if (data.automation?.status === "DUPLICATE") return ["DRAFT_SAVED", "STOCK_COMMITTED"].includes(attempt.outcome || "") && !!data.invoice?.id && attempt.invoiceId === data.invoice.id;
  return false;
}

const GSTIN_PATTERN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

const currency = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  minimumFractionDigits: 2,
});

const numberFormat = new Intl.NumberFormat("en-IN", {
  maximumFractionDigits: 2,
});

function makeLocalId() {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `line-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function randomUuid() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64; bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
}

function toDateInput(date: Date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function dateInputFromIso(value?: string | null) {
  if (!value) return "";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? "" : toDateInput(parsed);
}

function todayInput() {
  return toDateInput(new Date());
}

function nextExpiryYear() {
  return String(new Date().getFullYear() + 1);
}

function money(value: number) {
  return Math.round(value * 100) / 100;
}

function numeric(value: string | number | undefined | null) {
  if (value === "" || value === null || value === undefined) return 0;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function optionalString(value: string) {
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function formString(value: unknown, fallback = "") {
  if (value === null || value === undefined) return fallback;
  return String(value);
}

function patchedLine(line: LineForm, patch: NonNullable<MasterConfirmationResponse["linePatch"]>): LineForm {
  return withoutStaleScanUnit(line, {
    ...line,
    productName: patch.productName !== undefined ? formString(patch.productName) : line.productName,
    manufacturer: patch.manufacturer !== undefined ? formString(patch.manufacturer) : line.manufacturer,
    packSize: patch.packSize !== undefined ? formString(patch.packSize) : line.packSize,
    packUnitType: patch.packUnitType !== undefined ? formString(patch.packUnitType) : line.packUnitType,
    recordPackOnProduct: patch.recordPackOnProduct ? formString(patch.recordPackOnProduct) : undefined,
    mrp: patch.mrp !== undefined ? formString(patch.mrp) : line.mrp,
    purchaseRate: patch.purchaseRate !== undefined ? formString(patch.purchaseRate) : line.purchaseRate,
  });
}

function defaultHeader(): HeaderForm {
  const today = todayInput();
  return {
    distributorName: "",
    distributorAddress: "",
    distributorGstin: "",
    distributorDlNo: "",
    distributorFoodLicense: "",
    invoiceNumber: "",
    invoiceDate: today,
    goodsReceivedDate: today,
    billType: "CASH",
    dueDate: "",
    eWayBillNo: "",
    casesTransport: "",
    lrNo: "",
    salesmanName: "",
    salesmanContact: "",
    buyerCode: "",
    doctorNameOrRegNo: "",
    urcCode: "",
    handwrittenNotes: "",
    source: "MANUAL",
    tradeDiscount: "0",
    specialDiscount: "0",
    cashDiscount: "0",
    damageAdjustment: "0",
    visibilityAmount: "0",
    creditDebitAdjustment: "0",
    tcsAmount: "0",
    rounding: "0",
  };
}

function emptyLine(serialNumber: number): LineForm {
  return {
    localId: makeLocalId(),
    serialNumber: String(serialNumber),
    productName: "",
    manufacturer: "",
    packSize: "",
    packUnitType: "Strip",
    hsnCode: "",
    batchNumber: "",
    expiryMonth: "12",
    expiryYear: nextExpiryYear(),
    quantityPurchased: "1",
    freeQuantity: "0",
    mrp: "0",
    oldMrp: "",
    discountPercent: "0",
    specialDiscountPercent: "0",
    schemeAmount: "0",
    purchaseRate: "0",
    cgstPercent: "6",
    sgstPercent: "6",
    igstPercent: "0",
    ocrConfidence: "",
    ocrFlags: "",
  };
}

function calculateLine(line: LineForm): LineAmounts {
  const purchasedQty = numeric(line.quantityPurchased);
  const rate = numeric(line.purchaseRate);
  const discountPercent = Math.min(
    100,
    Math.max(0, numeric(line.discountPercent)),
  );
  const specialDiscountPercent = Math.min(
    100,
    Math.max(0, numeric(line.specialDiscountPercent)),
  );
  const discountMultiplier = Math.max(
    0,
    1 - (discountPercent + specialDiscountPercent) / 100,
  );
  const gross = money(purchasedQty * rate);
  const taxable = money(
    gross * discountMultiplier - numeric(line.schemeAmount),
  );
  const cgst = money((taxable * numeric(line.cgstPercent)) / 100);
  const sgst = money((taxable * numeric(line.sgstPercent)) / 100);
  const igst = money((taxable * numeric(line.igstPercent)) / 100);
  const gst = money(cgst + sgst + igst);
  return {
    gross,
    taxable,
    cgst,
    sgst,
    igst,
    gst,
    total: money(taxable + gst),
  };
}

function headerDiscountTotal(header: HeaderForm) {
  return money(
    numeric(header.tradeDiscount) +
      numeric(header.specialDiscount) +
      numeric(header.cashDiscount) +
      numeric(header.damageAdjustment) +
      numeric(header.visibilityAmount) +
      numeric(header.creditDebitAdjustment),
  );
}

function calculateTotals(header: HeaderForm, lines: LineForm[]) {
  const lineAmounts = lines.map(calculateLine);
  const taxableAmount = money(
    lineAmounts.reduce((sum, line) => sum + line.taxable, 0),
  );
  const totalCgst = money(
    lineAmounts.reduce((sum, line) => sum + line.cgst, 0),
  );
  const totalSgst = money(
    lineAmounts.reduce((sum, line) => sum + line.sgst, 0),
  );
  const totalIgst = money(
    lineAmounts.reduce((sum, line) => sum + line.igst, 0),
  );
  const totalGst = money(totalCgst + totalSgst + totalIgst);
  const adjustments = headerDiscountTotal(header);
  const grossAmount = money(taxableAmount + adjustments);
  const tcsAmount = money(numeric(header.tcsAmount));
  const rounding = money(numeric(header.rounding));
  const netPayable = money(taxableAmount + totalGst + tcsAmount + rounding);

  return {
    grossAmount,
    taxableAmount,
    totalCgst,
    totalSgst,
    totalIgst,
    totalGst,
    tcsAmount,
    rounding,
    netPayable,
  };
}

/**
 * @cc [owner:nareshshah139,label:calculation] purchase-receipt-margin-basis
 * Quantity summaries MUST use paid plus free quantities in each declared stock unit, without
 * multiplying by pack contents. Indicative margin MUST compare tax-exclusive MRP sales for
 * those received units with taxable line cost; missing MRP MUST remain unknown.
 */
function calculateReceiptSummary(lines: LineForm[]) {
  const paid = lines.reduce(
    (sum, line) => sum + numeric(line.quantityPurchased),
    0,
  );
  const free = lines.reduce((sum, line) => sum + numeric(line.freeQuantity), 0);
  let expectedSales = 0;
  let taxableCost = 0;
  let marginKnown = lines.length > 0;
  for (const line of lines) {
    const quantity =
      Number(line.quantityPurchased) + Number(line.freeQuantity || 0);
    const mrp = Number(line.mrp);
    const gstRate =
      Number(line.cgstPercent || 0) +
      Number(line.sgstPercent || 0) +
      Number(line.igstPercent || 0);
    const cost = calculateLine(line).taxable;
    if (
      !Number.isFinite(quantity) ||
      quantity <= 0 ||
      Number(line.quantityPurchased) < 0 ||
      Number(line.freeQuantity || 0) < 0 ||
      !Number.isFinite(mrp) ||
      mrp <= 0 ||
      !Number.isFinite(gstRate) ||
      gstRate < 0 ||
      !Number.isFinite(cost) ||
      cost < 0
    ) {
      marginKnown = false;
      continue;
    }
    expectedSales += (quantity * mrp) / (1 + gstRate / 100);
    taxableCost += cost;
  }
  return {
    paid,
    free,
    received: paid + free,
    marginPercent:
      marginKnown && expectedSales > 0
        ? ((expectedSales - taxableCost) / expectedSales) * 100
        : null,
  };
}

function parseDateInput(value: string) {
  const parsed = new Date(`${value}T00:00:00`);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed;
}

function isExpiredLine(line: LineForm) {
  const month = numeric(line.expiryMonth);
  const year = numeric(line.expiryYear);
  if (!Number.isInteger(month) || !Number.isInteger(year)) return false;
  const expiry = new Date(year, month, 0, 23, 59, 59, 999);
  return expiry.getTime() < Date.now();
}

function validateDraft(header: HeaderForm, lines: LineForm[]) {
  const errors: string[] = [];
  const requiredHeader: Array<[keyof HeaderForm, string]> = [
    ["distributorName", "Distributor name"],
    ["distributorGstin", "Distributor GSTIN"],
    ["invoiceNumber", "Invoice number"],
    ["invoiceDate", "Invoice date"],
  ];

  for (const [key, label] of requiredHeader) {
    if (!header[key].trim()) errors.push(`${label} is required`);
  }

  if (!["CASH", "CREDIT"].includes(header.billType))
    errors.push("Select the verified bill type");
  const gstin = header.distributorGstin.trim().toUpperCase();
  if (gstin && !GSTIN_PATTERN.test(gstin)) {
    errors.push("Distributor GSTIN must be a valid 15-character GSTIN");
  }

  const invoiceDate = parseDateInput(header.invoiceDate);
  const goodsDate = header.goodsReceivedDate
    ? parseDateInput(header.goodsReceivedDate)
    : undefined;
  const dueDate = header.dueDate ? parseDateInput(header.dueDate) : undefined;
  if (!invoiceDate) errors.push("Invoice date must be valid");
  if (header.goodsReceivedDate && !goodsDate) {
    errors.push("Goods received date must be valid");
  }
  if (header.dueDate && !dueDate) errors.push("Due date must be valid");
  if (invoiceDate && goodsDate && goodsDate < invoiceDate) {
    errors.push("Goods received date cannot be before invoice date");
  }
  if (invoiceDate && dueDate && dueDate < invoiceDate) {
    errors.push("Due date cannot be before invoice date");
  }
  if (Math.abs(numeric(header.rounding)) > 1) {
    errors.push("Rounding adjustment cannot exceed Rs. 1");
  }

  if (lines.length === 0) {
    errors.push("At least one purchase line is required");
  }

  lines.forEach((line, index) => {
    const prefix = `Line ${index + 1}`;
    const requiredLine: Array<[keyof LineForm, string]> = [
      ["productName", "product"],
    ];
    for (const [key, label] of requiredLine) {
      if (!line[key]?.trim()) errors.push(`${prefix}: ${label} is required`);
    }

    for (const field of ['quantityPurchased', 'freeQuantity', 'purchaseRate', 'mrp', 'discountPercent', 'specialDiscountPercent', 'schemeAmount', 'cgstPercent', 'sgstPercent', 'igstPercent'] as const) {
      if (line[field].trim() && !Number.isFinite(Number(line[field]))) errors.push(`${prefix}: ${field} must be a finite number`);
    }
    if (Number(line.igstPercent) > 0 && (Number(line.cgstPercent) > 0 || Number(line.sgstPercent) > 0)) errors.push(`${prefix}: use either IGST or CGST and SGST, not both`);
    const purchased = numeric(line.quantityPurchased);
    const free = numeric(line.freeQuantity);
    if (!Number.isInteger(purchased) || !Number.isInteger(free)) {
      errors.push(
        `${prefix}: purchase and free quantities must be whole numbers`,
      );
    }
    if (purchased < 0 || free < 0)
      errors.push(`${prefix}: quantities cannot be negative`);
    if (purchased + free <= 0) {
      errors.push(
        `${prefix}: purchased plus free quantity must be greater than zero`,
      );
    }
    if (numeric(line.purchaseRate) < 0 || numeric(line.mrp) < 0) {
      errors.push(`${prefix}: purchase rate and MRP cannot be negative`);
    }
    if (purchaseExpiryInvalid(line.expiryMonth, line.expiryYear)) {
      errors.push(`${prefix}: expiry month/year is invalid`);
    }
    if (numeric(line.schemeAmount) < 0 || calculateLine(line).taxable < 0)
      errors.push(
        `${prefix}: scheme amount must be nonnegative and cannot exceed discounted line value`,
      );
    const discount = numeric(line.discountPercent);
    const specialDiscount = numeric(line.specialDiscountPercent);
    if (
      discount < 0 ||
      discount > 100 ||
      specialDiscount < 0 ||
      specialDiscount > 100
    ) {
      errors.push(`${prefix}: discount percentages must be between 0 and 100`);
    }
    if (discount + specialDiscount > 100) {
      errors.push(`${prefix}: combined discounts cannot exceed 100%`);
    }
    for (const [field, label] of [
      [line.cgstPercent, "CGST"],
      [line.sgstPercent, "SGST"],
      [line.igstPercent, "IGST"],
    ] as Array<[string, string]>) {
      const rate = numeric(field);
      if (rate < 0 || rate > 100)
        errors.push(`${prefix}: ${label} must be 0 to 100`);
    }
    if (line.ocrConfidence.trim()) {
      const confidence = numeric(line.ocrConfidence);
      if (confidence < 0 || confidence > 1) {
        errors.push(`${prefix}: OCR confidence must be between 0 and 1`);
      }
    }
  });

  return errors;
}

function draftWarnings(lines: LineForm[]) {
  return lines
    .map((line, index) =>
      isExpiredLine(line)
        ? `Line ${index + 1}: expired batches can be saved for correction but cannot be reviewed or committed`
        : undefined,
    )
    .filter(Boolean) as string[];
}

function buildDraftPayload(header: HeaderForm, lines: LineForm[]) {
  const totals = calculateTotals(header, lines);
  const payload: Record<string, unknown> = {
    distributorName: header.distributorName.trim(),
    distributorAddress: optionalString(header.distributorAddress),
    distributorGstin: header.distributorGstin.trim().toUpperCase(),
    distributorDlNo: header.distributorDlNo.trim(),
    distributorFoodLicense: optionalString(header.distributorFoodLicense),
    invoiceNumber: header.invoiceNumber.trim(),
    invoiceDate: header.invoiceDate,
    goodsReceivedDate: optionalString(header.goodsReceivedDate),
    billType: header.billType,
    dueDate:
      header.billType === "CREDIT" ? optionalString(header.dueDate) : undefined,
    eWayBillNo: optionalString(header.eWayBillNo),
    casesTransport: optionalString(header.casesTransport),
    lrNo: optionalString(header.lrNo),
    salesmanName: optionalString(header.salesmanName),
    salesmanContact: optionalString(header.salesmanContact),
    buyerCode: optionalString(header.buyerCode),
    doctorNameOrRegNo: header.doctorNameOrRegNo.trim(),
    urcCode: optionalString(header.urcCode),
    handwrittenNotes: optionalString(header.handwrittenNotes),
    source: header.source,
    grossAmount: totals.grossAmount,
    tradeDiscount: money(numeric(header.tradeDiscount)),
    specialDiscount: money(numeric(header.specialDiscount)),
    cashDiscount: money(numeric(header.cashDiscount)),
    damageAdjustment: money(numeric(header.damageAdjustment)),
    visibilityAmount: money(numeric(header.visibilityAmount)),
    creditDebitAdjustment: money(numeric(header.creditDebitAdjustment)),
    taxableAmount: totals.taxableAmount,
    totalCgst: totals.totalCgst,
    totalSgst: totals.totalSgst,
    totalIgst: totals.totalIgst,
    totalGst: totals.totalGst,
    tcsAmount: totals.tcsAmount,
    rounding: totals.rounding,
    netPayable: totals.netPayable,
    items: lines.map((line, index) => {
      const amounts = calculateLine(line);
      return {
        ocrSourceRef: line.ocrSourceRef,
        ocrLineKey: line.ocrLineKey,
        serialNumber: Number(line.serialNumber || index + 1),
        recordPackOnProduct: line.recordPackOnProduct || undefined,
        productName: line.productName.trim(),
        manufacturer: line.manufacturer.trim(),
        packSize: line.packSize.trim(),
        packUnitType: line.packUnitType.trim(),
        likelyPackUnitType: line.likelyPackUnitType || undefined,
        hsnCode: line.hsnCode.trim(),
        batchNumber: line.batchNumber.trim(),
        expiryMonth: Number(line.expiryMonth),
        expiryYear: Number(line.expiryYear),
        quantityPurchased: money(numeric(line.quantityPurchased)),
        freeQuantity: money(numeric(line.freeQuantity)),
        mrp: money(numeric(line.mrp)),
        oldMrp: line.oldMrp.trim() ? money(numeric(line.oldMrp)) : undefined,
        discountPercent: money(numeric(line.discountPercent)),
        specialDiscountPercent: money(numeric(line.specialDiscountPercent)),
        schemeAmount: money(numeric(line.schemeAmount)),
        purchaseRate: money(numeric(line.purchaseRate)),
        taxableAmount: amounts.taxable,
        cgstPercent: money(numeric(line.cgstPercent)),
        sgstPercent: money(numeric(line.sgstPercent)),
        igstPercent: money(numeric(line.igstPercent)),
        gstAmount: amounts.gst,
        lineTotal: amounts.total,
        ocrConfidence: line.ocrConfidence.trim()
          ? numeric(line.ocrConfidence)
          : undefined,
        ocrFlags: splitFlags(line.ocrFlags) || [],
      };
    }),
  };

  Object.keys(payload).forEach((key) => {
    if (payload[key] === undefined) delete payload[key];
  });

  return payload;
}

function lineFromExtracted(
  item: ExtractedPurchaseLine,
  index: number,
): LineForm {
  const base = emptyLine(index + 1);
  return {
    ...base,
    ocrSourceRef: item.ocrSourceRef,
    ocrLineKey: item.ocrLineKey,
    learnedCorrections: serializeLearnedCorrections(parseLearnedCorrections(item.learnedCorrections)),
    productKind: item.productKind,
    serialNumber: formString(item.serialNumber, String(index + 1)),
    productName: formString(item.productName),
    manufacturer: formString(item.manufacturer),
    packSize: formString(item.packSize),
    packUnitType: formString(item.packUnitType),
    likelyPackUnitType: item.likelyPackUnitType || undefined,
    hsnCode: formString(item.hsnCode),
    batchNumber: formString(item.batchNumber),
    expiryMonth: formString(item.expiryMonth),
    expiryYear: formString(item.expiryYear),
    quantityPurchased: formString(
      item.quantityPurchased,
      base.quantityPurchased,
    ),
    freeQuantity: formString(item.freeQuantity, base.freeQuantity),
    mrp: formString(item.mrp, base.mrp),
    oldMrp: formString(item.oldMrp),
    discountPercent: formString(item.discountPercent, base.discountPercent),
    schemeAmount: formString(item.schemeAmount, "0"),
    specialDiscountPercent: formString(
      item.specialDiscountPercent,
      base.specialDiscountPercent,
    ),
    purchaseRate: formString(item.purchaseRate, base.purchaseRate),
    cgstPercent: formString(item.cgstPercent, base.cgstPercent),
    sgstPercent: formString(item.sgstPercent, base.sgstPercent),
    igstPercent: formString(item.igstPercent, base.igstPercent),
    ocrConfidence: formString(item.ocrConfidence),
    ocrFlags: purchaseBlockingIssues(item.ocrFlags || []).join(", "),
  };
}

function masterActionLabel(action: MasterStatus["action"]) {
  return action === "MATCH_EXISTING" ? "Matched" : "Created";
}

function fieldValue(value: unknown) {
  if (value === null || value === undefined || value === "") return "-";
  if (typeof value === "number") return numberFormat.format(value);
  return String(value);
}

function statusVariant(
  status?: PurchaseStatus,
): "default" | "secondary" | "destructive" | "outline" {
  if (status === "STOCK_COMMITTED" || status === "REVIEWED") return "default";
  if (status === "RECONCILIATION_FAILED" || status === "OCR_REVIEW_REQUIRED") {
    return "destructive";
  }
  if (status === "CANCELLED") return "secondary";
  return "outline";
}


function manualReviewOnlyIssue(raw: string) {
  const issue = raw.replace(/^AUTO:\s*/i, "").trim();
  return (
    /^Automatic intake requires one active saved supplier with matching name and GSTIN\. Select a saved supplier or review manually\.$/.test(
      issue,
    ) ||
    /^Line \d+: OCR confidence must be at least 98% for automatic stock intake; review this line manually\.$/.test(
      issue,
    )
  );
}

function canResumeManualReview(invoice: PurchaseInvoice) {
  const issues = purchaseBlockingIssues(invoice.reconciliationIssues || []);
  return (
    ["DRAFT", "OCR_REVIEW_REQUIRED", "RECONCILIATION_FAILED"].includes(
      invoice.status,
    ) &&
    !invoice.unresolvedOcrFlags &&
    !purchaseBlockingIssues(invoice.ocrFlags || []).length &&
    !invoice.items?.some(
      (item) => purchaseBlockingIssues(item.ocrFlags || []).length,
    ) &&
    issues.length > 0 &&
    issues.every(manualReviewOnlyIssue)
  );
}

const importAttemptIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * @cc [owner:nareshshah139,label:product] purchase-recovery-entry-and-handoff
 * Missing-invoice read failures and fresh intake MUST expose a visible recovery control that opens
 * the reference form in one action. A review in progress with no known interrupted import MAY hold
 * that control under More options instead. A malformed attempt reference MUST NOT skip exact invoice
 * readback or unlock its stock outcome. Handoffs MUST
 * retain exact attempt, original-operator, invoice and original-document references when known;
 * denied access or clipboard failure MUST leave a usable, copyable recovery route.
 */
/**
 * @cc [owner:nareshshah139] receipt-correction-stock-intent
 * Editable purchases MUST allow selecting a posted receipt; removing an existing link MUST
 * explicitly confirm that posting will add stock. Locked or uncertain invoices cannot edit it.
 */
/**
 * @cc [owner:nareshshah139,label:accessibility] posting-control-accessible-state
 * The posting control MUST retain its action name while pending and expose its busy state.
 * A loading indicator MUST NOT replace the action's accessible name.
 */
export function PurchaseInvoiceWorkbench({
  invoiceId,
  recoveryAttemptId,
  recoveryActorId,
  recoverySourceIds,
  receiptId,
  intakeId,
  importedDraft,
  onImported,
  onBack,
  onInvoice,
  draftKey,
  onNew,
}: {
  invoiceId?: string;
  recoveryAttemptId?: string;
  recoveryActorId?: string;
  recoverySourceIds?: string[];
  receiptId?: string;
  intakeId?: string;
  importedDraft?: any;
  onImported?: () => void;
  onBack?: () => void;
  onInvoice?: (id: string) => void;
  draftKey?: string;
  onNew?: () => void;
} = {}) {
  const { user } = useDashboardUser();
  const recoveryKey = user
    ? `purchase-intake:${user.branchId}:${user.id}:${recoveryAttemptId || invoiceId || receiptId || intakeId || draftKey || "new"}`
    : null;
  return (
    <PurchaseInvoiceEditor
      key={recoveryKey || "anonymous"}
      recoveryKey={recoveryKey}
      invoiceId={invoiceId}
      recoveryAttemptId={recoveryAttemptId}
      recoveryActorId={recoveryActorId}
      recoverySourceIds={recoverySourceIds}
      receiptId={receiptId}
      intakeId={intakeId}
      importedDraft={importedDraft}
      onImported={onImported}
      onBack={onBack}
      onInvoice={onInvoice}
      onNew={onNew}
    />
  );
}

/**
 * @cc [owner:nareshshah139,label:product;target] purchase-entry-field-coverage
 * The purchase editor MUST retain the supplier header, batch receipt quantities and commercial
 * terms needed to reconstruct the printed bill; unsupported printed terms MUST be shown as
 * unresolved instead of discarded.
 * Acceptance: INV-14. Validation and open gaps:
 * docs/qa/inventory-workflow-contract-review.md. This is a target obligation, not a pass claim.
 */
/**
 * @cc [owner:nareshshah139,label:product;target] purchase-required-controls-visible
 * All controls required to resolve the active invoice’s blockers MUST remain discoverable and
 * keyboard reachable, with the next action and persisted stock state visible without expanding
 * unrelated sections.
 * Acceptance: INV-41. Validation and open gaps:
 * docs/qa/inventory-workflow-contract-review.md. This is a target obligation, not a pass claim.
 */
/**
 * @cc [owner:nareshshah139,label:product] purchase-match-labels-and-fallback
 * Authorized editors with catalogue support MUST see Not in inventory, Create new item and
 * manual search when no candidate exists or the response recommends CREATE_NEW; such responses
 * MUST NOT expose a suggested saved product or Confirm Match button. Suggestions MUST use plain
 * identity labels rather than numeric confidence. Editing a name or pack, or removing a line,
 * MUST discard previous suggested and confirmed mappings before they can be reused.
 */
/**
 * @cc [owner:nareshshah139,label:product] purchase-check-before-stock
 * Scanning and Save draft MUST retain unresolved checks without adding stock. The explicit final
 * action confirms valid current values and saves, reviews and posts the same invoice. Automatic
 * processing MUST stay an explicit secondary choice. Linked receipts MUST use Post bill in instructions and progress and explain
 * that posting adds no further stock. Confirmation MUST use one immutable current-value submission.
 */
/**
 * @cc [owner:nareshshah139,label:product] invoice-field-color-evidence
 * Unresolved field errors MUST override green verification. Empty OCR flags MUST NOT make fields
 * green; success requires final human confirmation or a server-reviewed/committed invoice.
 * Changed OCR checks MUST restore pending counts and field colors until corrected or confirmed,
 * including after saving or recovering a draft. Confirming final approval MUST NOT invalidate a current
 * successful catalogue check. Unknown stock outcome or a stale revision
 * MUST suppress that global success state.
 */
/**
 * @cc [owner:nareshshah139,label:product] purchase-inline-catalogue-recovery
 * Catalogue rejections MUST offer in-place name correction, catalogue creation and manual matching
 * to authorized editors. Reviewed bills MUST reopen through the revision-checked API before edits;
 * posted or unknown stock outcomes MUST stay locked. Reopening and corrections MUST clear final approval.
 */
/**
 * @cc [owner:nareshshah139,label:product] historical-stock-recovery-guidance
 * Historical-stock holds with a confirmed unposted invoice status MUST offer Stock counts
 * and a copyable invoice handoff.
 * Guidance MUST retain stock uncertainty and distinguish physical reconciliation from supplier accounting.
 */
/**
 * @cc [owner:nareshshah139,label:state] purchase-recovery-editor-identities
 * Name correction and manual matching for an invoice line MUST have distinct stable React
 * identities, so rerendering either editor cannot reuse its sibling's local state.
 */
/**
 * @cc [owner:nareshshah139,label:product] purchase-ocr-summary-current-checks
 * Scan-summary warnings MUST reflect unresolved header checks. Confirmed checks MUST disappear
 * from the summary, including after draft recovery, without erasing the original extraction flags.
 */
/**
 * @cc [owner:nareshshah139,label:product;security] purchase-conflict-visible-recovery
 * Recognized save conflicts MUST show their blocker and authorized saved invoice identity and status.
 * Opening the existing invoice MUST retain attempted edits and re-read it before offering corrections.
 */
/**
 * @cc [owner:nareshshah139,label:product] purchase-check-navigation-only
 * Previous/Next check MUST only focus current correction targets, never approve checks or write
 * invoice data. Removed checks retain surviving successors without moving focus automatically.
 * Combined row amount checks MUST focus their current row, falling back to the line list if absent.
 * Saved ordinal-only line blockers MUST NOT target reindexed rows; stale or locked drafts hide navigation.
 */
/**
 * @cc [owner:nareshshah139,label:accessibility] purchase-check-keys-never-type
 * J and K MUST reach each check through its non-editable stop, so repeating either key never types
 * into a field. Enter on a focused stop MUST put the caret in that stop's field. J and K typed in an
 * editable field, with a modifier, or while a dialog is open MUST do nothing.
 */
/**
 * @cc [owner:nareshshah139,label:state] purchase-explicit-batch-scope
 * Select all MUST snapshot current row IDs without selecting future rows. Scope changes MUST
 * discard unapplied previews while retaining applied undo and making no network writes.
 */
/**
 * @cc [owner:nareshshah139,label:product] purchase-fallback-actions-stay-reachable
 * Finish this purchase MUST render only while it has a recovery, comparison, product-mismatch,
 * unknown-stock, historical-hold, handoff-error or correction message to show. When it does not,
 * Fix products on this invoice, Copy handoff details, Reject invoice, Enter complete invoice manually
 * and Reject this upload MUST stay reachable under More options, each under its same permission and
 * state condition; Recover interrupted import MUST sit inline when an interruption is known or no
 * actions bar is shown, and under More options otherwise.
 */
function PurchaseInvoiceEditor({
  recoveryKey,
  invoiceId,
  recoveryAttemptId,
  recoveryActorId,
  recoverySourceIds,
  receiptId,
  intakeId,
  importedDraft,
  onImported,
  onBack,
  onInvoice,
  draftKey,
  onNew,
}: {
  recoveryKey: string | null;
  invoiceId?: string;
  recoveryAttemptId?: string;
  recoveryActorId?: string;
  recoverySourceIds?: string[];
  receiptId?: string;
  intakeId?: string;
  importedDraft?: any;
  onImported?: () => void;
  onBack?: () => void;
  onInvoice?: (id: string) => void;
  draftKey?: string;
  onNew?: () => void;
}) {
  const { user } = useDashboardUser();
  const [confirm, confirmDialog] = useConfirm();
  const [askReason, reasonDialog] = usePrompt();
  const {
    permissions: access,
    loading: permissionsLoading,
    error: permissionsError,
  } = usePurchasePermissions(user?.id);
  const supplierDirectory = usePurchaseSuppliers(access.create || access.read);
  const [savingSupplier, setSavingSupplier] = useState(false);
  const [reopenReason, setReopenReason] = useState("");
  const [batchOpen, setBatchOpen] = useState(false);
  const [selectedRows, setSelectedRows] = useState<string[]>([]);
  const [checkCursor, setCheckCursor] = useState<{ id: string; order: string[] } | null>(null);
  const [offered, setOffered] = useState<ReadonlySet<string>>(() => new Set());
  const [sharedTerms, setSharedTerms] = useState<SharedTerms>({ kind: 'gst', mode: 'split', rate: '' });
  const [batchState, setBatchState] = useState<{ kind: 'idle' } | { kind: 'preview' | 'applied'; proposal: SharedTermPreview; invoiceId: string | null }>({ kind: 'idle' });
  const [checkedOcr, setCheckedOcr] = useState<Record<string, PurchaseCheckedFields>>({});
  const [serverDraft, setServerDraft] = useState<any>(null);
  const [serverDrafts, setServerDrafts] = useState<any[]>([]);
  const [workflowReceiptId, setWorkflowReceiptId] = useState("");
  const [receiptOptions, setReceiptOptions] = useState<any[]>([]);
  const [receiptSearch, setReceiptSearch] = useState("");
  const draftRequestKey = useRef("");
  const [recoveryReady, setRecoveryReady] = useState(false);
  const [recoveryError, setRecoveryError] = useState<string | null>(null);
  const [draftServerRevision, setDraftServerRevision] = useState<string | null>(
    null,
  );
  const [revisionChecking, setRevisionChecking] = useState(false);
  const [revisionConflict, setRevisionConflict] = useState<string | null>(null);
  const [unknownStockInvoiceId, setUnknownStockInvoiceId] = useState<
    string | null
  >(recoveryAttemptId ? invoiceId || (importAttemptIdPattern.test(recoveryAttemptId) ? 'unconfirmed-import' : null) : null);
  const [importAttemptId, setImportAttemptId] = useState<string | null>(importAttemptIdPattern.test(recoveryAttemptId || '') ? recoveryAttemptId! : null);
  const [delegatedRecovery, setDelegatedRecovery] = useState({
    attemptId: recoveryAttemptId || '', originalActorId: recoveryActorId || '',
    invoiceId: invoiceId || '', sourceDocumentIds: recoverySourceIds || [], reason: '',
  });
  const [showDelegatedRecovery, setShowDelegatedRecovery] = useState(!!recoveryAttemptId);
  const [rejectedRecoveryReference, setRejectedRecoveryReference] = useState<string | null>(null);
  const [unlinkedRecoveryId, setUnlinkedRecoveryId] = useState<string | null>(null);
  const [rejectedImportId, setRejectedImportId] = useState<string | null>(null);
  const [resolvingImport, setResolvingImport] = useState(false);
  const unknownStockRef = useRef<string | null>(null);
  unknownStockRef.current = unknownStockInvoiceId;
  const importLock = useRef(false);
  const draftWriteBlocked = revisionChecking || !!revisionConflict || !!unknownStockInvoiceId || !!rejectedImportId;
  const recoveredRevision = useRef<string | null>(null);
  const initializedReceipt = useRef<string | null>(null);
  const recoveredIntake = useRef<string | null>(null);
  const [header, setHeader] = useState<HeaderForm>(() => defaultHeader());
  const [lines, setLines] = useState<LineForm[]>(() => [emptyLine(1)]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [originalAmounts, setOriginalAmounts] = useState<Record<
    string,
    unknown
  > | null>(null);
  const [sourceDocument, setSourceDocument] = useState<OriginalDocument | null>(
    null,
  );
  const [unlinkedUploads, setUnlinkedUploads] = useState<OriginalDocument[]>(
    [],
  );
  const [uploadListError, setUploadListError] = useState<string | null>(null);
  const saveLock = useRef(false);
  const postingLock = useRef<number | null>(null);
  const processLock = useRef(false);
  const [manualReviewCandidateId, setManualReviewCandidateId] = useState<
    string | null
  >(null);
  const [refreshingStockStatus, setRefreshingStockStatus] = useState(false);
  const actionFeedbackRef = useRef<HTMLDivElement>(null);
  /**
   * @cc [owner:nareshshah139,label:state] current-feedback-focus
   * Queued feedback focus MUST be discarded after an editor change or unmount.
   */
  const focusActionFeedback = () => {
    const generation = editorGeneration.current;
    requestAnimationFrame(() => {
      if (!mounted.current || generation !== editorGeneration.current) return;
      actionFeedbackRef.current?.focus({ preventScroll: true });
      actionFeedbackRef.current?.scrollIntoView?.({
        behavior: "smooth",
        block: "start",
      });
    });
  };
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [headerFlags, setHeaderFlags] = useState("");
  const [headerLearned, setHeaderLearned] = useState<LearnedCorrection[]>([]);
  const [ocrFiles, setOcrFiles] = useState<File[]>([]);
  const [additionalSourceIds, setAdditionalSourceIds] = useState<string[]>([]);
  const [ocrFile, setOcrFile] = useState<File | null>(null);
  const [ocrSummary, setOcrSummary] = useState<
    OcrExtractionResponse["extraction"] | null
  >(null);
  const [masterMatches, setMasterMatches] = useState<MasterMatch[]>([]);
  const [masterConfirming, setMasterConfirming] = useState<string | null>(null);
  const [fixPicks, setFixPicks] = useState<FixPicks>({});
  const [masterRefreshing, setMasterRefreshing] = useState(false);
  const [reopeningReview, setReopeningReview] = useState(false);
  const [catalogueIssue, setCatalogueIssue] = useState(false);
  const [catalogue, setCatalogue] = useState<CatalogueAssessment>({ state: 'unchecked' });
  const [productFocus, setProductFocus] = useState<{ request: CatalogueRequest; lineIndex: number; productId: string; field: string; focus: typeof focusPurchaseField } | null>(null);
  const catalogueSequence = useRef(0);
  const catalogueTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const catalogueRequested = useRef<CatalogueRequest | null>(null);
  const savedCatalogueProduct = useRef<CatalogueRequest | null>(null);
  /**
   * @cc [owner:nareshshah139,label:state] current-review-catalogue-recovery
   * An obsolete review or commit failure MUST NOT invalidate approval, start a catalogue check,
   * or publish recovery in the current editor.
   */
  const captureCatalogueFailure = (err: unknown, attempt: PurchaseAttempt) => {
    if (!attemptCurrent(attempt)) return;
    if ((err as { body?: { code?: string } })?.body?.code === "PURCHASE_CATALOG_REVIEW_REQUIRED") {
      setCatalogueIssue(true);

      void refreshMasterMatches();
    }
  };
  const focusProductMatching = () => requestAnimationFrame(() => {
    const section = document.getElementById("purchase-master-matching");
    section?.focus({ preventScroll: true });
    section?.scrollIntoView?.({ behavior: "smooth", block: "start" });
  });

  const [masterStatuses, setMasterStatuses] = useState<
    Record<number, MasterStatus>
  >({});
  const [recent, setRecent] = useState<PurchaseInvoice[]>([]);
  const [activeInvoice, setActiveInvoice] = useState<PurchaseInvoice | null>(
    null,
  );
  const [recovery, setRecovery] = useState<PurchaseRecovery | null>(null);
  const [comparison, setComparison] = useState<{
    attempt: PurchaseAttempt;
    mode: 'duplicate' | 'stale';
    local: { header: HeaderForm; lines: LineForm[]; amounts: Record<string, unknown> | null; flags: string };
    saved: PurchaseInvoice;
  } | null>(null);
  const [pendingMismatch, setPendingMismatch] = useState<{
    attempt: PurchaseAttempt; match: MasterMatch; candidate: MasterCandidate; line: LineForm; mismatches: string[]; reference?: string;
  } | null>(null);
  const editorGeneration = useRef(0);
  const catalogueIdentity = { generation: editorGeneration.current, scope: recoveryKey || 'purchase', invoiceId: editingId || activeInvoice?.id, fingerprint: catalogueFingerprint(lines), sequence: catalogueSequence.current };
  const catalogueIdentityRef = useRef(catalogueIdentity);
  catalogueIdentityRef.current = catalogueIdentity;
  const catalogueCurrent = useCallback((request: CatalogueRequest) => mounted.current && sameCatalogueRequest(request, { ...catalogueIdentityRef.current, generation: editorGeneration.current, sequence: catalogueSequence.current }), []);
  const comparisonRequest = useRef(0);
  const matchRequest = useRef(0);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const captureAttempt = (): PurchaseAttempt => Object.freeze({ generation: editorGeneration.current, scope: recoveryKey || 'purchase', invoiceId: editingId || activeInvoice?.id, revision: draftServerRevision || undefined, lineKeys: Object.freeze(lines.map(line => line.localId)) });
  const attemptCurrent = (attempt: PurchaseAttempt) => mounted.current && attempt.generation === editorGeneration.current;
  const invalidatePending = () => {
    editorGeneration.current += 1;
    comparisonRequest.current += 1;
    matchRequest.current += 1;
    catalogueSequence.current += 1;
    setCatalogue({ state: 'unchecked' });
    setMasterRefreshing(false);
    setMasterConfirming(null);
    setReviewing(false);
    setCommitting(false);
    setProductFocus(null);
    setPendingMismatch(null);
    setComparison(null);
    setRecovery(null);

  };
  const captureRecovery = (err: unknown, attempt: PurchaseAttempt) => {
    if (!attemptCurrent(attempt)) return;
    setRecovery(purchaseRecovery(err, attempt));
    setError(getErrorMessage(err));
  };
  const [selectedSourceId, setSelectedSourceId] = useState("invoice-number");
  const [showIntakeHome, setShowIntakeHome] = useState(false);
  const [manualEntry, setManualEntry] = useState(false);
  const [rowOpen, setRowOpen] = useState<Record<string, boolean>>({});
  const [lineView, setLineView] = usePurchaseLineView();
  const [detailsOpen, setDetailsOpen] = useState<Record<string, boolean>>({});
  const workbenchRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [reviewDate, setReviewDate] = useState(todayInput());
  const [loadingList, setLoadingList] = useState(false);
  const [extracting, setExtracting] = useState(false);
  const [scanId, setScanId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [processing, setProcessing] = useState(false);
  const [importReceivedDate, setImportReceivedDate] = useState(todayInput());
  const [validationErrors, setValidationErrors] = useState<string[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [csvRowNotes, setCsvRowNotes] = useState<{ sourceId: string | null; notes: string[] }>({ sourceId: null, notes: [] });
  const [error, setError] = useState<string | null>(null);
  const reviewHeader = useMemo(() => headerReviewValues(header, originalAmounts), [header, originalAmounts]);
  const currentHeaderFlags = useMemo(() => pendingPurchaseOcrFlags(splitFlags(headerFlags) || [], reviewHeader, checkedOcr.header), [headerFlags, reviewHeader, checkedOcr]);
  const currentLineFlags = useMemo(() => lines.map((line, index) => pendingPurchaseOcrFlags(splitFlags(line.ocrFlags) || [], line, checkedOcr[line.localId], index)), [lines, checkedOcr]);
  const pendingHeaderFlags = currentHeaderFlags.join(", ");
  const linesWithPendingChecks = useMemo(() => lines.map((line, index) => ({ ...line, ocrFlags: currentLineFlags[index].join(", ") })), [lines, currentLineFlags]);

  const recoveredInvoiceId = useRef<string | null>(null);
  const draftSelection = useRef({ editingId, hasContent: false });
  draftSelection.current = {
    editingId,
    hasContent:
      !!sourceDocument ||
      !!header.distributorName ||
      !!header.invoiceNumber ||
      lines.some((line) => !!line.productName),
  };

  useEffect(() => {
    if (!recoveryKey) {
      setRecoveryReady(true);
      return;
    }
    try {
      const raw = sessionStorage.getItem(recoveryKey);
      const saved = raw ? JSON.parse(raw) : null;
      if (saved?.version === 1 && saved.header && Array.isArray(saved.lines)) {
        setHeader(saved.header);
        setLines(
          saved.lines.map((line: LineForm) => ({
            ...line,
            ocrFlags: (splitFlags(line.ocrFlags || "") || []).join(", "),
          })),
        );
        setEditingId(saved.editingId || null);
        setUnknownStockInvoiceId(saved.unknownStockInvoiceId || null);
        setImportAttemptId(saved.importAttemptId || null);
        if (saved.delegatedRecovery) setDelegatedRecovery(saved.delegatedRecovery);
        else if (saved.importAttemptId) setDelegatedRecovery({ attemptId: saved.importAttemptId,
          originalActorId: user?.id || '', invoiceId: saved.unknownStockInvoiceId === 'unconfirmed-import' ? '' : saved.unknownStockInvoiceId || '',
          sourceDocumentIds: saved.additionalSourceIds || [], reason: '' });
        setUnlinkedRecoveryId(saved.unlinkedRecoveryId || null);
        setRejectedImportId(saved.rejectedImportId || null);
        recoveredInvoiceId.current = saved.editingId || null;
        const revision =
          saved.draftServerRevision || saved.originalAmounts?.updatedAt || null;
        setDraftServerRevision(revision);
        recoveredRevision.current = revision;
        setRevisionChecking(!!saved.editingId);
        initializedReceipt.current = saved.workflowReceiptId || null;
        recoveredIntake.current = saved.serverDraft?.id || null;
        setAdditionalSourceIds(saved.additionalSourceIds || []);
        setWorkflowReceiptId(saved.workflowReceiptId || "");
        setServerDraft(saved.serverDraft || null);
        draftRequestKey.current = saved.draftRequestKey || "";
        setOriginalAmounts(amountsAsRead(saved.originalAmounts || null));
        setSourceDocument(saved.sourceDocument || null);
        setHeaderFlags((splitFlags(saved.headerFlags || "") || []).join(", "));
        setOcrSummary(saved.ocrSummary || null);
        if (saved.editingId || saved.sourceDocument || saved.header.invoiceNumber || saved.header.distributorName || saved.lines.some((line: LineForm) => !!line.productName)) {
          setNotice("Restored your unfinished purchase draft from this tab. Save draft stores it on the server.");
        }
      }
    } catch {
      setRecoveryError(
        "Draft recovery is unavailable in this browser. Keep this tab open until Save draft succeeds.",
      );
    }
    setRecoveryReady(true);
  }, [recoveryKey]);

  useEffect(() => {
    if (!recoveryKey || !recoveryReady) return;
    try {
      sessionStorage.setItem(
        recoveryKey,
        JSON.stringify({
          version: 1,
          unknownStockInvoiceId,
          importAttemptId,
          delegatedRecovery,
          unlinkedRecoveryId,
          rejectedImportId,
          header,
          lines: linesWithPendingChecks,
          editingId,
          draftServerRevision,
          headerFlags: pendingHeaderFlags,
          ocrSummary,
          originalAmounts,
          sourceDocument,
          additionalSourceIds,
          workflowReceiptId,
          serverDraft,
          draftRequestKey: draftRequestKey.current,
        }),
      );
    } catch {
      setRecoveryError(
        "Draft recovery is unavailable in this browser. Keep this tab open until Save draft succeeds.",
      );
    }
  }, [
    recoveryKey,
    recoveryReady,
    unknownStockInvoiceId,
    importAttemptId,
    delegatedRecovery,
    unlinkedRecoveryId,
    rejectedImportId,
    header,
    linesWithPendingChecks,
    editingId,
    pendingHeaderFlags,
    ocrSummary,
    originalAmounts,
    sourceDocument,
    additionalSourceIds,
    workflowReceiptId,
    serverDraft,
    draftServerRevision,
  ]);

  const totals = useMemo(() => calculateTotals(header, lines), [header, lines]);
  const receiptSummary = useMemo(() => calculateReceiptSummary(lines), [lines]);
  const warnings = useMemo(() => draftWarnings(lines), [lines]);
  const loadUnlinkedUploads = useCallback(async () => {
    if (!access.read) return;
    try {
      const documents =
        await apiClient.getUnlinkedPurchaseDocuments<OriginalDocument[]>();
      setUnlinkedUploads(Array.isArray(documents) ? documents : []);
      setUploadListError(null);
    } catch (err) {
      setUploadListError(getErrorMessage(err));
    }
  }, [access.read]);

  useEffect(() => {
    void loadUnlinkedUploads();
  }, [loadUnlinkedUploads]);

  const loadRecent = useCallback(async () => {
    if (!access.read) return;
    setLoadingList(true);
    setError(null);
    try {
      const response =
        await apiClient.getPharmacyPurchaseInvoices<PurchaseListResponse>({
          limit: 8,
          sortBy: "updatedAt",
          sortOrder: "desc",
        });
      const rows = Array.isArray(response?.data) ? response.data : [];
      setRecent(rows);
      setActiveInvoice((current) => {
        if (!current) {
          const draft = draftSelection.current;
          if (draft.editingId)
            return (
              rows.find((invoice) => invoice.id === draft.editingId) ?? null
            );
          return null;
        }
        return rows.find((invoice) => invoice.id === current.id) ?? current;
      });
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setLoadingList(false);
    }
  }, [access.read]);

  useEffect(() => {
    void loadRecent();
  }, [loadRecent]);

  useEffect(() => {
    setReviewDate(
      dateInputFromIso(activeInvoice?.goodsReceivedDate) || todayInput(),
    );
  }, [activeInvoice?.goodsReceivedDate, activeInvoice?.id]);

  useEffect(() => {
    // Restore the manual path from known saved automatic-only exceptions. A
    // review still saves the current values and the backend revalidates them.
    setManualReviewCandidateId(
      activeInvoice &&
        editingId === activeInvoice.id &&
        canResumeManualReview(activeInvoice)
        ? activeInvoice.id
        : null,
    );
  }, [activeInvoice?.id, editingId]);

  const updateHeaderFields = (changes: Partial<HeaderForm>) => {
    invalidatePending();
    setManualReviewCandidateId(null);

    if (changes.goodsReceivedDate !== undefined) setReviewDate(changes.goodsReceivedDate);
    const next = { ...header, ...changes };
    if (changes.billType === 'CASH') next.dueDate = '';
    const nextValues = headerReviewValues(next, originalAmounts);
    let review = { flags: pendingPurchaseOcrFlags(currentHeaderFlags, nextValues, checkedOcr.header), checked: checkedOcr.header ?? {} };
    for (const key of Object.keys(changes) as (keyof HeaderForm)[]) {
      if (changes[key] !== header[key]) review = confirmPurchaseChecks(review.flags, nextValues, review.checked, undefined, key);
    }
    setCheckedOcr(current => ({ ...current, header: review.checked }));
    setHeaderFlags(review.flags.join(', '));
    setHeader(next);
  };
  const updateHeader = (key: keyof HeaderForm, value: string) => updateHeaderFields({ [key]: value });

  const updateLine = (localId: string, key: keyof LineForm, value: string) => {
    invalidatePending();
    setManualReviewCandidateId(null);

    if (["productName", "packSize", "packUnitType"].includes(key)) {
      setMasterMatches([]);
      setMasterStatuses({});
    }
    const index = lines.findIndex(line => line.localId === localId);
    const line = lines[index];
    if (!line) return;
    const next = withoutStaleScanUnit(line, { ...line, [key]: value,
      ...(["productName", "manufacturer", "packSize", "packUnitType"].includes(key) ? { recordPackOnProduct: undefined } : {}),
      // A 0% confirmation is for the rates it was given with; a rate edit needs a fresh one.
      ...(["cgstPercent", "sgstPercent", "igstPercent"].includes(key) ? { gstZeroConfirmed: "" } : {}) });
    const review = confirmPurchaseChecks(pendingPurchaseOcrFlags(currentLineFlags[index], next, checkedOcr[localId], index), next, checkedOcr[localId], index, key);
    setCheckedOcr(current => ({ ...current, [localId]: review.checked }));
    setLines(current => current.map(row => row.localId === localId ? { ...next, ocrFlags: review.flags.join(', ') } : row));
  };

  const dropLearnedCheck = (scope: string, field: LearnedCorrection["field"]) => {
    setCheckedOcr((current) => withoutLearnedCheck(current, scope, field));
  };

  const confirmUndoOverEdits = (values: Record<string, unknown>, correction: LearnedCorrection) => {
    const conflicts = undoConflicts(values, correction);
    if (!conflicts.length) return true;
    return confirm({
      title: "Replace your edits?",
      description: conflicts.map(({ field, label, current, restored }) => (
        <span key={field} className="block">{label}: “{current}” → “{restored || "(blank)"}”</span>
      )),
      confirmLabel: "Undo and replace",
    });
  };

  const undoLineLearning = async (localId: string, correction: LearnedCorrection) => {
    const line = lines.find((row) => row.localId === localId);
    if (!line || !(await confirmUndoOverEdits(line, correction))) return;
    invalidatePending();
    setManualReviewCandidateId(null);
    setMasterMatches([]);
    setMasterStatuses({});
    dropLearnedCheck(localId, correction.field);
    setLines((current) => current.map((row) => row.localId === localId ? undoLearnedCorrection(row, correction, "ocrFlags") : row));
  };

  const undoHeaderLearning = async (correction: LearnedCorrection) => {
    if (!(await confirmUndoOverEdits(header, correction))) return;
    invalidatePending();
    setManualReviewCandidateId(null);
    dropLearnedCheck("header", correction.field);
    setHeader((current) => ({ ...current, ...correction.restore }));
    setHeaderFlags((current) => flagsAfterUndo(current, correction));
    setHeaderLearned((current) => current.filter((entry) => entry.field !== correction.field));
  };

  const addLine = () => {
    invalidatePending();
    setManualReviewCandidateId(null);

    setLines((current) => [...current, emptyLine(current.length + 1)]);
  };

  const removeLine = (localId: string) => {
    invalidatePending();
    setManualReviewCandidateId(null);
    if (lines.length <= 1) return;

    const removedIndex = lines.findIndex((line) => line.localId === localId);
    setMasterMatches([]);
    setMasterStatuses({});
    setOriginalAmounts((current) =>
      current && Array.isArray(current.items)
        ? {
            ...current,
            itemsChanged: true,
            items: current.items.filter((_, index) => index !== removedIndex),
          }
        : current,
    );
    setLines((current) => {
      if (current.length <= 1) return current;
      return current
        .filter((line) => line.localId !== localId)
        .map((line, index) => ({ ...line, serialNumber: String(index + 1) }));
    });
  };

  const updateReportedAmount = (
    key: string,
    value: string,
    lineIndex?: number,
  ) => {
    setManualReviewCandidateId(null);

    setOriginalAmounts((current) => {
      if (!current) return current;
      if (lineIndex === undefined) return { ...current, [key]: value };
      if (!Array.isArray(current.items)) return current;
      return {
        ...current,
        items: current.items.map((item, index) =>
          index === lineIndex ? { ...item, [key]: value } : item,
        ),
      };
    });
  };

  /**
   * @cc [owner:nareshshah139,label:product] purchase-next-step-walk-restarts
   * Replacing the bill's reading (a rescan, opening another draft or saved bill, restoring a saved
   * intake, or a new invoice) MUST start the next-step walk over. A fix or check offered for the
   * earlier reading MUST be offered again, even when it names the same field.
   */
  const restartWalkthrough = () => { setCheckCursor(null); setOffered(new Set()); };

  const resetDraft = () => {
    setCsvRowNotes({ sourceId: null, notes: [] });
    setBatchState({ kind: 'idle' }); setSelectedRows([]); setBatchOpen(false); restartWalkthrough();
    invalidatePending();
    setCheckedOcr({});
    setShowIntakeHome(false);
    setManualEntry(false);
    setManualReviewCandidateId(null);
    setActiveInvoice(null);
    setEditingId(null);
    setDraftServerRevision(null);
    recoveredRevision.current = null;
    recoveredInvoiceId.current = null;
    setRevisionConflict(null);
    setRevisionChecking(false);
    initializedReceipt.current = null;
    recoveredIntake.current = null;
    setServerDraft(null);
    draftRequestKey.current = "";
    setWorkflowReceiptId("");

    setOriginalAmounts(null);
    setSourceDocument(null);
    setHeaderFlags("");
    setHeaderLearned([]);
    setHeader(defaultHeader());
    setLines([emptyLine(1)]);
    setOcrFile(null);
    setOcrFiles([]);
    setAdditionalSourceIds([]);
    if (fileInputRef.current) fileInputRef.current.value = "";
    setOcrSummary(null);
    setMasterMatches([]);
    setMasterConfirming(null);
    setMasterRefreshing(false);
    setMasterStatuses({});
    setValidationErrors([]);
    setNotice(null);
    setError(null);
  };

  const applyExtractedDraft = (
    draft: ExtractedPurchaseDraft,
    extraction?: OcrExtractionResponse["extraction"],
    matches?: MasterMatchResponse,
  ) => {
    invalidatePending();
    setCheckedOcr({});
    restartWalkthrough();

    const defaults = defaultHeader();
    setShowIntakeHome(false);
    setManualReviewCandidateId(null);
    setActiveInvoice(null);
    setOriginalAmounts(amountsAsRead(draft as Record<string, unknown>));
    setEditingId(null);
    setDraftServerRevision(null);
    setRevisionConflict(null);
    setRevisionChecking(false);
    recoveredInvoiceId.current = null;
    recoveredRevision.current = null;
    setHeaderLearned(parseLearnedCorrections(draft.learnedCorrections));
    setHeaderFlags(
      purchaseBlockingIssues(draft.ocrFlags || extraction?.flags || []).join(
        ", ",
      ),
    );
    setHeader({
      ...defaults,
      distributorName: formString(draft.distributorName),
      distributorAddress: formString(draft.distributorAddress),
      distributorGstin: formString(draft.distributorGstin).toUpperCase(),
      distributorDlNo: formString(draft.distributorDlNo),
      distributorFoodLicense: formString(draft.distributorFoodLicense),
      invoiceNumber: formString(draft.invoiceNumber),
      invoiceDate: formString(draft.invoiceDate, defaults.invoiceDate),
      goodsReceivedDate: formString(
        draft.goodsReceivedDate,
        defaults.goodsReceivedDate,
      ),
      billType: (draft.ocrFlags || []).some((f) =>
        /uncertain.*bill.?type/i.test(f),
      )
        ? ""
        : draft.billType === "CREDIT"
          ? "CREDIT"
          : draft.billType === "CASH"
            ? "CASH"
            : "",
      dueDate: formString(draft.dueDate),
      eWayBillNo: formString(draft.eWayBillNo),
      casesTransport: formString(draft.casesTransport),
      lrNo: formString(draft.lrNo),
      salesmanName: formString(draft.salesmanName),
      salesmanContact: formString(draft.salesmanContact),
      buyerCode: formString(draft.buyerCode),
      doctorNameOrRegNo: formString(draft.doctorNameOrRegNo),
      urcCode: formString(draft.urcCode),
      handwrittenNotes: formString(draft.handwrittenNotes),
      source: (["MANUAL", "OCR", "CSV", "GMAIL"].includes(String(draft.source))
        ? draft.source
        : "OCR") as SourceType,
      tradeDiscount: formString(draft.tradeDiscount, defaults.tradeDiscount),
      specialDiscount: formString(
        draft.specialDiscount,
        defaults.specialDiscount,
      ),
      cashDiscount: formString(draft.cashDiscount, defaults.cashDiscount),
      damageAdjustment: formString(
        draft.damageAdjustment,
        defaults.damageAdjustment,
      ),
      visibilityAmount: formString(
        draft.visibilityAmount,
        defaults.visibilityAmount,
      ),
      creditDebitAdjustment: formString(
        draft.creditDebitAdjustment,
        defaults.creditDebitAdjustment,
      ),
      tcsAmount: formString(draft.tcsAmount, defaults.tcsAmount),
      rounding: formString(draft.rounding, defaults.rounding),
    });

    const extractedLines = Array.isArray(draft.items) ? draft.items : [];
    setLines(
      extractedLines.length
        ? extractedLines.map(lineFromExtracted)
        : [emptyLine(1)],
    );
    setOcrSummary(extraction || null);
    setMasterMatches(matches?.matches || []);
    setMasterStatuses({});
    setValidationErrors([]);
  };

  const linePayload = (line: LineForm) => {
    const payload = buildDraftPayload(header, [line]);
    const item = Array.isArray(payload.items) ? payload.items[0] : undefined;
    return { ...item as Record<string, unknown>, productKind: line.productKind || undefined };
  };

  const applyLinePatch = (
    lineIndex: number,
    patch?: MasterConfirmationResponse["linePatch"],
  ) => {
    if (!patch) return;
    invalidatePending();
    setManualReviewCandidateId(null);
    setLines((current) => current.map((line, index) => index === lineIndex ? patchedLine(line, patch) : line));
  };

  /**
   * @cc [owner:nareshshah139,label:state;product] current-invoice-catalogue-check
   * Only the current generation, invoice, line identities and request sequence MAY publish checks,
   * errors or busy cleanup. Failed or absent metadata MUST block final review. Checking MUST NOT save,
   * review or commit an invoice.
   */
  const refreshMasterMatches = async (sourceLines: LineForm[] = lines, productSaved = false, existingRequest?: CatalogueRequest) => {
    if (!access.create && !access.review) return false;
    if (catalogueTimer.current) clearTimeout(catalogueTimer.current);
    const request = existingRequest || { ...catalogueIdentityRef.current, generation: editorGeneration.current, fingerprint: catalogueFingerprint(sourceLines), sequence: ++catalogueSequence.current };
    catalogueRequested.current = request;
    productSaved = productSaved || !!savedCatalogueProduct.current && sameCatalogueRequest({ ...savedCatalogueProduct.current, sequence: request.sequence }, request);
    setCatalogue({ state: 'pending', request });
    setPendingMismatch(null);
    matchRequest.current += 1;

    setMasterRefreshing(true);
    try {
      const response = await apiClient.suggestPharmacyPurchaseMasterMatches<MasterMatchResponse>({
        items: sourceLines.map(linePayload),
        ...(header.distributorGstin.trim() && { supplierGstin: header.distributorGstin.trim().toUpperCase() }),
      });
      if (!catalogueCurrent(request)) return false;
      const rows = assessCatalogue(sourceLines, response);
      const matches = Array.isArray(response?.matches) ? response.matches : [];
      setMasterMatches(matches.filter(match => match && Number.isInteger(match.lineIndex) && sourceLines[match.lineIndex] && Array.isArray(match.candidates) && matches.filter(other => other?.lineIndex === match.lineIndex).length === 1).map(match => ({
        ...match,
        candidates: match.candidates.filter(candidate => candidate?.drug && typeof candidate.drug.id === 'string' && typeof candidate.drug.name === 'string'),
        catalogueResolution: rows[match.lineIndex].resolution,
      })));

      setCatalogue({ state: 'assessed', request, rows });
      setCatalogueIssue(rows.some(row => row.resolution.state !== 'ready'));
      if (productSaved) setNotice('Product details saved. Invoice products checked again. Complete the final review before adding stock.');
      return rows.every(row => row.resolution.state === 'ready');
    } catch {
      if (!catalogueCurrent(request)) return false;
      setCatalogue({ state: 'failed', request, productSaved });
      if (productSaved) setNotice('Product details saved. Invoice check could not finish. Retry the product check.');
      return false;
    } finally {
      if (catalogueCurrent(request)) setMasterRefreshing(false);
    }
  };
  const catalogueKey = JSON.stringify([catalogueIdentity.generation, catalogueIdentity.scope, catalogueIdentity.invoiceId, catalogueIdentity.fingerprint]);
  /**
   * @cc [owner:nareshshah139,label:state] editable-auto-catalogue-check
   * Automatic checks MUST wait while the draft is locked or reviewed; a confirmed reopen MAY resume them.
   */
  const canCheckCatalogue = recoveryReady && !draftWriteBlocked && (access.create || access.review) && lines.some(line => line.productName.trim()) && !activeInvoice?.stockCommittedAt && !['REVIEWED', 'STOCK_COMMITTED', 'CANCELLED'].includes(activeInvoice?.status || '');
  const refreshCatalogueRef = useRef(refreshMasterMatches);
  refreshCatalogueRef.current = refreshMasterMatches;
  useEffect(() => {
    if (!canCheckCatalogue || catalogueRequested.current && sameCatalogueRequest(catalogueRequested.current, { ...catalogueIdentityRef.current, generation: editorGeneration.current, sequence: catalogueSequence.current })) return;
    const sequence = catalogueSequence.current;
    catalogueTimer.current = setTimeout(() => {
      if (sequence === catalogueSequence.current) void refreshCatalogueRef.current();
    }, 150);
    return () => { if (catalogueTimer.current) clearTimeout(catalogueTimer.current); };
  }, [catalogueKey, canCheckCatalogue]);
  useEffect(() => {
    if (!productFocus || !catalogueCurrent(productFocus.request)) return;
    const frame = requestAnimationFrame(() => {
      if (catalogueCurrent(productFocus.request)) productFocus.focus(`product-${productFocus.lineIndex}-edit-${productFocus.field}`);
    });
    return () => cancelAnimationFrame(frame);
  }, [productFocus, catalogueCurrent]);

  const openCatalogueDetails = (row: CatalogueRow, focus = focusPurchaseField) => {
    if (catalogue.state !== 'assessed' || !catalogueCurrent(catalogue.request) || row.resolution.state !== 'incomplete') return;
    setShowIntakeHome(false);
    setProductFocus({ request: catalogue.request, lineIndex: row.lineIndex, productId: row.resolution.product.id, field: access.editProduct ? row.resolution.missingFields[0] : 'kind', focus });
  };

  /**
   * @cc [owner:nareshshah139,label:product] purchase-mismatch-warning-before-retry
   * A server-reported product mismatch MUST display the different-products warning and both
   * identities before retrying with acknowledgement. Cancelling MUST leave the line unchanged.
   */
  const confirmMasterLine = async (
    match: MasterMatch,
    action: "MATCH_EXISTING" | "CREATE_NEW",
    candidate?: MasterCandidate,
    catalog?: PurchaseProductCatalog,
    acknowledgement?: PurchaseAttempt,
  ): Promise<string | null | undefined> => {
    if (!access.create || (acknowledgement && !attemptCurrent(acknowledgement))) return;
    const attempt = acknowledgement || captureAttempt();
    const request = ++matchRequest.current;
    const line = lines[match.lineIndex];
    if (!line) {
      setError(
        "The purchase line was removed. Refresh drug master suggestions.",
      );
      return;
    }

    if (action === "CREATE_NEW" && !access.catalogDetails)
      return "Product details are not available yet. Reload after the update completes.";
    const key = `${match.lineIndex}:${action}`;
    setMasterConfirming(key);
    setNotice(null);
    setError(null);
    try {
      const payload = {
            action,
            drugId: candidate?.drug.id,
            catalog,
            item: linePayload(line),
            ...(acknowledgement ? { mismatchAcknowledged: true } : {}),
          };
      let response: MasterConfirmationResponse;
      try {
        response = await apiClient.confirmPharmacyPurchaseMaster<MasterConfirmationResponse>(payload);
      } catch (err) {
        const conflict = err as { status?: number; body?: { code?: string; mismatches?: string[] } };
        if (action !== "MATCH_EXISTING" || conflict.status !== 409 || conflict.body?.code !== "PURCHASE_PRODUCT_MISMATCH") throw err;
        if (!attemptCurrent(attempt) || request !== matchRequest.current || !candidate) return;
        setPendingMismatch({ attempt, reference: purchaseRecovery(err, attempt).reference, match: structuredClone(match), candidate: structuredClone(candidate), line: { ...line }, mismatches: Array.isArray(conflict.body.mismatches) ? conflict.body.mismatches.filter(value => typeof value === 'string') : [] });
        return;

      }
      if (!attemptCurrent(attempt) || request !== matchRequest.current) return null;
      setPendingMismatch(null);
      applyLinePatch(match.lineIndex, response.linePatch);
      setMasterStatuses((current) => ({
        ...current,
        [match.lineIndex]: {
          action: response.action,
          drug: response.drug,
          message: response.message,
        },
      }));
      setNotice(
        response.message ||
          `${masterActionLabel(response.action)} ${response.drug.name} in the drug master.`,
      );
    } catch (err) {
      if (!attemptCurrent(attempt) || request !== matchRequest.current) return null;
      const message = getErrorMessage(err);
      captureRecovery(err, attempt);
      return message;
    } finally {
      if (attemptCurrent(attempt)) setMasterConfirming(null);
    }
  };

  // One step for every picked fix: the reviewer has already seen each bill value beside its suggestion.
  const applySuggestedFixes = async (fixes: readonly SuggestedFix[]) => {
    if (!access.create) return;
    const plan = planFixes(appliedFixes(fixes, fixPicks));
    if (!plan.count) return;
    const undos: typeof plan.undos = [];
    for (const undo of plan.undos) {
      const values = undo.scope === "header" ? header : lines.find(line => line.localId === undo.scope);
      if (values && await confirmUndoOverEdits(values, undo.correction)) undos.push(undo);
    }
    const attempt = captureAttempt();
    const request = ++matchRequest.current;
    setMasterConfirming("suggested");
    setNotice(null);
    setError(null);
    const failures: string[] = [];
    const confirmed = new Map<number, MasterConfirmationResponse>();
    try {
      // Edits stay locked while these run. Patches apply together afterwards, because each patch starts a new editor generation.
      for (const { lineIndex, candidate } of plan.products) {
        if (!lines[lineIndex]) continue;
        try {
          confirmed.set(lineIndex, await apiClient.confirmPharmacyPurchaseMaster<MasterConfirmationResponse>({
            action: "MATCH_EXISTING", drugId: candidate.drug.id, item: linePayload(lines[lineIndex]), mismatchAcknowledged: true,
          }));
        } catch (err) {
          failures.push(`Line ${lineIndex + 1}: ${getErrorMessage(err)}`);
        }
        if (!attemptCurrent(attempt) || request !== matchRequest.current) return;
      }
      if (plan.newSupplier) {
        try {
          await supplierDirectory.create(plan.newSupplier.name, plan.newSupplier.gstNumber);
          plan.header.distributorGstin = plan.newSupplier.gstNumber;
        } catch (err) {
          failures.push(`Supplier: ${getErrorMessage(err)}`);
        }
        if (!attemptCurrent(attempt) || request !== matchRequest.current) return;
      }
      if (confirmed.size || undos.length || plan.confirms.length || [plan.header, plan.lines, plan.amounts].some(values => Object.keys(values).length)) {
        const fixed = applyFixPlan(
          { header, headerFlags, headerLearned, lines, amounts: originalAmounts, checked: checkedOcr }, plan, undos,
          (line, index) => { const patch = confirmed.get(index)?.linePatch; return patch ? patchedLine(line, patch) : line; });
        invalidatePending();
        setManualReviewCandidateId(null);
        setHeader(fixed.header);
        setHeaderFlags(fixed.headerFlags);
        setHeaderLearned(fixed.headerLearned);
        setLines(fixed.lines);
        setOriginalAmounts(fixed.amounts);
        setCheckedOcr(fixed.checked);
        if (plan.header.goodsReceivedDate) setReviewDate(plan.header.goodsReceivedDate);
        setMasterMatches(current => fixed.clearMatches ? [] : current);
        setMasterStatuses(current => fixed.clearMatches ? {} : { ...current, ...Object.fromEntries([...confirmed].map(([lineIndex, response]) =>
          [lineIndex, { action: response.action, drug: response.drug, message: response.message }])) });
      }
      const done = plan.count - failures.length;
      if (done > 0) setNotice(`${done} ${done === 1 ? "fix" : "fixes"} applied. Stock has not changed.`);
      if (failures.length) setError(failures.join(" "));
    } finally {
      if (attemptCurrent(attempt)) setMasterConfirming(null);
    }
  };

  /**
   * @cc [owner:nareshshah139,label:product;state] catalogue-save-and-recheck
   * Saving details MUST invalidate approval before PATCH, refresh every occurrence of the saved
   * product and recheck current lines without invoice or stock writes. Stale completions MUST NOT
   * alter another editor. Failed saves MUST retain form entries; failed checks MUST offer check-only retry.
   */
  const saveProduct = async (drug: MasterDrug, patch: () => Promise<MasterDrug>): Promise<string | null | undefined> => {
    if (catalogueTimer.current) clearTimeout(catalogueTimer.current);
    const request = { ...catalogueIdentityRef.current, generation: editorGeneration.current, sequence: ++catalogueSequence.current };
    const sourceLines = lines;
    setCatalogue({ state: 'pending', request });

    setMasterConfirming(`edit:${drug.id}`);
    setProductFocus(null);
    setError(null);
    let updated: MasterDrug;
    try {
      updated = await patch();
      if (!catalogueCurrent(request)) return null;
      savedCatalogueProduct.current = request;
      setMasterMatches(current => current.map(match => ({ ...match,
        candidates: match.candidates.map(candidate => candidate.drug.id === drug.id ? { ...candidate, drug: updated } : candidate),
        catalogueResolution: match.catalogueResolution && 'product' in match.catalogueResolution && match.catalogueResolution.product.id === drug.id
          ? { ...match.catalogueResolution, product: updated } : match.catalogueResolution,
      })));
      setMasterStatuses(current => Object.fromEntries(Object.entries(current).map(([key, status]) => [key, status.drug.id === drug.id ? { ...status, drug: updated } : status])));
      setNotice('Product details saved. Checking invoice products…');
    } catch (err) {
      if (!catalogueCurrent(request)) return null;
      setCatalogue({ state: 'unchecked' });
      return `Product details could not be saved. Your entries are still here. ${getErrorMessage(err)}`;
    } finally {
      if (catalogueCurrent(request)) setMasterConfirming(null);
    }
    await refreshMasterMatches(sourceLines, true, request);
    if (!catalogueCurrent(request)) return null;
  };
  const saveProductDetails = async (drug: MasterDrug, catalog: PurchaseProductCatalog) => access.editProduct
    ? saveProduct(drug, () => apiClient.patch<MasterDrug>(`/pharmacy/purchase-invoices/master-records/${drug.id}`, catalog))
    : 'Product-edit permission is required to correct this saved product.';
  const saveProductKind = (drug: MasterDrug, productKind: string) =>
    saveProduct(drug, () => apiClient.patch<MasterDrug>(`/pharmacy/purchase-invoices/master-records/${drug.id}/kind`, { productKind }));
  const choosesKindOnly = (product: MasterDrug) => !access.editProduct && access.create && !!product.canSetKind;

  const applyAutomationResult = (
    data: Pick<OcrExtractionResponse, "invoice" | "automation">,
  ) => {
    const invoice =
      data.invoice && data.automation?.status === "SAVED_FOR_REVIEW"
        ? {
            ...data.invoice,
            reconciliationIssues: [
              ...(data.invoice.reconciliationIssues || []),
              ...data.automation.issues,
            ],
          }
        : data.invoice;
    if (invoice) {
      editSavedDraft(invoice);
      setUnlinkedUploads((current) =>
        current.filter(
          (document) =>
            !invoice.documents?.some((linked) => linked.id === document.id),
        ),
      );
      setRecent((current) =>
        [invoice, ...current.filter((row) => row.id !== invoice.id)].slice(
          0,
          8,
        ),
      );
    } else {
      setActiveInvoice(null);
    }
    const outcome = data.automation;
    if (invoice?.status === "STOCK_COMMITTED" && invoice.stockCommittedAt) {
      setNotice(
        invoice?.workflowReceiptId
          ? `Invoice ${invoice.invoiceNumber} posted against its inward receipt. Stock was already received and has not been added again.`
          : `Invoice ${invoice?.invoiceNumber} saved and stock added automatically.`,
      );
      window.dispatchEvent(new CustomEvent("pharmacy-dashboard-refresh"));
    } else if (outcome?.status === "DUPLICATE") {
      setNotice(
        `Invoice ${invoice?.invoiceNumber} is already saved. Opened the existing invoice; its values and stock were not changed.`,
      );
    } else if (invoice && (outcome?.status === "SAVED_FOR_REVIEW" || outcome?.status === "STOCK_COMMITTED")) {
      setNotice(
        `Invoice ${invoice?.invoiceNumber} saved for correction. Stock has not been added.`,
      );
      setError(null);
    } else {
      setNotice(null);
      setError(
        `Invoice was not saved. ${outcome?.issues.map(purchaseIssueText).join(" ") || "Save the extracted draft after checking the required fields."}`,
      );
    }
  };

  /**
   * @cc [owner:nareshshah139,label:product;target] purchase-process-visible-outcome
   * Save & Process MUST save the current corrections and then show the server-confirmed outcome for
   * that invoice: stock added, saved with actionable blockers, or status could not be confirmed.
   * Acceptance: INV-16. Validation and open gaps:
   * docs/qa/inventory-workflow-contract-review.md. This is a target obligation, not a pass claim.
   */
  const processSavedInvoice = async () => {
    if (!access.automate || processLock.current || postingLock.current === editorGeneration.current || draftWriteBlocked) return;
    processLock.current = true;
    const attempt = captureAttempt();
    setProcessing(true);
    let targetInvoiceId = activeInvoice?.id;
    setManualReviewCandidateId(null);
    setError(null);
    setNotice(null);
    try {
      const productsReady = catalogueReady || await refreshMasterMatches();
      if (!attemptCurrent(attempt)) return;
      let savedForReview: PurchaseInvoice | undefined;
      if (
        !activeInvoice ||
        (editingId === activeInvoice.id &&
          !["REVIEWED", "STOCK_COMMITTED", "CANCELLED"].includes(
            activeInvoice.status,
          ))
      ) {
        const saved = await saveDraft();
        if (!saved || !attemptCurrent(attempt)) return;
        targetInvoiceId = saved.id;
        savedForReview = saved;
      }
      if (!targetInvoiceId) return;
      if (!productsReady) {
        setNotice('Invoice saved. Finish the product checks before processing or final review.');
        return;
      }
      setUnknownStockInvoiceId(targetInvoiceId);
      const result =
        await apiClient.processPharmacyPurchaseInvoice<OcrExtractionResponse>(
          targetInvoiceId,
        );
      if (!attemptCurrent(attempt)) return;
      if (
        result.invoice?.id !== targetInvoiceId ||
        !result.automation?.status
      ) {
        throw new Error(
          "Processing did not return a confirmed invoice status. Checking the saved record.",
        );
      }
      const confirmed = await refreshStockStatus(targetInvoiceId);
      if (!confirmed) return;
      applyAutomationResult({ ...result, invoice: confirmed });
      // A clean human-corrected draft may fail stricter automatic checks (such
      // as 98% OCR confidence). Keep manual review reachable after that result.
      // reviewInvoice saves again and the backend revalidates before reviewing.
      if (
        result.automation?.status === "SAVED_FOR_REVIEW" &&
        result.invoice?.id === savedForReview?.id &&
        purchaseBlockingIssues(result.automation.issues || []).every(
          manualReviewOnlyIssue,
        ) &&
        savedForReview?.status === "DRAFT" &&
        !savedForReview.unresolvedOcrFlags &&
        !savedForReview.reconciliationIssues?.length
      ) {
        setManualReviewCandidateId(savedForReview.id);
        setNotice(
          `Invoice ${savedForReview.invoiceNumber} saved. Automatic intake needs a human review; check the original, confirm the review below, then choose ${savedForReview.workflowReceiptId ? "Confirm & post bill" : "Confirm reviewed values & add stock"}.`,
        );
      }
    } catch (err) {
      if (!attemptCurrent(attempt)) return;
      setError(getErrorMessage(err));
      if (targetInvoiceId) await refreshStockStatus(targetInvoiceId);
    } finally {
      processLock.current = false;
      setProcessing(false);
      if (attemptCurrent(attempt)) focusActionFeedback();
    }
  };

  /**
   * @cc [owner:nareshshah139,label:state] import-outcome-authoritative-recovery
   * An unknown import MUST stay locked until its matching durable attempt is fenced with no
   * stock, or its exact saved invoice is read back. Failed or mismatched resolution MUST not unlock.
   * A fenced no-stock result MUST explain that no invoice or stock was created and name available
   * recovery controls even when the server supplies only a diagnostic message.
   */
  const acceptImportOutcome = async (result: any, expectedId: string) => {
    if (result?.attemptId !== expectedId) throw new Error('Import recovery returned a different attempt. Keep this purchase locked.');
    if (result.outcome === 'RETRY_REJECTED' && result.stockOutcome === 'UNVERIFIED') {
      setRejectedImportId(expectedId);
      setUnknownStockInvoiceId(result.invoiceId || 'unconfirmed-import');
      setError(null);
      setNotice('Further intake rejected. Historical stock remains unverified. Use Stock counts to reconcile physical inventory.');
      return true;
    }
    if (result.outcome === 'NO_STOCK_WRITTEN' && result.invoiceId === null) {
      const retained = result.retained;
      if (retained?.sourceDocument || retained?.sourceDocuments?.[0]) setSourceDocument(retained.sourceDocument || retained.sourceDocuments[0]);
      if (Array.isArray(retained?.sourceDocuments)) setAdditionalSourceIds(retained.sourceDocuments.map((document: OriginalDocument) => document.id));
      if (retained?.draft && !editingId) applyExtractedDraft(retained.draft, retained.extraction, retained.masterMatches);
      setUnknownStockInvoiceId(null);
      setImportAttemptId(null);
      setRevisionConflict(null);
      setShowIntakeHome(false);
      setManualEntry(true);
      setError(null);
      const retainedOriginal = retained?.sourceDocument || retained?.sourceDocuments?.[0] || sourceDocument;
      setNotice('This import is stopped. It created no invoice or stock. ' + (retainedOriginal
        ? 'Choose Enter complete invoice manually to type and verify the original, or Reject this upload to keep it out of intake. To scan again, select the complete invoice file and choose Scan bill.'
        : 'Type the complete invoice below and review it, or select the complete invoice file and choose Scan bill.'));
      return true;
    }
    if (['DRAFT_SAVED', 'STOCK_COMMITTED'].includes(result.outcome) && typeof result.invoiceId === 'string' && result.invoiceId) {
      const invoice = await refreshStockStatus(result.invoiceId);
      if (!invoice) return false;
      setImportAttemptId(null);
      if (!invoice.stockCommittedAt && invoice.status !== 'STOCK_COMMITTED') editSavedDraft(invoice);
      return true;
    }
    throw new Error('This import outcome is still unverified. Resolve it again before another stock operation.');
  };

  /**
   * @cc [owner:nareshshah139,label:state] delegated-recovery-durable-reference
   * Delegated recovery MUST persist the attempt and original reference before dispatch and keep
   * intake locked on failure or mismatched response. It MUST require read/create/review access;
   * a matching terminal outcome or exact saved invoice readback alone MAY unlock intake.
   */
  const recoverDelegatedImport = async () => {
    if (resolvingImport || !access.read || !access.create || !access.review) return;
    const id = delegatedRecovery.attemptId.trim();
    const reason = delegatedRecovery.reason.trim();
    if (!importAttemptIdPattern.test(id)) { setError('Enter a valid import attempt ID from the handoff.'); return; }
    if (!reason) { setError('Enter a recovery reason.'); return; }
    if (unknownStockInvoiceId && importAttemptId !== id) {
      setError('Recover the current unknown purchase before opening a different import attempt.'); return;
    }
    let attempt = captureAttempt();
    const reference = { ...delegatedRecovery, attemptId: id, reason,
      originalActorId: delegatedRecovery.originalActorId.trim(),
      invoiceId: delegatedRecovery.invoiceId.trim(),
      sourceDocumentIds: [...new Set([...delegatedRecovery.sourceDocumentIds, sourceDocument?.id, ...additionalSourceIds].filter((value): value is string => !!value))],
    };
    setResolvingImport(true);
    try {
      if (!recoveryKey) throw new Error('Sign in before recovering this import.');
      const unknownInvoice = reference.invoiceId || 'unconfirmed-import';
      const stored = JSON.parse(sessionStorage.getItem(recoveryKey) || '{}');
      sessionStorage.setItem(recoveryKey, JSON.stringify({ ...stored, version: 1, header, lines,
        unknownStockInvoiceId: unknownInvoice, importAttemptId: id, delegatedRecovery: reference }));
      invalidatePending();
      attempt = captureAttempt();
      setDelegatedRecovery(reference);
      setRejectedRecoveryReference(null);
      setImportAttemptId(id);
      setUnknownStockInvoiceId(unknownInvoice);
      setShowIntakeHome(false);
      const result = await apiClient.post('/pharmacy/purchase-invoices/ocr/recover-delegated', {
        attemptId: id, reason, ...(reference.originalActorId ? { originalActorId: reference.originalActorId } : {}),
        ...(reference.invoiceId ? { invoiceId: reference.invoiceId } : {}), sourceDocumentIds: reference.sourceDocumentIds,
      });
      if (attemptCurrent(attempt) && await acceptImportOutcome(result, id)) setShowDelegatedRecovery(false);
    } catch (err) {
      if (attemptCurrent(attempt)) {
        setError(getErrorMessage(err));
        if ([400, 404, 409].includes((err as { status?: number })?.status || 0)) setRejectedRecoveryReference(id);
      }
    }
    finally { setResolvingImport(false); }
  };

  const resolveInterruptedImport = async () => {
    if (!importAttemptId || resolvingImport || !access.create) return;
    const attempt = captureAttempt();
    const id = importAttemptId;
    setResolvingImport(true);
    try {
      const result = await apiClient.post(`/pharmacy/purchase-invoices/ocr/import-attempts/${encodeURIComponent(id)}/resolve`, {});
      if (attemptCurrent(attempt)) await acceptImportOutcome(result, id);
    } catch (err) { if (attemptCurrent(attempt)) setError(getErrorMessage(err)); }
    finally { setResolvingImport(false); }
  };

  /**
   * @cc [owner:nareshshah139,label:state] unlinked-recovery-keeps-stock-unknown
   * Legacy/missing-link recovery MUST persist its identity before dispatch. RETRY_REJECTED
   * MUST keep intake locked, retain the draft, and offer physical reconciliation without claiming no stock.
   */
  const recoverUnlinkedImport = async () => {
    if (!unknownStockInvoiceId || resolvingImport || !access.create || !access.read || !access.review) return;
    const reason = await askReason({
      title: 'Recover the interrupted import?',
      description: 'If no exact saved invoice can be recovered, further intake will be rejected and physical stock must be reconciled.',
      inputLabel: 'What interrupted the import?',
      confirmLabel: 'Recover import',
    });
    if (!reason) return;
    const attempt = captureAttempt();
    setResolvingImport(true);
    try {
      const bytes = crypto.getRandomValues(new Uint8Array(16));
      bytes[6] = (bytes[6] & 15) | 64; bytes[8] = (bytes[8] & 63) | 128;
      const hex = Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('');
      const id = importAttemptId || unlinkedRecoveryId || `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
      if (!recoveryKey) throw new Error('Sign in before recovering this import.');
      const stored = JSON.parse(sessionStorage.getItem(recoveryKey) || '{}');
      sessionStorage.setItem(recoveryKey, JSON.stringify({ ...stored, version: 1, header, lines,
        unknownStockInvoiceId, unlinkedRecoveryId: id }));
      setUnlinkedRecoveryId(id);
      const result = await apiClient.post('/pharmacy/purchase-invoices/ocr/recover-unlinked', {
        recoveryId: id, legacy: !importAttemptId, reason: reason.trim(),
        ...(unknownStockInvoiceId !== 'unconfirmed-import' ? { invoiceId: unknownStockInvoiceId } : {}),
        sourceDocumentIds: [...new Set([sourceDocument?.id, ...additionalSourceIds].filter(Boolean))],
      });
      if (attemptCurrent(attempt)) await acceptImportOutcome(result, id);
    } catch (err) { if (attemptCurrent(attempt)) setError(getErrorMessage(err)); }
    finally { setResolvingImport(false); }
  };

  /**
   * @cc [owner:nareshshah139,label:state;product] purchase-import-outcome-unknown
   * Automatic import MUST persist its new attempt and current actor/source reference together
   * and lock further writes before dispatch. A lost or malformed response MUST
   * retain that lock and offer attempt resolution; only a matching fenced no-stock outcome, an
   * explicit no-stock response, or a verified saved invoice MAY clear it.
   */
  const extractFromInvoiceFile = async (automate = false) => {
    if (!access.create || importLock.current || unknownStockRef.current || (automate && !access.automate)) return;
    if (!ocrFile) {
      setError("Choose an invoice PDF or image first");
      return;
    }

    importLock.current = true;
    let attempt = captureAttempt();
    let dispatchedAttemptId: string | null = null;
    let automaticDispatched = false;
    setExtracting(true);
    setNotice(null);
    setError(null);
    try {
      const form = new FormData();
      if (ocrFiles.length > 1)
        ocrFiles.forEach((file) => form.append("files", file));
      else form.append("file", ocrFile);
      if (automate && importReceivedDate)
        form.append("goodsReceivedDate", importReceivedDate);
      if (automate) {
        dispatchedAttemptId = randomUuid();
        // Persist before dispatch, so reload and a lost response keep the same recovery identity.
        if (!recoveryKey) throw new Error('Sign in before importing stock.');
        const stored = JSON.parse(sessionStorage.getItem(recoveryKey) || '{}');
        const nextRecovery = { attemptId: dispatchedAttemptId, originalActorId: user?.id || '', invoiceId: '', sourceDocumentIds: [], reason: '' };
        sessionStorage.setItem(recoveryKey, JSON.stringify({ ...stored, version: 1, header, lines,
          importAttemptId: dispatchedAttemptId, delegatedRecovery: nextRecovery, unknownStockInvoiceId: 'unconfirmed-import' }));
        form.append('attemptId', dispatchedAttemptId);
        setImportAttemptId(dispatchedAttemptId);
        setDelegatedRecovery(nextRecovery);
        setUnknownStockInvoiceId('unconfirmed-import'); setShowIntakeHome(false);
      }
      automaticDispatched = automate;
      const scan = randomUuid();
      setScanId(scan);
      const response = await fetch(
        `/api/pharmacy/purchase-invoices/ocr/${ocrFiles.length > 1 ? "pages/" : ""}${automate ? "import" : "extract"}`,
        {
          method: "POST",
          body: form,
          credentials: "include",
          headers: { "X-Scan-Id": scan },
        },
      );

      if (!attemptCurrent(attempt)) return;
      if (response.status === 401) {
        handleUnauthorizedRedirect(response);
        setError("Your session expired. Sign in again, then retry the upload.");
        return;
      }

      if (!response.ok) {
        let message = `Invoice OCR failed (${response.status})`;
        try {
          const body = await response.json();
          if (!attemptCurrent(attempt)) return;
          if (body?.sourceDocument) {
            if (!automate) { resetDraft(); attempt = captureAttempt(); }
            setSourceDocument(body.sourceDocument);
            if (!automate) setNotice(
              "Original file saved. Enter the invoice details manually or retry the upload.",
            );
          }
          message = body?.message || message;
        } catch {
          try {
            const text = await response.text();
            if (text) message = text;
          } catch {}
        }
        throw new Error(message);
      }

      const data = (await response.json()) as OcrExtractionResponse;
      if (!attemptCurrent(attempt)) return;
      const importOutcome = (data as any)?.importAttempt;
      if (automate && importOutcome && dispatchedAttemptId) {
        if ((data as any).sourceDocument) setSourceDocument((data as any).sourceDocument);
        if (!liveImportAgreesWithAttempt(data, importOutcome, dispatchedAttemptId)) {
          await acceptImportOutcome(importOutcome, dispatchedAttemptId);
          return;
        }
        setImportAttemptId(null);
      }
      const draft = data?.draft;
      if (!draft) {
        throw new Error("No purchase invoice draft was extracted");
      }

      applyExtractedDraft(draft, data.extraction, data.masterMatches);
      attempt = captureAttempt();
      if (!automate) {
        setHeader(current => ({ ...current, goodsReceivedDate: importReceivedDate }));
        setReviewDate(importReceivedDate);
        setShowIntakeHome(false);
      }
      setSourceDocument(data.sourceDocument || null);
      setAdditionalSourceIds(
        (data as any).sourceDocuments?.map((d: any) => d.id) || [],
      );
      if (automate) {
        if (data.automation?.status === "DUPLICATE" && data.invoice?.id) {
          setUnknownStockInvoiceId(null);
          setRecovery(purchaseRecovery({ body: { code: 'PURCHASE_DUPLICATE_INVOICE', existingInvoiceId: data.invoice.id, existingInvoice: data.invoice, message: 'This invoice is already saved. Compare it before applying corrections. Your extracted entry and original are kept here.' } }, captureAttempt()));
          setNotice(null);
          return;
        }
        if (data.automation?.status === "NOT_SAVED") { setUnknownStockInvoiceId(null); applyAutomationResult(data); return; }
        if (!data.invoice?.id) {
          setUnknownStockInvoiceId("unconfirmed-import");
          setError("The saved invoice identity could not be confirmed. Check the invoice register before another import.");
          return;
        }
        const confirmed = await refreshStockStatus(data.invoice.id);
        if (!confirmed) return;
        applyAutomationResult({ ...data, invoice: confirmed });
        setOcrSummary(data.extraction || null);
        return;
      }
      const flagCount =
        (draft.ocrFlags?.length || 0) +
        (draft.items || []).reduce(
          (sum, item) => sum + (item.ocrFlags?.length || 0),
          0,
        );
      setNotice(
        `Extracted ${draft.items?.length || 0} line item${
          draft.items?.length === 1 ? "" : "s"
        } from ${ocrFile.name}. Review the draft before saving${
          flagCount
            ? `; ${flagCount} OCR flag${flagCount === 1 ? "" : "s"} need attention`
            : ""
        }.`,
      );
    } catch (err) {
      if (!attemptCurrent(attempt)) return;
      if (automaticDispatched && dispatchedAttemptId) {
        setUnknownStockInvoiceId("unconfirmed-import");
        setShowIntakeHome(false);
        setNotice(null);
        setError(`The automatic import outcome could not be confirmed. ${getErrorMessage(err)} Check the saved purchase with an authorized colleague before another import.`);
      } else setError(getErrorMessage(err) || "Invoice OCR failed. Try another file or enter manually.");
    } finally {
      importLock.current = false;
      setExtracting(false);
      setScanId(null);
      void loadUnlinkedUploads();
    }
  };

  type ReviewedDraft = { header: HeaderForm; lines: LineForm[]; headerFlags: string[]; amounts: Record<string, unknown> | null; checks: Record<string, PurchaseCheckedFields>; reviewDate: string };
  /**
   * @cc [owner:nareshshah139,label:state] current-reviewed-submission
   * Final confirmation MUST capture current values and their review evidence together, preserving
   * printed amounts. Invalid values, unknown checks and unreconciled amounts MUST yield no submission.
   */
  const prepareReviewedDraft = (): ReviewedDraft | null => {
    const headerReview = confirmPurchaseChecks(currentHeaderFlags, reviewHeader, checkedOcr.header);
    const checks: Record<string, PurchaseCheckedFields> = { ...checkedOcr, header: headerReview.checked };
    const reviewedLines = lines.map((line, index) => {
      const review = confirmPurchaseChecks(currentLineFlags[index], line, checkedOcr[line.localId], index);
      checks[line.localId] = review.checked;
      return { ...line, ocrFlags: review.flags.join(', ') };
    });
    const errors = [...validateDraft(header, lines), ...reportedAmountErrors(originalAmounts), ...draftWarnings(lines), ...missingStockFields];
    const calculated = buildDraftPayload(header, lines) as Record<string, any>;
    const compare = (printed: Record<string, unknown> | null, values: Record<string, any>, fields: Record<string, string>, prefix: string) => {
      for (const [key, label] of Object.entries(fields)) {
        if (printed?.[key] != null && printed[key] !== '' && Math.abs(Math.round(Number(printed[key]) * 100) - Math.round(Number(values[key]) * 100)) > 100) errors.push(`${prefix}${label} differs from the calculated amount. Correct the printed value or line entries against the original.`);
      }
    };
    compare(originalAmounts, calculated, printedHeaderAmounts(originalAmounts), 'Printed ');
    if (Array.isArray(originalAmounts?.items)) originalAmounts.items.forEach((item, index) => { if (calculated.items[index]) compare(item, calculated.items[index], reportedLineAmounts, `Line ${index + 1} printed `); });
    if (!errors.length) {
      const confirmTotals = (flags: string[], values: Record<string, string>, scope: string, index?: number) => flags.filter(flag => {
        const issue = purchaseReviewIssue(flag, index);
        if (issue.category !== 'totals' || !/^(?:(?:AUTO|OCR):\s*)*(?:uncertain|independent_read_disagrees)[_-]/i.test(flag)) return true;
        checks[scope] = { ...checks[scope], [issue.key]: { flags: [flag], snapshot: purchaseCheckSnapshot(issue, values) } };
        return false;
      });
      headerReview.flags = confirmTotals(headerReview.flags, reviewHeader, 'header');
      reviewedLines.forEach((line, index) => { line.ocrFlags = confirmTotals(splitFlags(line.ocrFlags) || [], line, line.localId, index).join(', '); });
    }
    if (headerReview.flags.length || reviewedLines.some(line => splitFlags(line.ocrFlags)?.length)) errors.push('Resolve the remaining upload or invoice checks before confirming. Unknown checks require correction and another scan, or complete manual entry from the original.');
    setValidationErrors(errors);
    if (errors.length) { focusActionFeedback(); return null; }
    return { header: { ...header }, lines: reviewedLines, headerFlags: headerReview.flags, amounts: originalAmounts ? structuredClone(originalAmounts) : null, checks, reviewDate };
  };

  /**
   * @cc [owner:nareshshah139,label:product] draft-review-intent
   * Ordinary draft saves MUST preserve pending checks and stay stock neutral. A confirmed submission
   * MUST supply both its values and checks to the same revision-checked save without reading newer state.
   */
  const saveDraft = async (confirmed?: ReviewedDraft) => {
    if (!access.create || saveLock.current || extracting || draftWriteBlocked)
      return;
    setNotice(null);
    setError(null);
    const errors = [
      ...validateDraft(confirmed?.header || header, confirmed?.lines || lines),
      ...reportedAmountErrors(confirmed ? confirmed.amounts : originalAmounts),
    ];
    setValidationErrors(errors);
    if (errors.length > 0) {
      focusActionFeedback();
      return;
    }

    const attempt = captureAttempt();
    saveLock.current = true;
    setSaving(true);
    try {
      const payload = {
        ...preserveInvoiceTotals(
          buildDraftPayload(confirmed?.header || header, confirmed?.lines || linesWithPendingChecks),
          confirmed ? confirmed.amounts : originalAmounts,
        ),
        expectedUpdatedAt: editingId
          ? draftServerRevision || undefined
          : undefined,
        ocrFlags: confirmed?.headerFlags || currentHeaderFlags,
        sourceDocumentId: sourceDocument?.id,
        sourceDocumentIds: additionalSourceIds,
        workflowReceiptId: workflowReceiptId || undefined,
      };
      const created = editingId
        ? await apiClient.updatePharmacyPurchaseInvoiceDraft<PurchaseInvoice>(
            editingId,
            payload,
          )
        : await apiClient.createPharmacyPurchaseInvoiceDraft<PurchaseInvoice>(
            payload,
          );
      if (!attemptCurrent(attempt)) return;
      setRecovery(null);
      if (serverDraft) {
        try {
          await apiClient.post("/inventory/workspace/intake", {
            ...serverDraft,
            invoiceId: created.id,
          });
          setServerDraft(null);
        } catch {}
      }
      if (!attemptCurrent(attempt)) return;
      setEditingId(created.id);
      setDraftServerRevision(created.updatedAt || null);
      setRecent((current) =>
        [created, ...current.filter((row) => row.id !== created.id)].slice(
          0,
          8,
        ),
      );
      setActiveInvoice(created);
      if (confirmed) {
        setHeaderFlags(confirmed.headerFlags.join(', '));
        setLines(confirmed.lines);
        setCheckedOcr(confirmed.checks);
      }
      setOriginalAmounts(amountsAsRead(created as unknown as Record<string, unknown>));
      setSourceDocument(created.documents?.[0] || sourceDocument);
      void loadUnlinkedUploads();
      setNotice(
        created.status === "STOCK_COMMITTED" || created.stockCommittedAt
          ? `Invoice ${created.invoiceNumber}: ${purchaseInvoiceStatusLabel(created)}.`
          : `Invoice ${created.invoiceNumber} saved. Stock not added. Check the bill before adding stock.`,
      );
      return created;
    } catch (err) {
      if (!attemptCurrent(attempt)) return;
      const message = getErrorMessage(err);
      captureRecovery(err, attempt);
      if (
        editingId &&
        /changed|stale|no longer an editable draft/i.test(message)
      ) {
        setRevisionConflict(
          "The saved invoice changed while you were editing. Your corrections are retained. Compare with the saved version before saving or adding stock.",
        );
      }
    } finally {
      saveLock.current = false;
      setSaving(false);
      if (attemptCurrent(attempt)) focusActionFeedback();
    }
  };

  const reviewInvoice = async () => {
    if (!access.review || !activeInvoice || reviewing || draftWriteBlocked || !catalogueReady)
      return;
    setNotice(null);
    setError(null);
    const attempt = captureAttempt();
    setReviewing(true);
    try {
      let invoiceToReview = activeInvoice;
      if (
        access.create &&
        editingId === activeInvoice.id &&
        !["REVIEWED", "STOCK_COMMITTED", "CANCELLED"].includes(
          activeInvoice.status,
        )
      ) {
        const saved = await saveDraft();
        if (!saved || !attemptCurrent(attempt)) return;
        invoiceToReview = saved;
      }
      const reviewed =
        await apiClient.reviewPharmacyPurchaseInvoice<PurchaseInvoice>(
          invoiceToReview.id,
          {
            expectedUpdatedAt: invoiceToReview.updatedAt,
            goodsReceivedDate: reviewDate,
            handwrittenNotes: invoiceToReview.handwrittenNotes || undefined,
          },
        );
      if (!attemptCurrent(attempt)) return;
      setRecovery(null);
      setActiveInvoice(reviewed);
      setNotice(`Purchase invoice ${reviewed.invoiceNumber} marked reviewed.`);
      await loadRecent();
    } catch (err) {
      captureRecovery(err, attempt);
      captureCatalogueFailure(err, attempt);
    } finally {
      if (attemptCurrent(attempt)) {
        setReviewing(false);
        focusActionFeedback();
      }
    }
  };

  const refreshStockStatus = async (invoiceId: string) => {
    const attempt = captureAttempt();
    setRefreshingStockStatus(true);
    setUnknownStockInvoiceId(invoiceId);
    try {
      if (!access.read) throw new Error("Invoice read permission is required");
      const invoice =
        await apiClient.getPharmacyPurchaseInvoiceById<PurchaseInvoice>(
          invoiceId,
        );
      if (!attemptCurrent(attempt)) return;
      if (!isPurchaseReadback(invoice, invoiceId))
        throw new Error("The saved invoice status could not be verified");
      setActiveInvoice(invoice);
      setManualReviewCandidateId(
        editingId === invoice.id && canResumeManualReview(invoice)
          ? invoice.id
          : null,
      );
      setRecent((current) =>
        [invoice, ...current.filter((row) => row.id !== invoice.id)].slice(
          0,
          8,
        ),
      );
      setUnknownStockInvoiceId(null);
      if (invoice.status === "STOCK_COMMITTED") {
        setRecovery(null);
        setError(null);
        setNotice(
          invoice.workflowReceiptId
            ? `Bill ${invoice.invoiceNumber} posted. Stock received earlier · 0 added again.`
            : `Stock added for ${invoice.invoiceNumber}. The saved record confirms the operation completed.`,
        );
        window.dispatchEvent(new CustomEvent("pharmacy-dashboard-refresh"));
      }
      return invoice;
    } catch {
      setNotice(null);
      // A lost response can hide a successful stock commit. Keep the outcome
      // unknown until a read succeeds; never infer it from stale editor state.
    } finally {
      setRefreshingStockStatus(false);
    }
  };

  const editSavedDraft = (invoice: PurchaseInvoice) => {
    setBatchState({ kind: 'idle' }); setSelectedRows([]);
    invalidatePending();
    setCatalogueIssue(false);
    applyExtractedDraft({
      ...invoice,
      invoiceDate: dateInputFromIso(invoice.invoiceDate),
      goodsReceivedDate: dateInputFromIso(invoice.goodsReceivedDate),
      dueDate: dateInputFromIso(invoice.dueDate),
      ocrFlags: invoice.ocrFlags || [],
    } as ExtractedPurchaseDraft);
    setEditingId(invoice.id);
    setDraftServerRevision(invoice.updatedAt || null);
    setRevisionConflict(null);
    setRevisionChecking(false);
    setWorkflowReceiptId((invoice as any).workflowReceiptId || "");

    setSourceDocument(invoice.documents?.[0] || null);
    setAdditionalSourceIds(invoice.documents?.map((d) => d.id) || []);
    setActiveInvoice(invoice);
    setManualReviewCandidateId(
      canResumeManualReview(invoice) ? invoice.id : null,
    );
    setNotice(null);
  };

  const openProductRecovery = async () => {
    if (!access.create || busy || savedFormLocked || draftWriteBlocked) return;
    setShowIntakeHome(false);
    setManualEntry(true);
    await refreshMasterMatches();
    focusProductMatching();
  };

  /**
   * @cc [owner:nareshshah139] reviewed-bill-recovery-ui
   * Reopening MUST submit the saved revision and operator reason; an uncertain response MUST
   * refresh server status before permitting further edits or stock commit.
   */
  const reopenReviewedInvoice = async () => {
    if (!canReopenReview || !activeInvoice?.updatedAt || busy || !reopenReason.trim()) return;
    setReopeningReview(true);
    setError(null);
    setNotice(null);
    try {
      const reopened = await apiClient.reopenPharmacyPurchaseInvoiceReview<PurchaseInvoice>(activeInvoice.id, activeInvoice.updatedAt, reopenReason.trim());
      if (reopened?.id !== activeInvoice.id || reopened.status !== "DRAFT" || reopened.stockCommittedAt || !reopened.updatedAt || !Array.isArray(reopened.items)) {
        throw new Error("The reopened invoice could not be confirmed. Reload the saved invoice.");
      }
      editSavedDraft(reopened);
      setShowIntakeHome(false);
      setManualEntry(true);
      setCatalogueIssue(false);
      await refreshMasterMatches(reopened.items.map((item, index) => lineFromExtracted(item as unknown as ExtractedPurchaseLine, index)));
      setNotice("Review reopened. Correct the products here, save your corrections, then review again before adding stock.");
      focusProductMatching();
    } catch (err) {
      setError(getErrorMessage(err));
      setRevisionConflict("Reopening was not confirmed. Reload the saved invoice before editing or adding stock.");
      focusActionFeedback();
    } finally {
      setReopeningReview(false);
    }
  };

  const saveIncompleteDraft = async () => {
    if (postingLock.current === editorGeneration.current) return;
    if (!access.create || saving || draftWriteBlocked) return;
    setSaving(true);
    setError(null);
    try {
      if (!draftRequestKey.current)
        draftRequestKey.current = Array.from(
          crypto.getRandomValues(new Uint8Array(16)),
          (v) => v.toString(16).padStart(2, "0"),
        ).join("");
      const saved = await apiClient.post<any>("/inventory/workspace/intake", {
        requestKey: serverDraft?.requestKey || draftRequestKey.current,
        version: serverDraft?.version,
        documentIds: [
          ...new Set([
            ...(sourceDocument ? [sourceDocument.id] : []),
            ...additionalSourceIds,
          ]),
        ],
        channel: header.source,
        payload: {
          header,
          lines: linesWithPendingChecks,
          editingId,
          draftServerRevision,
          headerFlags: pendingHeaderFlags,
          ocrSummary,
          originalAmounts,
          sourceDocument,
          additionalSourceIds,
          workflowReceiptId,
        },
      });
      setServerDraft(saved);
      setNotice(
        "Unfinished invoice saved to the server. Missing fields are allowed; stock has not changed.",
      );
      setServerDrafts(
        await apiClient.get<any[]>("/inventory/workspace/intake"),
      );
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setSaving(false);
      focusActionFeedback();
    }
  };
  const restoreServerDraft = (saved: any) => {
    if (importLock.current || processLock.current || unknownStockRef.current) return;
    invalidatePending();
    setCheckedOcr({});
    restartWalkthrough();

    const p = saved.payload;
    const revision =
      p.draftServerRevision || p.originalAmounts?.updatedAt || null;
    setDraftServerRevision(revision);
    setRevisionConflict(null);
    if (p.editingId) {
      setRevisionChecking(true);
      apiClient
        .getPharmacyPurchaseInvoiceById<PurchaseInvoice>(p.editingId)
        .then((invoice) => acceptRecoveredInvoice(invoice, revision))
        .catch(() =>
          setRevisionConflict(
            "The saved invoice version could not be checked. Your local fields are retained; reload the saved invoice before saving or adding stock.",
          ),
        )
        .finally(() => setRevisionChecking(false));
    }
    setHeader(p.header);
    setLines(p.lines);
    setEditingId(p.editingId || null);
    setHeaderFlags(p.headerFlags || "");
    setOcrSummary(p.ocrSummary || null);
    setOriginalAmounts(amountsAsRead(p.originalAmounts || null));
    setSourceDocument(p.sourceDocument || null);
    setWorkflowReceiptId(p.workflowReceiptId || "");
    setAdditionalSourceIds(p.additionalSourceIds || saved.documentIds || []);
    setServerDraft(saved);
    draftRequestKey.current = saved.requestKey;
    setShowIntakeHome(false);
  };
  useEffect(() => {
    if (!access.read || !recoveryReady) return;
    apiClient
      .get<any[]>("/inventory/workspace/intake")
      .then((rows) => {
        setServerDrafts(rows);
        if (intakeId && recoveredIntake.current !== intakeId) {
          const saved = rows.find((d) => d.id === intakeId);
          if (saved) restoreServerDraft(saved);
        }
      })
      .catch(() => {});
  }, [access.read, intakeId, recoveryReady]);
  /**
   * @cc [owner:nareshshah139,label:state] purchase-recovery-server-revision
   * Recovered fields MUST retain the revision they were edited from. A changed or unknown
   * revision MUST block saving, reviewing and posting while retaining local fields until an
   * explicit comparison choice adopts the saved revision. Background list reads MUST NOT advance this baseline.
   */
  const acceptRecoveredInvoice = (
    invoice: PurchaseInvoice,
    revision: string | null,
  ) => {
    setActiveInvoice(invoice);
    setManualReviewCandidateId(
      canResumeManualReview(invoice) ? invoice.id : null,
    );
    if (!revision || !invoice.updatedAt || revision !== invoice.updatedAt) {
      setRevisionConflict(
        "Your local corrections are retained, but the saved invoice changed or its earlier version cannot be verified. Compare with the saved version before saving or adding stock.",
      );

    } else setRevisionConflict(null);
  };
  /**
   * @cc [owner:nareshshah139,label:state] purchase-comparison-preserves-local
   * Reading a comparison MUST NOT replace fields or advance the saved revision. Only an explicit choice MAY adopt the compared record; local corrections MUST retain the selected saved identity and original receipt/document links.
   */
  const compareSavedInvoice = async (id: string, mode: 'duplicate' | 'stale') => {
    if (!access.read || unknownStockInvoiceId) return;
    const request = ++comparisonRequest.current;
    const attempt = captureAttempt();
    const local = structuredClone({ header, lines, amounts: originalAmounts, flags: headerFlags });
    setRevisionChecking(true);
    try {
      const saved = await apiClient.getPharmacyPurchaseInvoiceById<PurchaseInvoice>(id);
      if (!attemptCurrent(attempt) || request !== comparisonRequest.current) return;
      if (!isPurchaseReadback(saved, id)) throw new Error('The saved invoice could not be verified. Your corrections are retained.');
      setComparison({ attempt, mode, local, saved: structuredClone(saved) });
      focusActionFeedback();
    } catch (err) {
      captureRecovery(err, attempt);
    } finally {
      if (mounted.current) setRevisionChecking(false);
    }
  };
  const reloadSavedInvoice = async () => {
    const id = editingId || invoiceId || activeInvoice?.id;
    if (id) await compareSavedInvoice(id, 'stale');
  };
  const adoptComparison = async (keepLocal: boolean) => {
    if (!comparison || unknownStockInvoiceId || !attemptCurrent(comparison.attempt)) return;
    const { local, attempt } = comparison;
    let saved = comparison.saved;
    if (keepLocal && !access.create) return;
    if (keepLocal && saved.status === 'REVIEWED' && access.reopenReview && access.review && saved.updatedAt) {
      if (!reopenReason.trim()) { setError('Enter a reason to reopen the reviewed invoice.'); return; }
      setReopeningReview(true);
      try {
        saved = await apiClient.reopenPharmacyPurchaseInvoiceReview<PurchaseInvoice>(saved.id, saved.updatedAt, reopenReason.trim());
        if (!attemptCurrent(attempt) || !isPurchaseReadback(saved, comparison.saved.id)) return;
      } catch (err) { captureRecovery(err, attempt); return; }
      finally { setReopeningReview(false); }
    }
    if (keepLocal && !canCorrectPurchase(saved)) return;
    editSavedDraft(saved);
    if (keepLocal) {
      setHeader({ ...local.header, invoiceNumber: saved.invoiceNumber, distributorGstin: saved.distributorGstin, distributorName: saved.distributorName, source: saved.source as SourceType || 'MANUAL' });
      setLines(local.lines.map(line => ({ ...line, ocrSourceRef: undefined })));
      setOriginalAmounts(local.amounts);
      setHeaderFlags(local.flags);
      setCheckedOcr({});
      setReviewDate(local.header.goodsReceivedDate);
      setNotice('Your corrections are ready on the selected invoice. Save draft before completing review.');
    } else setNotice('Saved values selected. Check this invoice before making further changes.');
    setComparison(null);
    setRecovery(null);
    setError(null);
  };
  /**
   * @cc [owner:nareshshah139,label:product] durable-import-handoff
   * A known invoice or import attempt MUST retain its recovery URL and operator/source references.
   * An unsaved draft without either reference MUST NOT invent an invoice URL.
   */
  const copyHandoff = async () => {
    const id = recovery?.attempt.invoiceId || activeInvoice?.id || (unknownStockInvoiceId !== 'unconfirmed-import' ? unknownStockInvoiceId : null) || delegatedRecovery.invoiceId;
    const attemptId = importAttemptId || unlinkedRecoveryId || rejectedImportId || delegatedRecovery.attemptId;
    const ownerId = delegatedRecovery.originalActorId || (!recoveryAttemptId && (importAttemptId || unlinkedRecoveryId || rejectedImportId) ? user?.id : undefined);
    const sourceIds = [...new Set([...delegatedRecovery.sourceDocumentIds, sourceDocument?.id, ...additionalSourceIds].filter((value): value is string => !!value))];
    const params = new URLSearchParams({ area: 'purchases', view: 'intake' });
    if (id) params.set('invoice', id);
    if (attemptId) params.set('attempt', attemptId);
    if (ownerId) params.set('actor', ownerId);
    if (sourceIds.length) params.set('sources', sourceIds.join(','));
    const invoiceLink = `${window.location.origin}/dashboard/inventory?${params.toString()}`;
    const productRows = catalogue.state === 'assessed' && catalogueCurrent(catalogue.request) ? catalogue.rows.filter(row => row.resolution.state !== 'ready') : [];
    const text = [`Purchase ${header.invoiceNumber || activeInvoice?.invoiceNumber || 'draft'}`, id || attemptId ? invoiceLink : '',
      `Supplier: ${header.distributorName || activeInvoice?.distributorName || 'Not recorded'}`,
      stockStatusUnknown ? 'Stock status is unknown. Check the saved invoice before any stock action.' : stockAdded ? 'Stock is already posted.' : 'Stock has not been added by this invoice.',
      ...productRows.map(row => row.resolution.state === 'incomplete' ? `Line ${row.lineIndex + 1}: ${row.resolution.product.name}; product ID ${row.resolution.product.id}; pack ${row.resolution.product.packSizeLabel || 'not recorded'}; missing ${row.resolution.missingFields.map(field => catalogueFieldLabels[field]).join(', ')}` : `Line ${row.lineIndex + 1}: ${row.name}; product check ${row.resolution.state}`),
      attemptId ? `Import attempt: ${attemptId}` : '', ownerId ? `Original operator: ${ownerId}` : '',
      id ? `Exact invoice: ${id}` : '', sourceIds.length ? `Original documents: ${sourceIds.join(', ')}` : '',
      historicalStockHold ? 'Ask an inventory administrator to compare this invoice with opening-stock records and verify a physical count. Do not add it as a new receipt. Supplier accounting remains separate.' :
        productRows.length ? 'Ask a colleague with product-edit permission to complete or resolve these saved products, then retry the invoice product check. The final stock action still requires approval.' :
        recovery?.message || error || (id || attemptId ? 'A colleague with purchase read, create and review access can open this link to recover the import.' : 'Ask a colleague with purchase access to help check this unsaved invoice.'),
      historicalStockHold ? `${window.location.origin}/dashboard/inventory?area=stock&view=COUNT` : '',
      recovery?.reference ? `Reference: ${recovery.reference}` : ''].filter(Boolean).join('\n');
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(text);
      setNotice('Handoff details copied.');
    } catch { setError(`Could not copy. Select and copy these details instead:\n${text}`); }
  };
  useEffect(() => {
    if (!access.read || !recoveryReady || importAttemptIdPattern.test(recoveryAttemptId || '')) return;
    const id = recoveredInvoiceId.current || invoiceId;
    if (!id) return;
    let cancelled = false;
    setRevisionChecking(true);
    apiClient
      .getPharmacyPurchaseInvoiceById<PurchaseInvoice>(id)
      .then((invoice) => {
        if (cancelled || (unknownStockRef.current && unknownStockRef.current !== id)) return;
        if (!isPurchaseReadback(invoice, id))
          throw new Error("The saved invoice was not returned with a verifiable status.");
        setUnknownStockInvoiceId(null);
        if (recoveredInvoiceId.current === invoice.id)
          acceptRecoveredInvoice(invoice, recoveredRevision.current);
        else editSavedDraft(invoice);
        setShowIntakeHome(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(getErrorMessage(err));
        setUnknownStockInvoiceId(id);
        setShowIntakeHome(false);
        setRevisionConflict(
          "The saved invoice version could not be checked. Your local fields are retained; reload the saved invoice before saving or adding stock.",
        );
      })
      .finally(() => {
        if (!cancelled) setRevisionChecking(false);
      });
    return () => {
      cancelled = true;
    };
  }, [access.read, invoiceId, recoveryReady, recoveryAttemptId]);
  useEffect(() => {
    if (
      !receiptId ||
      !access.create ||
      !recoveryReady ||
      initializedReceipt.current === receiptId
    )
      return;
    let cancelled = false;
    Promise.all([
      apiClient.get<any>(`/inventory/workspace/documents/${receiptId}`),
      apiClient.get<any[]>("/inventory/workspace/suppliers"),
    ])
      .then(([receipt, suppliers]) => {
        if (cancelled) return;
        const supplier = suppliers.find((s) => s.id === receipt.supplierId);
        resetDraft();
        initializedReceipt.current = receipt.id;
        setWorkflowReceiptId(receipt.id);
        setHeader((h) => ({
          ...h,
          distributorName: supplier?.name || "",
          distributorGstin: receipt.supplierGstin || "",
          goodsReceivedDate: receipt.payload.date || todayInput(),
        }));
        setLines(
          receipt.payload.lines.map((l: any, i: number) => ({
            ...emptyLine(i + 1),
            productName: l.name,
            batchNumber: l.batchNumber,
            packUnitType: l.unit,
            packSize: "",
            quantityPurchased: String(l.quantity),
            freeQuantity: String(l.freeQuantity || 0),
            purchaseRate: String(l.unitPrice || 0),
            mrp: String(l.mrp || 0),
            expiryMonth: l.expiryDate
              ? String(new Date(l.expiryDate).getMonth() + 1)
              : "",
            expiryYear: l.expiryDate
              ? String(new Date(l.expiryDate).getFullYear())
              : "",
          })),
        );
        setNotice(
          "This bill is linked to a received inward challan. Verify pack details, supplier bill number and totals. Matching stock will not be received again.",
        );
      })
      .catch((err) => setError(getErrorMessage(err)));
    return () => {
      cancelled = true;
    };
  }, [access.create, receiptId, recoveryReady]);
  /**
   * @cc [owner:nareshshah139,label:product] purchase-explicit-posting
   * Explicit posting MUST save new or editable corrections, review the saved invoice and commit
   * once after human confirmation. Review-only users MUST stop after a confirmed review without committing.
   * Reviewed invoices MUST resume at commit without saving again.
   * Invalid, upload-only or unknown checks, historical holds, missing permissions and stale revisions MUST block posting.
   */
  /**
   * @cc [owner:nareshshah139,label:state] purchase-posting-exact-id-recovery
   * An uncertain review or commit MUST refresh the ID returned by the successful save. Failed
   * refresh MUST block writes; only confirmed STOCK_COMMITTED may report success or refresh stock.
   */
  const saveAndPostInvoice = async (commitStock = true) => {
    if (postingLock.current === editorGeneration.current || saveLock.current || draftWriteBlocked || (commitStock ? !access.commit : !access.review)) return;
    const alreadyReviewed = activeInvoice?.status === "REVIEWED";
    if (!alreadyReviewed && (!access.create || !access.review || !catalogueReady || !reviewDate || historicalStockHold ||
      (activeInvoice && (!editingSelectedInvoice || ["STOCK_COMMITTED", "CANCELLED"].includes(activeInvoice.status))))) {
      return;
    }
    const confirmed = alreadyReviewed ? undefined : prepareReviewedDraft();
    if (!alreadyReviewed && !confirmed) return;
    const attempt = captureAttempt();
    postingLock.current = attempt.generation;
    let phase: { kind: "saving" } | { kind: "reviewing" | "committing"; invoiceId: string } = { kind: "saving" };
    setReviewing(!alreadyReviewed);
    setNotice(null);
    setError(null);
    try {
      let invoice = alreadyReviewed ? activeInvoice : await saveDraft(confirmed || undefined);
      if (!invoice || !attemptCurrent(attempt)) return;
      if (!alreadyReviewed && invoice.status !== "STOCK_COMMITTED") {
        const issues = purchaseBlockingIssues(invoice.reconciliationIssues || []);
        if (invoice.unresolvedOcrFlags || purchaseBlockingIssues(invoice.ocrFlags || []).length ||
          invoice.items?.some(item => purchaseBlockingIssues(item.ocrFlags || []).length) ||
          !((invoice.status === "DRAFT" && issues.length === 0) || canResumeManualReview(invoice))) {
          setError(`Invoice saved. Stock not added. ${issues.map(purchaseIssueText).join(" ") || "Resolve the remaining invoice checks before adding stock."}`);
          return;
        }
        phase = { kind: "reviewing", invoiceId: invoice.id };
        const reviewed = await apiClient.reviewPharmacyPurchaseInvoice<PurchaseInvoice>(invoice.id, {
          expectedUpdatedAt: invoice.updatedAt,
          goodsReceivedDate: confirmed?.reviewDate || reviewDate,
          handwrittenNotes: invoice.handwrittenNotes || undefined,
        });
        if (!attemptCurrent(attempt)) return;
        if (reviewed?.id !== invoice.id || reviewed.status !== "REVIEWED")
          throw new Error("Review did not return a confirmed outcome. Checking the saved record.");
        invoice = reviewed;
        setActiveInvoice(reviewed);
        setDraftServerRevision(reviewed.updatedAt || null);
      }
      if (!commitStock) return;
      phase = { kind: "committing", invoiceId: invoice.id };
      setReviewing(false);
      setCommitting(true);
      setUnknownStockInvoiceId(invoice.id);
      if (invoice.status !== "STOCK_COMMITTED")
        await apiClient.commitPharmacyPurchaseInvoiceStock<PurchaseInvoice>(invoice.id);
    } catch (err) {
      captureRecovery(err, attempt);
      captureCatalogueFailure(err, attempt);
    } finally {
      if (phase.kind !== 'saving' && attemptCurrent(attempt)) {
        const confirmedStatus = await refreshStockStatus(phase.invoiceId);
        if (!commitStock && confirmedStatus?.status === 'REVIEWED') setNotice('Review saved. Stock not added. An authorized colleague can add stock from this reviewed invoice.');
      }
      if (postingLock.current === attempt.generation) postingLock.current = null;
      if (attemptCurrent(attempt)) {
        setReviewing(false);
        setCommitting(false);
        focusActionFeedback();
      }
    }
  };

  useEffect(() => {
    if (importedDraft?.draft && !importLock.current && !processLock.current && !unknownStockRef.current) {
      resetDraft();
      applyExtractedDraft(importedDraft.draft);
      setSourceDocument(importedDraft.sourceDocument || null);
      setAdditionalSourceIds(importedDraft.draft.sourceDocumentIds || []);
      const checks = new Set<string>(importedDraft.draft.ocrFlags || []);
      setCsvRowNotes({ sourceId: importedDraft.sourceDocument?.id ?? null,
        notes: (importedDraft.issues || []).filter((issue: string) => !checks.has(issue)) });
      setNotice(
        "Imported draft ready for review. The original is saved.",
      );
      onImported?.();
    }
  }, [importedDraft]);
  const editingSelectedInvoice =
    !!activeInvoice && editingId === activeInvoice.id;
  const hasDraftContent = !!sourceDocument || !!activeInvoice || !!header.invoiceNumber || !!header.distributorName || lines.some(line => !!line.productName);
  const editsLocked =
    saving ||
    extracting ||
    processing ||
    reviewing ||
    committing ||
    refreshingStockStatus ||
    reopeningReview ||
    savingSupplier ||
    masterConfirming !== null;
  const busy = editsLocked || masterRefreshing;
  const stockStatusUnknown = !!unknownStockInvoiceId;
  // Marked unknown before the request so a crash stays recoverable; while it runs, it is not interrupted.
  const stockInFlight = stockStatusUnknown && (processing || committing);
  const stockAdded = !stockStatusUnknown &&
    (activeInvoice?.status === "STOCK_COMMITTED" || !!activeInvoice?.stockCommittedAt);
  const linkedReceipt = !!(activeInvoice?.workflowReceiptId || workflowReceiptId);
  const postingLabel = linkedReceipt ? "Confirm & post bill" : "Confirm reviewed values & add stock";
  const duplicateRefusal = recovery && (recovery.kind === 'duplicate' || recovery.kind === 'receipt') && !unknownStockInvoiceId ? recovery : null;
  const stockReceivedEarlier = stockAdded && linkedReceipt;
  const committedLabel = stockReceivedEarlier
    ? "Invoice posted · stock received earlier"
    : "Stock added";
  const activeIssues = purchaseBlockingIssues(
    activeInvoice?.reconciliationIssues || [],
  );
  const activeOcrFlags = activeInvoice?.unresolvedOcrFlags || 0;
  const historicalStockHold = activeIssues.some(issue => purchaseReviewIssue(issue).category === "historical");
  const awaitingManualReview =
    !!activeInvoice && manualReviewCandidateId === activeInvoice.id;
  const catalogueRows = catalogue.state === 'assessed' && catalogueCurrent(catalogue.request) ? catalogue.rows : [];
  const supplierGstin = !activeInvoice || editingSelectedInvoice ? header.distributorGstin : activeInvoice.distributorGstin;
  const agreedTerms = useAgreedTerms(supplierGstin, lines.map((line, index) => {
    const row = catalogueRows.find(candidate => candidate.localId === line.localId);
    const catalogueDrugId = row && 'product' in row.resolution ? row.resolution.product.id : undefined;
    return { productName: line.productName, drugId: masterStatuses[index]?.drug.id ?? catalogueDrugId };
  }));
  const catalogueReady = catalogueRows.length === lines.length && catalogueRows.length > 0 && catalogueRows.every(row => row.resolution.state === 'ready');
  const catalogueBlockers = catalogueRows.filter(row => row.resolution.state !== 'ready');
  const canReview =
    catalogueReady &&
    access.review &&
    !!activeInvoice &&
    !stockStatusUnknown &&
    !draftWriteBlocked &&
    ((activeInvoice.status === "DRAFT" && activeIssues.length === 0) ||
      (awaitingManualReview &&
        ["DRAFT", "OCR_REVIEW_REQUIRED", "RECONCILIATION_FAILED"].includes(
          activeInvoice.status,
        ))) &&
    activeOcrFlags === 0 &&
    (editingId !== activeInvoice.id ||
      (!currentHeaderFlags.length &&
        currentLineFlags.every(flags => !flags.length))) &&
    !!reviewDate;
  const canCommit =
    access.commit &&
    activeInvoice?.status === "REVIEWED" &&
    !stockStatusUnknown &&
    !draftWriteBlocked;
  const canReopenReview =
    access.create && access.review && access.reopenReview &&
    activeInvoice?.status === "REVIEWED" && !!activeInvoice.updatedAt &&
    !stockAdded && !stockStatusUnknown && !draftWriteBlocked;
  const savedFormLocked =
    !access.create ||
    stockAdded ||
    stockStatusUnknown ||
    (!!editingId &&
      activeInvoice?.id === editingId &&
      ["REVIEWED", "STOCK_COMMITTED", "CANCELLED"].includes(
        activeInvoice.status,
      ));
  const navigateIntake = (showHome: boolean) => {
    setShowIntakeHome(showHome);
    headingRef.current?.focus({ preventScroll: true });
    workbenchRef.current?.scrollIntoView?.({
      behavior: "smooth",
      block: "start",
    });
  };

  const viewingSavedInvoice = !!activeInvoice && !editingSelectedInvoice;
  const previewDocument = viewingSavedInvoice
    ? activeInvoice.documents?.[0]
    : sourceDocument || activeInvoice?.documents?.[0];
  const sourceHeader = viewingSavedInvoice
    ? {
        ...activeInvoice,
        invoiceDate: dateInputFromIso(activeInvoice.invoiceDate),
        goodsReceivedDate: dateInputFromIso(activeInvoice.goodsReceivedDate),
        dueDate: dateInputFromIso(activeInvoice.dueDate),
      }
    : header;
  const sourceAmounts = viewingSavedInvoice ? activeInvoice : originalAmounts;
  const sourceLines = viewingSavedInvoice
    ? (activeInvoice.items || []).map((item, index) => ({
        ...lineFromExtracted(item as unknown as ExtractedPurchaseLine, index),
        localId: `saved-source-${item.id || index}`,
      }))
    : lines;
  useEffect(() => setSelectedSourceId("invoice-number"), [previewDocument?.id]);
  const showSourcePreview =
    !!previewDocument &&
    (previewDocument.mimeType === "application/pdf" ||
      previewDocument.mimeType.startsWith("image/")) &&
    !!access.read &&
    !!access.sourceHighlights &&
    !showIntakeHome;
  const pagesExcluded = !!ocrSummary?.pageCount && ocrSummary.pageCount !== (ocrSummary.includedPageCount || 1);
  const sourceTargets: SourceTarget[] = [
    ...Object.entries(HEADER_SOURCE_IDS).map(([field, id]) => ({
      id,
      field,
      label: sourceFieldLabel(field),
      value: String(
        (sourceHeader as unknown as Record<string, unknown>)[field] ?? "",
      ),
    })),
    ...[
      "grossAmount",
      "taxableAmount",
      "totalCgst",
      "totalSgst",
      "totalIgst",
      "totalGst",
      "netPayable",
    ].map((field) => ({
      id: `invoice-reported-${field}`,
      field,
      label: sourceFieldLabel(field),
      value: String(
        (sourceAmounts as Record<string, unknown> | null)?.[field] ?? "",
      ),
    })),
    ...sourceLines.flatMap((line, index) => [
      ...Object.entries(LINE_SOURCE_IDS).map(([field, suffix]) => ({
        id: `${line.localId}-${suffix}`,
        field,
        label: `Line ${index + 1}: ${sourceFieldLabel(field)}`,
        value: String((line as unknown as Record<string, string>)[field] || ""),
        sourceRef: line.ocrSourceRef,
        row: line as unknown as Record<string, string>,
      })),
      ...["taxableAmount", "gstAmount", "lineTotal"].map((field) => ({
        id: `${line.localId}-reported-${field}`,
        field,
        label: `Line ${index + 1}: ${sourceFieldLabel(field)}`,
        value: String(
          (sourceAmounts?.items as Record<string, unknown>[] | undefined)?.[
            index
          ]?.[field] ?? "",
        ),
        sourceRef: line.ocrSourceRef,
        row: line as unknown as Record<string, string>,
      })),
    ]),
  ];
  const selectSource = (id: string, focusField = false) => {
    setSelectedSourceId(id);
    const target = document.getElementById(id);
    if (focusField && target) {
      for (
        let parent = target.parentElement;
        parent;
        parent = parent.parentElement
      )
        if (parent instanceof HTMLDetailsElement) parent.open = true;
      target.scrollIntoView?.({ block: "center", behavior: "instant" });
      target.focus({ preventScroll: true });
    } else if (window.innerWidth < 1280)
      document
        .getElementById("purchase-source-preview")
        ?.scrollIntoView?.({ block: "start", behavior: "instant" });
  };

  const showSupplierReview =
    !activeInvoice ||
    (!stockAdded && !["REVIEWED", "CANCELLED"].includes(activeInvoice.status));
  const editingChecks =
    !savedFormLocked && (!activeInvoice || editingSelectedInvoice);
  const shownFixes = editingChecks && access.create && !draftWriteBlocked && !stockStatusUnknown
    ? suggestedFixes({
      header, headerFlags: currentHeaderFlags, headerLearned, lines: lines.map((line, index) => ({ line, flags: currentLineFlags[index] })),
      printedAmounts: originalAmounts, totals, catalogue: catalogueRows, masterMatches, matchedLines: new Set(Object.keys(masterStatuses).map(Number)),
      suppliers: supplierDirectory.loaded && !supplierDirectory.loading && !supplierDirectory.loadError ? supplierDirectory.suppliers : null,
      canSaveSupplier: !!access.saveSupplier, today: todayInput(),
    })
    : [];
  const covered = fixCoverage(shownFixes);
  const uncoveredFlags = (flags: string[], scope: string, lineIndex?: number) =>
    flags.filter(flag => !covered.fields.has(`${scope}:${purchaseReviewIssue(flag, lineIndex).field}`));
  const uncoveredBlockers = catalogueBlockers.filter(row => !covered.productLines.has(row.lineIndex));
  const retryUseful = catalogue.state !== 'assessed' || !uncoveredBlockers.length || uncoveredBlockers.some(row => row.resolution.state !== 'missing');
  const catalogueChecks = stockAdded || activeInvoice?.status === 'CANCELLED' || catalogueReady ? 0 : catalogueBlockers.length ? uncoveredBlockers.length : 1;
  const coveredOcrKeys = new Set([
    ...(editingChecks
      ? currentHeaderFlags.map((flag) => purchaseReviewIssue(flag).key)
      : []),
    ...(editingChecks
      ? currentLineFlags.flatMap((flags, index) =>
          flags.map((flag) => purchaseReviewIssue(flag, index).key),
        )
      : []),
    ...(editingSelectedInvoice
      ? (activeInvoice?.ocrFlags || []).map(
          (flag) => purchaseReviewIssue(flag).key,
        )
      : []),
    ...(editingSelectedInvoice
      ? (activeInvoice?.items || []).flatMap((item, index) =>
          (item.ocrFlags || []).map(
            (flag) => purchaseReviewIssue(flag, index).key,
          ),
        )
      : []),
  ]);
  const missingStockFields = editingChecks
    ? [
        ...(!header.distributorDlNo.trim()
          ? ["distributorDlNo is required before review"]
          : []),
        ...(!header.goodsReceivedDate
          ? ["goodsReceivedDate is required before review"]
          : []),
        ...(header.billType === "CREDIT" && !header.dueDate
          ? ["dueDate is required before review"]
          : []),
        ...lines.flatMap((line, index) =>
          (
            [
              "productName",
              "packSize",
              "packUnitType",
              "hsnCode",
              "batchNumber",
            ] as const
          )
            .filter((field) => field === "packUnitType" ? !stockUnitFor(line.packUnitType) : !line[field].trim())
            .map(
              (field) =>
                `Line ${index + 1}: ${field} is required before review`,
            ),
        ),
      ]
    : [];
  // View-only: the saved issues stay as saved; the server re-checks every save.
  const linesMoved = !!originalAmounts?.itemsChanged;
  const savedTotalsResolved = editingChecks && activeIssues.length > 0
    ? resolvedServerIssues(activeIssues, preserveInvoiceTotals(buildDraftPayload(header, lines), originalAmounts), { linesMoved })
    : new Set<string>();
  /**
   * @cc [owner:nareshshah139,label:product] purchase-saved-line-issues-after-removal
   * Once a row was removed since the save, saved line issues MUST NOT be shown against a row or offer a row
   * correction, because their numbers may name another row. They MUST show as one checklist notice, not a check stop,
   * that saved line checks are out of date until the next save checks the bill again.
   */
  const currentIssues = [...new Set(activeIssues.filter(issue => !savedTotalsResolved.has(issue)).map(issue =>
    editingChecks && linesMoved && /^(?:(?:AUTO|OCR):\s*)*Line \d+:/i.test(issue.trim()) ? STALE_LINE_ISSUES : issue))];
  const flaggedFields = new Set([
    ...currentHeaderFlags.map(flag => purchaseReviewIssue(flag)),
    ...currentLineFlags.flatMap((flags, index) => flags.map(flag => purchaseReviewIssue(flag, index))),
    ...currentIssues.map(raw => purchaseReviewIssue(raw)),
  ].filter(issue => issue.field).map(issue => `${issue.lineIndex ?? "header"}:${issue.field}`));
  const otherReviewIssues = uniquePurchaseReviewIssues([
    ...currentIssues,
    ...missingStockFields.filter(raw => {
      const issue = purchaseReviewIssue(raw);
      return !flaggedFields.has(`${issue.lineIndex ?? "header"}:${issue.field}`);
    }),
  ]).filter((issue) => !coveredOcrKeys.has(issue.key) && !covered.fields.has(`${issue.lineIndex === undefined ? "header" : lines[issue.lineIndex]?.localId}:${issue.field}`));
  const manualIssueKeys = new Set(
    currentIssues
      .filter(manualReviewOnlyIssue)
      .map((issue) => purchaseReviewIssue(issue).key),
  );
  const correctionIssues = otherReviewIssues.filter(
    (issue) =>
      !manualIssueKeys.has(issue.key) && issue.key !== "header:supplier-match",
  );
  const manualConfidenceLines = otherReviewIssues
    .filter(
      (issue) =>
        manualIssueKeys.has(issue.key) && issue.key.endsWith(":confidence"),
    )
    .map((issue) => (issue.lineIndex ?? 0) + 1);
  const flagGroupsLeft = (flags: string[], scope: string, lineIndex?: number) => groupPurchaseOcrFlags(uncoveredFlags(flags, scope, lineIndex), lineIndex).length;
  const confirmationCount = editingChecks
    ? flagGroupsLeft(currentHeaderFlags, "header") +
      currentLineFlags.reduce(
        (sum, flags, index) => sum + flagGroupsLeft(flags, lines[index].localId, index),
        0,
      )
    : activeOcrFlags;
  // Evidence wins over a previous confirmation: unresolved corrections stay red or amber.
  const fieldTones: Record<string, ReviewTone> = {};
  const invoiceVerified = !stockStatusUnknown && !draftWriteBlocked &&
    (activeInvoice?.status === "REVIEWED" || stockAdded);
  if (invoiceVerified) sourceTargets.forEach(target => { fieldTones[target.id] = "success"; });
  const markField = (issue: ReturnType<typeof purchaseReviewIssue>, tone: ReviewTone | null) => {
    if (!issue.target) return;
    const lineId = issue.lineIndex === undefined ? undefined : lines[issue.lineIndex]?.localId;
    const id = lineId && issue.field ? `${lineId}-${issue.target}` : issue.target;
    const set = (key: string) => { if (fieldTones[key] === "error") return; if (tone) fieldTones[key] = tone; else delete fieldTones[key]; };
    set(id);
    if (issue.field === "expiryMonth" && lineId) set(`${lineId}-expiry-year`);
  };
  const markFlag = (flag: string, values: Record<string, string>, scope: string, lineIndex?: number) => {
    const issue = purchaseReviewIssue(flag, lineIndex);
    const invalid = purchaseCheckInvalid(issue, values);
    markField(issue, invalid ? "error" : covered.fields.has(`${scope}:${issue.field}`) ? null : "warning");
  };
  if (editingChecks && !stockStatusUnknown && !draftWriteBlocked) {
    Object.entries(checkedOcr).forEach(([scope, entries]) => {
      const index = scope === 'header' ? undefined : lines.findIndex(line => line.localId === scope);
      const values = scope === 'header' ? reviewHeader : index !== undefined && index >= 0 ? lines[index] : null;
      if (!values) return;
      Object.values(entries).forEach(entry => {
        const issue = purchaseReviewIssue(entry.flags[0], index);
        if (!purchaseCheckInvalid(issue, values) && purchaseCheckSnapshot(issue, values) === entry.snapshot) markField(issue, 'success');
      });
    });
    currentHeaderFlags.forEach(flag => markFlag(flag, header, "header"));
    currentLineFlags.forEach((flags, index) => flags.forEach(flag => markFlag(flag, lines[index], lines[index].localId, index)));
  }
  correctionIssues.forEach(issue => markField(issue, issue.category === "historical" || issue.category === "manual" ? "warning" : "error"));
  const calculatedNet = viewingSavedInvoice ? calculateTotals(sourceHeader as HeaderForm, sourceLines).netPayable : totals.netPayable;
  const totalsComparison = invoiceTotalState(calculatedNet, sourceAmounts?.netPayable);
  const totalsFlagged = Object.entries(fieldTones).some(([id, tone]) => (tone === "error" || tone === "warning") && TOTALS_FIELD_ID.test(id));
  const totalsStatus = totalsFlagged ? { tone: Object.entries(fieldTones).some(([id, tone]) => tone === "error" && TOTALS_FIELD_ID.test(id)) ? "error" as const : "warning" as const, label: "Amounts need checking" } : totalsComparison;
  const reviewIsPopulated = !showIntakeHome && (hasDraftContent || manualEntry);
  const totalsNeedReview = reviewIsPopulated &&
    (!totalsComparison.withinTolerance || totalsFlagged || reportedAmountErrors(originalAmounts).length > 0);
  const lineNeedsYou = (line: LineForm, index: number) =>
    !line.productName.trim() || flagGroupsLeft(currentLineFlags[index], line.localId, index) > 0 ||
    readLearnedCorrections(line.learnedCorrections).some(correction => !covered.learned.has(`${line.localId}:${correction.field}`)) ||
    Object.entries(fieldTones).some(([id, tone]) => id.startsWith(`${line.localId}-`) && (tone === "error" || tone === "warning"));
  const rowShown = (line: LineForm, index: number) => !editingChecks || (rowOpen[line.localId] ?? lineNeedsYou(line, index));
  const checkSession = `${previewDocument?.id || "manual"}:${activeInvoice?.id || "new"}`;
  const checksRemaining = confirmationCount + correctionIssues.length + manualConfidenceLines.length + catalogueChecks;
  const reviewLeft = reviewLeftLabel(shownFixes.length, checksRemaining);
  const checklistCueTone = Object.values(fieldTones).includes("error") || correctionIssues.some(issue => issue.category !== "historical") ? "error" : confirmationCount || otherReviewIssues.length || !invoiceVerified ? "warning" : "success";
  const cueRestatesFixes = editingChecks && shownFixes.length > 0 && checksRemaining === 0 && checklistCueTone !== "error";
  const reviewHelp = <PurchaseHelp label="Review checks">Correct any mistakes against the original. The final action confirms all current valid values together; missing or invalid values still need correction.</PurchaseHelp>;
  const reviewChecklist = (
    <section
      id="purchase-review-checklist"
      aria-labelledby="purchase-review-checklist-title"
      className="space-y-4 border-t pt-4"
    >
      <div>
        <div className="flex items-center gap-1">
          <h4 id="purchase-review-checklist-title" className="font-semibold">
            Check before adding stock
          </h4>
          {cueRestatesFixes && reviewHelp}
        </div>
        {!cueRestatesFixes && <div className="mt-1 flex items-center gap-1">
          <PurchaseStatusCue tone={checklistCueTone}>
            {editingChecks ? reviewLeft || (invoiceVerified ? "Review confirmed" : "Ready for your final check") : "Open Review issues to continue"}
          </PurchaseStatusCue>
          {reviewHelp}
        </div>}
      </div>
      <PurchaseSuggestedFixes fixes={shownFixes} picks={fixPicks} disabled={busy || masterRefreshing || masterConfirming !== null}
        onPick={(fix, index) => setFixPicks(current => pickFix(current, fix, index))} onApply={() => void applySuggestedFixes(shownFixes)} onEdit={focusPurchaseField} />
      {catalogueChecks > 0 && <section id="purchase-product-checks" aria-label="Invoice product checks" className="space-y-3 rounded-md border border-warning-border bg-warning-soft/40 p-4 text-sm">
        <h5 className="font-semibold">{catalogue.state === 'pending' ? 'Checking invoice products…' : 'Products need attention'}</h5>
        {catalogue.state === 'failed' && <p role="alert">{catalogue.productSaved ? 'Product details saved. Invoice check could not finish. Retry the check without saving again.' : 'Invoice products could not be checked. Retry the check before final review.'}</p>}
        {uncoveredBlockers.map(row => <div key={row.localId} className="space-y-2">
          <p className="font-medium">Line {row.lineIndex + 1} · {row.resolution.state === 'incomplete' ? row.resolution.product.name : row.name}</p>
          {row.resolution.state === 'incomplete' ? <>
            <p>Missing {row.resolution.missingFields.map(field => catalogueFieldLabels[field]).join(', ')}.</p>
            <p>{choosesKindOnly(row.resolution.product) ? 'If this is a cosmetic or consumable, choose its product kind. If it is a medicine, a colleague who can edit products must add these details.' : 'Check the product type first. Enter verified details from the product label.'}</p>
            {(access.editProduct || choosesKindOnly(row.resolution.product)) && !savedFormLocked && !draftWriteBlocked ? <Button type="button" variant="outline" disabled={busy || masterRefreshing || masterConfirming !== null} onClick={() => openCatalogueDetails(row)}>{access.editProduct ? `Complete ${row.resolution.product.name} details` : `Choose product kind for ${row.resolution.product.name}`}</Button> : <p>A colleague with product-edit permission must complete this saved product.</p>}
          </> : <p>{row.resolution.state === 'missing' ? 'Not in inventory. Search or create it below.' : row.resolution.state === 'ambiguous' ? 'More than one saved product matches. Ask a catalogue editor to resolve the duplicates.' : 'This product has not been checked.'}</p>}
        </div>)}
        {catalogue.state !== 'pending' && !catalogueBlockers.length && <p>Check the saved products before final review. Your invoice entries are retained.</p>}
        <div className="flex flex-wrap gap-2">
          {(access.create || access.review) && retryUseful && <Button type="button" variant="outline" disabled={busy || masterRefreshing || masterConfirming !== null} onClick={() => refreshMasterMatches()}>Retry product check</Button>}
        </div>
      </section>}
      <PurchaseSupplierReview
        name={
          !activeInvoice || editingSelectedInvoice
            ? header.distributorName
            : activeInvoice.distributorName
        }
        gstNumber={supplierGstin}
        directory={supplierDirectory}
        canLoad={access.create || access.read}
        canSave={!!access.saveSupplier}
        canEdit={!!access.editSupplier}
        offered={covered.supplier}
        readOnly={!editingChecks}
        disabled={editsLocked}
        nextAction={postingLabel}
        onChange={(distributorName, distributorGstin) =>
          updateHeaderFields({ distributorName, distributorGstin })
        }
        onSaved={() => setManualReviewCandidateId(null)}
        onBusy={setSavingSupplier}
        onEdit={
          activeInvoice && access.create && !savedFormLocked
            ? () => editSavedDraft(activeInvoice)
            : undefined
        }
      />
      {agreedTerms.supplier && <AgreedTermsPanel supplierName={agreedTerms.supplier.name} terms={agreedTerms.terms} />}
      {editingChecks && (
        <>
          <PurchaseOcrChecklist flags={uncoveredFlags(currentHeaderFlags, "header")} values={reviewHeader} />
          {lines.map((line, index) => <PurchaseOcrChecklist key={line.localId} flags={uncoveredFlags(currentLineFlags[index], line.localId, index)} lineIndex={index} lineId={line.localId} values={line} />)}
        </>
      )}
      {correctionIssues.length > 0 && (
        <ul className="space-y-2 text-sm">
          {correctionIssues.map((issue) => {
            const lineId =
              issue.lineIndex === undefined
                ? undefined
                : lines[issue.lineIndex]?.localId;
            const target =
              issue.target &&
              (lineId && issue.field
                ? `${lineId}-${issue.target}`
                : issue.target);
            return (
              <li key={issue.key} className={`space-y-2 rounded-md border p-3 ${reviewColors[issue.category === "historical" ? "warning" : "error"]}`}>
                <div className="flex items-start gap-1"><PurchaseStatusCue tone={issue.category === "historical" ? "warning" : "error"}>{issue.message}</PurchaseStatusCue><PurchaseHelp label={`${issue.lineIndex === undefined ? '' : `Line ${issue.lineIndex + 1} `}${issue.label} correction`}>This check needs a correction and cannot be dismissed with a confirmation.</PurchaseHelp></div>
                {issue.category === "historical" ? <p className="max-w-prose text-muted-foreground">{issue.help}</p> : <details><summary className="cursor-pointer text-muted-foreground">How to fix</summary><p className="mt-2 max-w-prose text-muted-foreground">{issue.help}</p></details>}
                {editingChecks && target && (
                  <a
                    className="inline-block underline underline-offset-4"
                    onClick={() => focusPurchaseField(target)}
                    href={`#${target}`}
                  >
                    Go to {issue.label}
                  </a>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {manualConfidenceLines.length > 0 && (
        <div className="space-y-2 border-t pt-3 text-sm">
          <PurchaseStatusCue tone="warning">Manual review: line{manualConfidenceLines.length === 1 ? "" : "s"} {manualConfidenceLines.join(", ")}</PurchaseStatusCue>
          <p className="text-muted-foreground">Check these products against the bill, then save corrections.</p>
          <details><summary className="cursor-pointer">Why a check is needed</summary>
          {manualConfidenceLines.map((lineNumber) => {
            const confidence = activeInvoice?.items?.[lineNumber - 1]?.ocrConfidence;
            return typeof confidence === "number" && Number.isFinite(confidence) && confidence >= 0 && confidence <= 1
              ? <p key={lineNumber}>Line {lineNumber}: {numberFormat.format(Math.floor(confidence * 10000) / 100)}% reading confidence; automatic intake requires at least 98%.</p>
              : null;
          })}
          <p className="max-w-prose text-muted-foreground">Check these lines against the original. Retrying keeps the same confidence score. Resolve the corrections above, then confirm the final review to continue.</p>
          </details>
        </div>
      )}
      {editingChecks &&
        confirmationCount === 0 &&
        otherReviewIssues.length === 0 &&
        !shownFixes.length && (
          <PurchaseStatusCue tone="warning">No outstanding OCR checks — compare with the bill</PurchaseStatusCue>
        )}
    </section>
  );

  const recoveryIssues = recovery && (recovery.kind === 'review' || recovery.kind === 'catalogue') ? recovery.issues : correctionIssues;
  const comparisonDifferences = comparison ? purchaseDifferences(
    { header: comparison.local.header, lines: comparison.local.lines },
    { header: Object.fromEntries(Object.entries(comparison.local.header).map(([key]) => [key, ['invoiceDate', 'goodsReceivedDate', 'dueDate'].includes(key) ? dateInputFromIso(comparison.saved[key as keyof PurchaseInvoice] as string) : formString(comparison.saved[key as keyof PurchaseInvoice], defaultHeader()[key as keyof HeaderForm])])), lines: (comparison.saved.items || []).map((line, index) => lineFromExtracted(line as unknown as ExtractedPurchaseLine, index)) },
  ) : [];
  const focusRecoveryIssue = (issue: ReturnType<typeof purchaseReviewIssue>, focus = focusPurchaseField) => {
    const productRow = catalogueRows.find(row => row.lineIndex === issue.lineIndex && row.resolution.state === 'incomplete');
    if (issue.category === 'product' && productRow) { openCatalogueDetails(productRow, focus); return; }
    const target = purchaseRecoveryTarget(issue, lines.map(line => line.localId));
    if (!target) return;
    setShowIntakeHome(false);
    setManualEntry(true);
    if (issue.category === 'product') void openProductRecovery();
    requestAnimationFrame(() => focus(target));
  };
  const allCheckStops = editingChecks && !draftWriteBlocked && !stockStatusUnknown
    ? purchaseCheckStops(currentHeaderFlags, lines.map((line, index) => ({ localId: line.localId, flags: currentLineFlags[index] })), [
      ...correctionIssues.filter(issue => issue.lineIndex === undefined && issue.key !== `header:${STALE_LINE_ISSUES.toLowerCase()}`),
      ...uniquePurchaseReviewIssues([...missingStockFields, ...validateDraft(header, lines), ...draftWarnings(lines)]),
      ...(catalogueChecks > 0 && catalogue.state === 'assessed' ? uncoveredBlockers.map(row => ({
        key: `${row.lineIndex}:product-check`, lineIndex: row.lineIndex, label: 'product', target: 'purchase-product-checks',
        message: 'Check the saved product.', help: 'Resolve the product checks before adding stock.',
      })) : []),
    ])
    : [];
  const checkStops = allCheckStops.filter(stop => !covered.fields.has(stop.id));
  const activeCheckIndex = checkStops.findIndex(stop => stop.id === checkCursor?.id);
  const activeCheck = checkStops[activeCheckIndex]?.issue;
  const adjacentCheck = (direction: -1 | 1) => {
    if (!checkCursor) return direction === 1 ? checkStops[0] : undefined;
    if (activeCheckIndex >= 0) return checkStops[activeCheckIndex + direction];
    const priorIndex = checkCursor.order.indexOf(checkCursor.id);
    const candidates = direction === 1 ? checkCursor.order.slice(priorIndex + 1) : checkCursor.order.slice(0, priorIndex).reverse();
    const nextId = candidates.find(id => checkStops.some(stop => stop.id === id));
    return checkStops.find(stop => stop.id === nextId);
  };
  const navigateCheck = (direction: -1 | 1, focus = focusPurchaseField) => {
    if (busy || !checkStops.length) return;
    const stop = adjacentCheck(direction);
    if (!stop) {
      setCheckCursor(null);
      focusPurchaseField('purchase-review-checklist');
      return;
    }
    setCheckCursor({ id: stop.id, order: checkStops.map(item => item.id) });
    setOffered(current => new Set(current).add(`check:${stop.id}`));
    if (stop.issue.category === 'product') focusRecoveryIssue(stop.issue, focus);
    else {
      const target = purchaseRecoveryTarget(stop.issue, lines.map(line => line.localId));
      const rowId = stop.issue.lineIndex === undefined ? undefined : lines[stop.issue.lineIndex]?.localId;
      const rowTarget = target === 'purchase-line-items' && rowId ? `${rowId}-review` : undefined;
      focus(rowTarget && document.getElementById(rowTarget) ? rowTarget : target && document.getElementById(target) ? target : 'purchase-review-checklist');
    }
  };
  const focusSuggestedFixes = () => {
    setOffered(current => new Set([...current, ...shownFixes.map(fix => `fix:${fix.id}`)]));
    focusPurchaseField('purchase-suggested-fixes-heading');
  };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const direction = event.key === 'j' || event.key === 'J' ? 1 : event.key === 'k' || event.key === 'K' ? -1 : 0;
      const stopField = (event.key === 'Enter' || (event.key === 'Tab' && !event.shiftKey)) && event.target instanceof HTMLLabelElement && !event.target.control?.matches(':disabled') ? event.target.control : null;
      if ((!direction && !stopField) || event.defaultPrevented || event.repeat || event.ctrlKey || event.metaKey || event.altKey || busy) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"], dialog[open]')) return;
      if (stopField) {
        event.preventDefault();
        stopField.focus();
        return;
      }
      if (!direction || (event.target instanceof Element && event.target.closest(TYPING_TARGET)) || !adjacentCheck(direction)) return;
      event.preventDefault();
      navigateCheck(direction, focusPurchaseCheckStop);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });
  const rejectSavedInvoice = async () => {
    if (!activeInvoice?.updatedAt || !access.create || !access.review || busy || draftWriteBlocked) return;
    const reason = await askReason({
      title: activeInvoice.invoiceNumber ? `Reject purchase invoice ${activeInvoice.invoiceNumber}?` : 'Reject this purchase invoice?',
      description: 'No stock will be added. Its original and history will be retained.',
      inputLabel: 'Why is this invoice being rejected?',
      confirmLabel: 'Reject invoice',
      destructive: true,
    });
    if (!reason) return;
    const attempt = captureAttempt();
    setSaving(true);
    try {
      const result = await apiClient.post<PurchaseInvoice>(`/pharmacy/purchase-invoices/${activeInvoice.id}/reject`, { expectedUpdatedAt: activeInvoice.updatedAt, reason: reason.trim() });
      if (!attemptCurrent(attempt)) return;
      if (!isPurchaseReadback(result, activeInvoice.id) || result.status !== 'CANCELLED' || result.stockCommittedAt) throw new Error('Rejection was not confirmed. Reload this invoice.');
      setActiveInvoice(result); setEditingId(null); setError(null); setNotice('Invoice rejected. No stock was added; the original and audit history are retained.');
    } catch (err) { if (attemptCurrent(attempt)) { setError(getErrorMessage(err)); setRevisionConflict('Reload the saved invoice to confirm rejection before continuing.'); } }
    finally { setSaving(false); }
  };

  /**
   * @cc [owner:nareshshah139,label:product] complete-manual-transcription
   * Switching an incomplete reading to manual entry MUST clear extracted values and prior checks,
   * retain originals and any saved invoice identity/revision, and require a new final review.
   */
  const enterCompleteInvoiceManually = async () => {
    if (!access.create || busy || draftWriteBlocked || savedFormLocked) return;
    if (!(await confirm({
      title: 'Discard the OCR reading?',
      description: 'You will type every invoice row from the complete original. The original file and any saved invoice identity will be retained.',
      confirmLabel: 'Enter manually',
      destructive: true,
    }))) return;
    const original = sourceDocument, originals = additionalSourceIds;
    const saved = activeInvoice, id = editingId, revision = draftServerRevision, receipt = workflowReceiptId;
    resetDraft();
    setSourceDocument(original); setAdditionalSourceIds(originals);
    setActiveInvoice(saved); setEditingId(id); setDraftServerRevision(revision); setWorkflowReceiptId(receipt);
    setHeader({ ...defaultHeader(), source: 'MANUAL' });
    setManualEntry(true);
    setNotice('Enter every row from the complete original, including all pages. Final review is required before adding stock.');
  };

  const needsHandoff = !access.read || unknownStockInvoiceId === "unconfirmed-import" || recovery?.kind === 'permission' || recovery?.kind === 'locked' || !access.create || (activeInvoice?.status === 'REVIEWED' ? !access.commit : !access.review);
  const productHandoff = !access.editProduct && catalogueBlockers.some(row => row.resolution.state === 'incomplete');
  const panelEligible = !showIntakeHome && !!(recovery || comparison || pendingMismatch || unknownStockInvoiceId || sourceDocument || (activeInvoice && !stockAdded) || (needsHandoff && !!error) || productHandoff);
  const panelHasMessage = !!(recovery || comparison || pendingMismatch || unknownStockInvoiceId || (needsHandoff && !!error) || productHandoff || rejectedImportId
    || (historicalStockHold && !stockAdded && !stockStatusUnknown) || recoveryIssues.length > 0);
  const fallbackActions = !panelEligible ? [] : [
    catalogueIssue && !stockAdded && !stockStatusUnknown && !savedFormLocked && access.create && <Button key="fix-products" variant="outline" onClick={openProductRecovery} disabled={busy || draftWriteBlocked}>Fix products on this invoice</Button>,
    (needsHandoff || productHandoff || (recovery && (recovery.kind === 'duplicate' || recovery.kind === 'receipt') && !recovery.existingInvoiceId)) && <Button key="handoff" variant="outline" onClick={copyHandoff}>Copy handoff details</Button>,
    activeInvoice && !['STOCK_COMMITTED', 'CANCELLED'].includes(activeInvoice.status) && !activeInvoice.stockCommittedAt && access.create && access.review && !draftWriteBlocked && <Button key="reject-invoice" variant="outline" disabled={busy} onClick={rejectSavedInvoice}>Reject invoice</Button>,
    !unknownStockInvoiceId && sourceDocument && !stockAdded && !savedFormLocked && access.create && <Button key="enter-manually" variant="outline" disabled={busy || draftWriteBlocked} onClick={enterCompleteInvoiceManually}>Enter complete invoice manually</Button>,
    !unknownStockInvoiceId && sourceDocument && !stockAdded && !savedFormLocked && access.create && !activeInvoice && <Button key="reject-upload" variant="outline" disabled={busy || draftWriteBlocked} onClick={async () => { if (await confirm({ title: `Reject the upload ${sourceDocument.fileName}?`, description: 'No stock will be added. Its archived original will be retained.', confirmLabel: 'Reject upload', destructive: true })) { resetDraft(); setShowIntakeHome(true); setNotice('Upload rejected. No stock was added; the original remains in Saved uploads.'); } }}>Reject this upload</Button>,
  ].filter(Boolean);
  const heldFallbackActions = panelHasMessage ? [] : fallbackActions;
  const recoveryPanel = panelEligible && panelHasMessage && (
    <section id="purchase-recovery-panel" aria-labelledby="purchase-recovery-title" className="space-y-4 rounded-md border p-4">
      <h3 id="purchase-recovery-title" className="font-semibold">Finish this purchase</h3>
      {recovery && <p className="text-sm">{recovery.message}</p>}
      {access.read && recovery && (recovery.kind === 'duplicate' || recovery.kind === 'receipt') && recovery.existingInvoice && !comparison && (
        <div className="space-y-1 rounded-md bg-muted p-3 text-sm" aria-label="Existing invoice details">
          <p className="font-medium">Existing invoice: {recovery.existingInvoice.invoiceNumber}</p>
          <p>{recovery.existingInvoice.distributorName}</p>
          <p>Status: {purchaseInvoiceStatusLabel(recovery.existingInvoice)}</p>
        </div>
      )}
      {recovery?.reference && <p className="break-all text-sm">Reference: {recovery.reference}</p>}
      {rejectedImportId && <div className="space-y-2" role="region" aria-label="Rejected uncertain import">
        <p>Further intake rejected. Historical stock remains unverified; this does not mean no stock was posted.</p>
        <p className="break-all text-sm">Recovery reference: {rejectedImportId}</p>
        {sourceDocument && access.read && <OriginalDocumentLink document={sourceDocument} />}
        <a className="text-primary underline" href="/dashboard/inventory?area=stock&view=COUNT">Reconcile physical inventory in Stock counts</a>
        <p className="text-sm">Keep this invoice out of new intake. Verify physical quantities and product identities, then record an independent checkpoint. Supplier accounting remains separate.</p>
      </div>}
      {historicalStockHold && !stockAdded && !stockStatusUnknown && <section className="space-y-2" aria-label="Historical stock recovery">
        <p>This invoice may already be included in opening stock. Its historical stock outcome needs verification; do not add it as a new receipt.</p>
        <p className="text-sm">Ask an inventory administrator to compare this bill with opening-stock records and verify a physical count in Stock counts. Supplier accounting remains separate.</p>
        <p className="break-all text-sm">Invoice reference: {activeInvoice?.invoiceNumber || activeInvoice?.id}</p>
        <div className="flex flex-wrap gap-2">
          <a className="text-primary underline" href="/dashboard/inventory?area=stock&view=COUNT">Open Stock counts</a>
          <Button variant="outline" onClick={copyHandoff}>Copy historical stock handoff</Button>
        </div>
      </section>}
      {unknownStockInvoiceId && !rejectedImportId && !stockInFlight && <div className="space-y-2">
        <p role="status">Stock status unknown. Check the saved purchase before trying another stock operation.</p>
        {sourceDocument && access.read && <OriginalDocumentLink document={sourceDocument} />}
        {access.create && access.read && access.review && <Button variant="outline" disabled={resolvingImport || extracting} onClick={recoverUnlinkedImport}>Recover legacy or missing invoice</Button>}
        {!(access.create && access.read && access.review) && <p>An authorized colleague with purchase read, create and review access can recover this legacy or missing invoice.</p>}
        {importAttemptId && access.create && <Button variant="outline" disabled={resolvingImport || extracting} onClick={resolveInterruptedImport}>{resolvingImport ? 'Resolving import…' : 'Resolve interrupted import'}</Button>}
        {unknownStockInvoiceId !== "unconfirmed-import" && access.read && <Button variant="outline" disabled={busy} onClick={() => refreshStockStatus(unknownStockInvoiceId)}>Check saved status</Button>}
      </div>}
      {recovery && (recovery.kind === 'duplicate' || recovery.kind === 'receipt') && !comparison && !unknownStockInvoiceId && (
        !(recovery.existingInvoiceId && access.read) && <p className="text-sm">An authorized colleague must locate the existing invoice. Your attempted entry is kept here.</p>
      )}
      {recovery?.kind === 'stale' && !comparison && !unknownStockInvoiceId && <Button variant="outline" disabled={busy || !access.read} onClick={reloadSavedInvoice}>Compare with saved version</Button>}
      {comparison && !unknownStockInvoiceId && <div className="space-y-3" aria-label="Compare with saved invoice">
        {comparison.saved.status === 'REVIEWED' && <label className="block text-sm">Reason to reopen saved review<Input data-purchase-local-controls value={reopenReason} onChange={event => setReopenReason(event.target.value)} disabled={busy} /></label>}
        <h4 className="font-semibold">Compare with saved invoice</h4>
        <p className="text-sm">Your attempted entry is unchanged. Applying corrections keeps the saved invoice number, supplier identity, original documents and inward receipt link. Saved invoice {comparison.saved.invoiceNumber} is {purchaseInvoiceStatusLabel(comparison.saved).toLowerCase()}.</p>
        {comparison.saved.workflowReceiptId && <p className="text-sm">This bill belongs to an inward receipt. Its receipt link stays with this saved bill and stock must not be received again.</p>}
        <p className="text-sm">This loads your corrections for review. Save draft to keep them. Stock is unchanged.</p>
        {comparisonDifferences.length ? <ul className="space-y-2 text-sm">{comparisonDifferences.map((difference, index) => <li key={index} className="grid gap-1 rounded-md border p-2 sm:grid-cols-3"><strong>{difference.label}</strong><span className="break-words">Your entry: {difference.local}</span><span className="break-words">Saved: {difference.saved}</span></li>)}</ul> : <p className="text-sm">The editable values match.</p>}
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" disabled={busy} onClick={() => adoptComparison(false)}>Use saved values</Button>
          {access.create && canCorrectPurchase(comparison.saved) && <Button disabled={busy} onClick={() => adoptComparison(true)}>Apply my corrections to this invoice</Button>}
          {access.create && access.review && access.reopenReview && comparison.saved.status === 'REVIEWED' && !comparison.saved.stockCommittedAt && <Button disabled={busy || !reopenReason.trim()} onClick={() => adoptComparison(true)}>Reopen review and apply my corrections</Button>}
          <Button variant="ghost" disabled={busy} onClick={() => setComparison(null)}>Keep my attempted entry</Button>
        </div>
        {!canCorrectPurchase(comparison.saved) && <p className="text-sm">Reviewed invoices must be reopened before corrections. Posted or cancelled invoices cannot be edited here.</p>}
      </div>}
      {pendingMismatch && !unknownStockInvoiceId && <div className="space-y-3" role="region" aria-label="Compare products">
        <h4 className="font-semibold">These look like different products</h4>
        {pendingMismatch.reference && <p className="break-all text-sm">Reference: {pendingMismatch.reference}</p>}
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="rounded-md border p-3"><strong>Invoice product</strong><p>{pendingMismatch.line.productName}</p><p>Pack: {pendingMismatch.line.packSize} · {pendingMismatch.line.packUnitType}</p><p>Kind: {pendingMismatch.line.productKind || 'Not recorded'}</p><p>Manufacturer: {pendingMismatch.line.manufacturer || 'Not recorded'}</p></div>
          <div className="rounded-md border p-3"><strong>Saved product</strong><p>{pendingMismatch.candidate.drug.name}</p><p>Pack: {pendingMismatch.candidate.drug.packSizeLabel || 'Not recorded'}</p><p>Kind: {pendingMismatch.candidate.drug.productKind || pendingMismatch.candidate.drug.type || 'Not recorded'}</p><p>Manufacturer: {pendingMismatch.candidate.drug.manufacturerName || 'Not recorded'}</p><p>Composition: {pendingMismatch.candidate.drug.composition1 || 'Not recorded'}</p><p>Strength: {pendingMismatch.candidate.drug.strength || 'Not recorded'}</p><p>Form: {pendingMismatch.candidate.drug.dosageForm || 'Not recorded'}</p></div>
        </div>
        <ul className="list-disc pl-5 text-sm">{pendingMismatch.mismatches.map(message => <li key={message}>{message}</li>)}</ul>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" disabled={busy} onClick={() => { setPendingMismatch(null); focusProductMatching(); }}>Choose another product</Button>
          <Button variant="outline" disabled={busy} onClick={() => { const id = pendingMismatch.line.localId; setPendingMismatch(null); focusPurchaseField(`${id}-product`); }}>Correct invoice details</Button>
          <Button variant="ghost" disabled={busy || !access.create} onClick={() => confirmMasterLine(pendingMismatch.match, 'MATCH_EXISTING', pendingMismatch.candidate, undefined, pendingMismatch.attempt)}>Confirm this match</Button>
        </div>
        <p className="text-sm text-muted-foreground">Confirm only after checking both products and pack details against the original invoice.</p>
      </div>}
      {!comparison && !pendingMismatch && !unknownStockInvoiceId && recoveryIssues.length > 0 && <ul className="space-y-2">{recoveryIssues.map(issue => <li key={issue.key} className="space-y-1 text-sm">{recovery && <><p>{issue.message}</p><p className="text-muted-foreground">{issue.help}</p></>}{issue.category !== 'historical' && purchaseRecoveryTarget(issue, lines.map(line => line.localId)) && access.create && !savedFormLocked && <Button size="sm" variant="outline" disabled={busy} onClick={() => focusRecoveryIssue(issue)}>Correct {issue.lineIndex === undefined ? issue.label : `line ${issue.lineIndex + 1} ${issue.label}`}</Button>}</li>)}</ul>}
      {fallbackActions.length > 0 && <div className="flex flex-wrap gap-2">{fallbackActions}</div>}
    </section>
  );

  const invalidReviewValues = [...validateDraft(header, lines), ...reportedAmountErrors(originalAmounts), ...draftWarnings(lines), ...missingStockFields];
  const hardOcrFlags = [
    ...confirmPurchaseChecks(currentHeaderFlags, reviewHeader, checkedOcr.header).flags,
    ...lines.flatMap((line, index) => confirmPurchaseChecks(currentLineFlags[index], line, checkedOcr[line.localId], index).flags),
  ].filter(flag => !(purchaseReviewIssue(flag).category === 'totals' && /^(?:(?:AUTO|OCR):\s*)*(?:uncertain|independent_read_disagrees)[_-]/i.test(flag)));
  const confirmLabel = access.commit ? postingLabel : "Confirm reviewed values & mark reviewed";
  const postingBlocker = stockStatusUnknown
    ? "Refresh stock status before continuing."
    : draftWriteBlocked
      ? "Reload the saved invoice to resolve the revision conflict before posting."
      : historicalStockHold
        ? "An inventory administrator must check this bill against opening stock before posting."
        : !access.review || !access.create
          ? "Confirming this invoice requires create and review permissions."
          : !catalogueReady
            ? !access.editProduct && catalogueBlockers.length > 0 && catalogueBlockers.every(row => row.resolution.state === 'incomplete')
              ? catalogueBlockers.every(row => row.resolution.state === 'incomplete' && choosesKindOnly(row.resolution.product))
                ? "Choose the product kind of the saved product before stock can be added. If it is a medicine, a colleague who can edit products must add its missing details."
                : "A colleague with product-edit permission must finish the saved product details before stock can be added."
              : "Resolve the product checks before adding stock."
            : invalidReviewValues.length > 0
              ? invalidReviewValues[0]
              : hardOcrFlags.length > 0
                ? "Resolve the upload or unsupported invoice checks. Correct the source and scan again, or enter the complete invoice manually."
                : !reviewDate
                ? "Enter the goods received date before adding stock."
                : null;
  const batchBasis = JSON.stringify([editorGeneration.current, editingId, draftServerRevision, header, lines, originalAmounts]);
  const batchDisabled = busy || savedFormLocked || draftWriteBlocked || !access.create;
  const currentSelectedRows = selectedRows.filter(id => lines.some(line => line.localId === id));
  const selectBatchRows = (ids: string[]) => {
    if (batchDisabled) return;
    setSelectedRows(ids);
    if (batchState.kind === 'preview') setBatchState({ kind: 'idle' });
  };
  const applyShared = () => {
    if (batchDisabled || batchState.kind !== 'preview') return;
    try {
      const next = applyPurchaseTerms(lines, batchState.proposal, batchBasis);
      const errors = validateDraft(header, next);
      if (errors.length) { setError(errors.join(' ')); return; }
      invalidatePending();  setManualReviewCandidateId(null);
      setLines(next); setBatchState({ ...batchState, kind: 'applied' });
      setNotice(`Shared terms applied to ${batchState.proposal.selectedIds.length} selected rows. Draft only; stock has not changed.`);
    } catch (error) { setError(getErrorMessage(error)); setBatchState({ kind: 'idle' }); }
  };
  const undoShared = () => {
    if (batchDisabled || batchState.kind !== 'applied' || batchState.invoiceId !== editingId) return;
    const result = undoPurchaseTerms(lines, batchState.proposal);
    invalidatePending();  setManualReviewCandidateId(null);
    setLines(result.rows); setBatchState({ kind: 'idle' });
    setNotice(`${result.reverted} shared values undone. ${result.kept} later corrections kept.`);
  };
  /** Line pieces shared by the card and table views, so both show the same controls under the same ids. */
  const lineGstZeroAsked = (index: number) => currentLineFlags[index].some(flag => /:gst-rate-(?:not-slab|missing)$/.test(purchaseReviewIssue(flag, index).key));
  const lineGstZeroToggle = (line: LineForm, index: number, className = "col-span-2") => lineGstZeroAsked(index) && (
  <label className={`${className} flex min-h-8 items-center gap-2 text-sm`}>
    <input type="checkbox" aria-label={`Line ${index + 1}: this product is 0% GST`} checked={line.gstZeroConfirmed === "yes"} disabled={savedFormLocked || editsLocked}
      onChange={event => updateLine(line.localId, "gstZeroConfirmed", event.target.checked ? "yes" : "")} />
    This product is 0% GST
  </label>
);
  const lineOtherDetailsAsked = (line: LineForm, index: number) => currentLineFlags[index].some(flag => ['manufacturer','hsnCode','oldMrp','specialDiscountPercent','schemeAmount'].includes(purchaseReviewIssue(flag, index).field || '')) || !line.hsnCode.trim() || validationErrors.some(message => message.startsWith(`Line ${index + 1}`));
  const linePendingLearned = (line: LineForm) => readLearnedCorrections(line.learnedCorrections).filter(correction => !covered.learned.has(`${line.localId}:${correction.field}`));
  const lineBatchSelect = (line: LineForm, index: number) => <input data-purchase-local-controls type="checkbox" aria-label={`Select line ${index + 1} for shared terms`} disabled={batchDisabled} checked={selectedRows.includes(line.localId)} onChange={event => selectBatchRows(event.target.checked ? [...currentSelectedRows, line.localId] : currentSelectedRows.filter(id => id !== line.localId))} />;
  const lineNotes = (line: LineForm, index: number) => <>
                                <AgreedTermHint term={agreedTerms.termFor(index)} line={line} />
                                <PurchaseLearnedChips corrections={linePendingLearned(line)} label={`Line ${index + 1} learned corrections`} disabled={savedFormLocked || busy} onUndo={correction => undoLineLearning(line.localId, correction)} />
  </>;
  const lineOtherDetails = (line: LineForm, index: number) => {
    const amounts = calculateLine(line);
    return (
                                <details className="border-t pt-2" open={lineOtherDetailsAsked(line, index) || undefined}>
                                  <summary className="cursor-pointer py-1 text-sm font-medium">Other commercial details</summary>
                                  <div className="mt-2 grid grid-cols-2 gap-3 xl:grid-cols-4">
<Field id={`${line.localId}-manufacturer`} label="Manufacturer (optional)" value={line.manufacturer} onChange={event => updateLine(line.localId, "manufacturer", event.target.value)} />
<Field id={`${line.localId}-hsn`} label="HSN" value={line.hsnCode} onChange={event => updateLine(line.localId, "hsnCode", event.target.value)} />
<Field id={`${line.localId}-old-mrp`} label="Old MRP" value={line.oldMrp} type="number" min="0" step="0.01" onChange={event => updateLine(line.localId, "oldMrp", event.target.value)} />
<Field id={`${line.localId}-special-discount`} label="Special %" value={line.specialDiscountPercent} type="number" min="0" step="0.01" onChange={event => updateLine(line.localId, "specialDiscountPercent", event.target.value)} />
<Field id={`${line.localId}-scheme`} label="Scheme amount (₹)" value={line.schemeAmount} type="number" min="0" step="0.01" onChange={event => updateLine(line.localId, "schemeAmount", event.target.value)} />
                                    <Field id={`${line.localId}-confidence`} label="OCR Confidence" type="number" value={line.ocrConfidence} readOnly placeholder="Manual entry" />
                                    <ReadOnlyAmount label="Taxable" value={amounts.taxable} />
                                    <ReadOnlyAmount label="GST" value={amounts.gst} />
                                    <ReadOnlyAmount label="Effective Cost" value={numeric(line.quantityPurchased) + numeric(line.freeQuantity) > 0 ? money(amounts.taxable / (numeric(line.quantityPurchased) + numeric(line.freeQuantity))) : 0} />
                                  </div>
                                  <ReportedAmountsEditor id={`${line.localId}-reported`} values={Array.isArray(originalAmounts?.items) ? originalAmounts.items[index] : null} labels={reportedLineAmounts} disabled={savedFormLocked || editsLocked} onChange={(key, value) => updateReportedAmount(key, value, index)} />
                                  {currentLineFlags[index].length > 0 && <details className="mt-2"><summary className="cursor-pointer text-sm">Advanced line OCR flags</summary><Label htmlFor={`${line.localId}-ocr-flags`}>OCR Flags</Label><Input id={`${line.localId}-ocr-flags`} value={currentLineFlags[index].join(', ')} onChange={event => updateLine(line.localId, 'ocrFlags', event.target.value)} /></details>}
                                  <Button type="button" variant="outline" size="sm" className="mt-3" onClick={() => removeLine(line.localId)} disabled={lines.length === 1} aria-label={`Remove line ${index + 1}`}><Trash2 className="h-4 w-4" />Remove line</Button>
                                </details>
    );
  };
  /** In the table, a line's extra row opens by itself when something in it needs staff. */
  const lineDetailsAsked = (line: LineForm, index: number) =>
    lineGstZeroAsked(index) || lineOtherDetailsAsked(line, index) || linePendingLearned(line).length > 0 || !!agreedTerms.termFor(index);
  const lineDetailsShown = (line: LineForm, index: number) => detailsOpen[line.localId] ?? lineDetailsAsked(line, index);
  const setLineDetails = (localId: string, open: boolean) => setDetailsOpen(rows => rows[localId] === open ? rows : { ...rows, [localId]: open });
  const tableTotals = lines.reduce((sum, line) => ({
    paid: sum.paid + numeric(line.quantityPurchased),
    free: sum.free + numeric(line.freeQuantity),
    total: sum.total + calculateLine(line).total,
  }), { paid: 0, free: 0, total: 0 });
  const numberCell = (line: LineForm, index: number, field: keyof LineForm, suffix: string, label: string, step: string) => (
    <TableCell className="p-1 align-top">
      <LineCell id={`${line.localId}-${suffix}`} label={`Line ${index + 1} ${label}`} value={line[field] as string} type="number" min="0" step={step}
        className="text-right" onChange={event => updateLine(line.localId, field, event.target.value)} />
    </TableCell>
  );
  const lineTable = (
    <Table data-own-cell-spacing aria-label="Products on this bill" className="table-fixed" style={{ width: `${LINE_TABLE_WIDTH}rem` }}>
      <colgroup>{LINE_TABLE_COLUMNS.map(column => <col key={column.key} style={{ width: `${column.width}rem` }} />)}</colgroup>
      <TableHeader>
        <TableRow>
          {LINE_TABLE_COLUMNS.map(column => (
            <TableHead key={column.key} className={`px-1.5 ${column.numeric ? "text-right" : ""} ${lineTablePin(column.key, "bg-muted", "z-20")}`}>
              {column.key === "more" ? <span className="sr-only">More details</span> : column.label}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {lines.map((line, index) => {
          const amounts = calculateLine(line);
          const checksLeft = flagGroupsLeft(currentLineFlags[index], line.localId, index);
          const needsYou = lineNeedsYou(line, index);
          const detailsShown = lineDetailsShown(line, index);
          const detailsId = `${line.localId}-details`;
          const pin = (key: LineTableColumn) => lineTablePin(key, "bg-background", "z-[1]");
          return (
            <Fragment key={line.localId}>
              <TableRow id={`${line.localId}-review`} tabIndex={-1} aria-label={`Product line ${index + 1}`} className="hover:bg-transparent">
                <TableCell className={`p-1 align-top ${pin("number")} ${needsYou ? "border-l-4 border-l-warning" : "border-l-4 border-l-background"}`}>
                  <span className="flex min-h-8 items-center gap-1.5 pl-1 font-medium">
                    {batchOpen && lineBatchSelect(line, index)}
                    {index + 1}
                  </span>
                </TableCell>
                <TableCell className={`p-1 align-top ${pin("product")}`}>
                  <LineCell id={`${line.localId}-product`} label={`Line ${index + 1} product`} value={line.productName} title={line.productName} placeholder="Product name" onChange={event => updateLine(line.localId, "productName", event.target.value)} />
                </TableCell>
                <TableCell className="p-1 align-top">
                  <LineCell id={`${line.localId}-pack-size`} label={`Line ${index + 1} pack size`} value={line.packSize} onChange={event => updateLine(line.localId, "packSize", event.target.value)} />
                </TableCell>
                <TableCell className="p-1 align-top">
                  <LineUnitCell id={`${line.localId}-unit`} label={`Line ${index + 1} stock unit`} value={line.packUnitType} locked={savedFormLocked} onChange={unit => updateLine(line.localId, "packUnitType", unit)} />
                </TableCell>
                <TableCell className="p-1 align-top">
                  <LineCell id={`${line.localId}-batch`} label={`Line ${index + 1} batch`} value={line.batchNumber} title={line.batchNumber} onChange={event => updateLine(line.localId, "batchNumber", event.target.value)} />
                </TableCell>
                <TableCell className="p-1 align-top">
                  <div className="flex items-start gap-1">
                    <LineCell id={`${line.localId}-expiry-month`} label={`Line ${index + 1} expiry month`} cellClassName="w-11 shrink-0" value={line.expiryMonth} type="number" min="1" max="12" placeholder="MM" onChange={event => updateLine(line.localId, "expiryMonth", event.target.value)} />
                    <span aria-hidden="true" className="pt-1.5 text-muted-foreground">/</span>
                    <LineCell id={`${line.localId}-expiry-year`} label={`Line ${index + 1} expiry year`} cellClassName="min-w-0 flex-1" value={line.expiryYear} type="number" min="2020" max="2100" placeholder="YYYY" onChange={event => updateLine(line.localId, "expiryYear", event.target.value)} />
                  </div>
                </TableCell>
                {numberCell(line, index, "quantityPurchased", "qty", "paid quantity", "1")}
                {numberCell(line, index, "freeQuantity", "free-qty", "free quantity", "1")}
                {numberCell(line, index, "purchaseRate", "rate", "rate", "0.01")}
                {numberCell(line, index, "mrp", "mrp", "MRP", "0.01")}
                {numberCell(line, index, "discountPercent", "discount", "discount %", "0.01")}
                {numberCell(line, index, "cgstPercent", "cgst", "CGST %", "0.01")}
                {numberCell(line, index, "sgstPercent", "sgst", "SGST %", "0.01")}
                {numberCell(line, index, "igstPercent", "igst", "IGST %", "0.01")}
                <TableCell className={`p-1 text-right align-top ${pin("total")}`}>
                  <span className="flex min-h-8 items-center justify-end pr-1 font-semibold">{currency.format(amounts.total)}</span>
                </TableCell>
                <TableCell className={`p-1 align-top ${pin("checks")}`}>
                  <span className="flex min-h-8 items-center">
                    {checksLeft > 0
                      ? <span className="font-medium text-destructive">{checksLeft} {checksLeft === 1 ? "check" : "checks"}</span>
                      : <span className="text-muted-foreground">None</span>}
                  </span>
                </TableCell>
                <TableCell className={`p-1 align-top ${pin("more")}`}>
                  <Button type="button" size="icon" variant="ghost" className="h-8 w-8" aria-expanded={detailsShown} aria-controls={detailsId}
                    aria-label={`${detailsShown ? "Hide" : "Show"} more details for line ${index + 1}`}
                    onClick={() => setLineDetails(line.localId, !detailsShown)}>
                    {detailsShown ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                  </Button>
                </TableCell>
              </TableRow>
              <TableRow id={detailsId} hidden={!detailsShown} data-reveal-on-focus onFocus={() => setLineDetails(line.localId, true)} className="bg-muted/30 hover:bg-muted/30">
                <TableCell colSpan={LINE_TABLE_COLUMNS.length} className="p-0">
                  <div className="space-y-3 px-4 py-3 md:sticky md:left-0 md:max-w-4xl">
                    {lineNotes(line, index)}
                    {lineGstZeroToggle(line, index, "")}
                    {lineOtherDetails(line, index)}
                  </div>
                </TableCell>
              </TableRow>
            </Fragment>
          );
        })}
      </TableBody>
      <TableFooter>
        <TableRow>
          <TableCell className={lineTablePin("number", "bg-muted", "z-[1]")} />
          <TableCell className={`font-medium ${lineTablePin("product", "bg-muted", "z-[1]")}`}>{lines.length} {lines.length === 1 ? "product" : "products"}</TableCell>
          <TableCell colSpan={4} />
          <TableCell className="px-2 text-right font-medium">{tableTotals.paid}</TableCell>
          <TableCell className="px-2 text-right font-medium">{tableTotals.free}</TableCell>
          <TableCell colSpan={6} />
          <TableCell className={`px-2 text-right font-semibold ${lineTablePin("total", "bg-muted", "z-[1]")}`}>{currency.format(tableTotals.total)}</TableCell>
          <TableCell className={lineTablePin("checks", "bg-muted", "z-[1]")} />
          <TableCell className={lineTablePin("more", "bg-muted", "z-[1]")} />
        </TableRow>
      </TableFooter>
    </Table>
  );
  const sharedTermsEditor = <details data-purchase-local-controls className="border-y py-2" open={batchOpen} onToggle={event => setBatchOpen(event.currentTarget.open)}>
    <summary className="cursor-pointer py-1 text-sm font-medium">Apply GST or discount to selected rows</summary>
    <div className="space-y-3 py-3">
      <p className="text-sm">Use only when the selected rows have the same GST or discount on the bill. Preview the changes before applying.</p>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" variant="outline" disabled={batchDisabled || currentSelectedRows.length === lines.length} onClick={() => selectBatchRows(lines.map(line => line.localId))}>Select all {lines.length} {lines.length === 1 ? 'row' : 'rows'}</Button>
        <Button type="button" size="sm" variant="ghost" disabled={batchDisabled || !currentSelectedRows.length} onClick={() => selectBatchRows([])}>Clear selection</Button>
        <span className="text-sm text-muted-foreground" role="status" aria-label="Selected rows">{currentSelectedRows.length} of {lines.length} rows selected</span>
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-sm">Change<NativeSelect className="mt-1 block" value={sharedTerms.kind} disabled={batchDisabled} onChange={event => { setSharedTerms(event.target.value === 'gst' ? { kind: 'gst', mode: 'split', rate: '' } : { kind: 'discount', rate: '' }); setBatchState({ kind: 'idle' }); }}><option value="gst">GST</option><option value="discount">Discount</option></NativeSelect></label>
        {sharedTerms.kind === 'gst' && <label className="text-sm">GST mode<NativeSelect className="mt-1 block" value={sharedTerms.mode} disabled={batchDisabled} onChange={event => { setSharedTerms({ ...sharedTerms, mode: event.target.value as 'split' | 'integrated' }); setBatchState({ kind: 'idle' }); }}><option value="split">CGST + SGST</option><option value="integrated">IGST</option></NativeSelect></label>}
        <label className="text-sm">{sharedTerms.kind === 'gst' ? 'Total GST %' : 'Shared discount %'}<Input type="number" min="0" max="100" value={sharedTerms.rate} disabled={batchDisabled} onChange={event => { setSharedTerms({ ...sharedTerms, rate: event.target.value }); setBatchState({ kind: 'idle' }); }} /></label>
        <Button type="button" variant="outline" disabled={batchDisabled || !currentSelectedRows.length} onClick={() => { try { setBatchState({ kind: 'preview', proposal: previewPurchaseTerms(lines, currentSelectedRows, sharedTerms, batchBasis), invoiceId: editingId }); setError(null); } catch (error) { setError(getErrorMessage(error)); } }}>Preview {currentSelectedRows.length} selected rows</Button>
      </div>
      {batchState.kind === 'preview' && <div className="space-y-2" aria-label="Shared terms preview">
        <p className="font-medium">{batchState.proposal.selectedIds.length} selected rows · draft changes only</p>
        <ul className="text-sm">{batchState.proposal.patches.map(patch => <li key={`${patch.localId}-${patch.field}`}>{patch.productName}: {{ cgstPercent: 'CGST', sgstPercent: 'SGST', igstPercent: 'IGST', discountPercent: 'Discount' }[patch.field]} {patch.before || '0'}% → {patch.after}%</li>)}</ul>
        {batchState.proposal.basis !== batchBasis && <p role="alert">The invoice changed. Preview the selected rows again.</p>}
        <Button type="button" disabled={batchDisabled || batchState.proposal.basis !== batchBasis || !batchState.proposal.patches.length} onClick={applyShared}>Apply to {batchState.proposal.selectedIds.length} selected rows</Button>
      </div>}
      {batchState.kind === 'applied' && <Button type="button" variant="outline" disabled={batchDisabled || batchState.invoiceId !== editingId} onClick={undoShared}>Undo shared terms</Button>}
    </div>
  </details>;
  /**
   * @cc [owner:nareshshah139,label:product] purchase-csv-row-notes
   * A CSV import's warnings that are not checks on the bill (a bad date on a later row, which the bill does
   * not read, or a due date on a cash bill) MUST be shown beside the bill it was imported into, row by row, as
   * a note. The note MUST NOT block saving, review or adding stock, and MUST NOT show on any other bill.
   */
  const shownCsvRowNotes = csvRowNotes.sourceId === (sourceDocument?.id ?? null) && !stockAdded ? csvRowNotes.notes : [];
  const step = nextStep({
    fixes: shownFixes.length, picked: appliedFixes(shownFixes, fixPicks).length, fixesSeen: shownFixes.every(fix => offered.has(`fix:${fix.id}`)),
    checks: checkStops.length, checksAhead: checkStops.some(stop => !offered.has(`check:${stop.id}`)), finalLabel: confirmLabel,
  });
  const [settled, setSettled] = useState({ kind: step.kind, locked: false });
  if (settled.kind !== step.kind) setSettled({ kind: step.kind, locked: true });
  useEffect(() => {
    if (!settled.locked) return;
    const timer = setTimeout(() => setSettled(current => ({ ...current, locked: false })), STEP_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [settled]);
  const stepSettling = settled.locked;
  const runStep = () => {
    if (stepSettling) return;
    if (step.kind === 'apply-fixes') void applySuggestedFixes(shownFixes);
    else if (step.kind === 'go-to-fixes') focusSuggestedFixes();
    else if (step.kind === 'next-check') navigateCheck(1);
    else void saveAndPostInvoice(access.commit);
  };
  const actionsShown = (!showIntakeHome || !activeInvoice) && (hasDraftContent || manualEntry);
  const importInterrupted = !!(importAttemptId || recoveryAttemptId || unknownStockInvoiceId || rejectedImportId);
  const recoverButtonInline = importInterrupted || !actionsShown;
  const recoverImportButton = <Button key="recover-import" type="button" variant="outline" disabled={resolvingImport} onClick={() => {
    setDelegatedRecovery(current => ({ ...current, attemptId: importAttemptId || current.attemptId,
      originalActorId: current.originalActorId || (!recoveryAttemptId && importAttemptId ? user?.id || '' : ''),
      invoiceId: unknownStockInvoiceId && unknownStockInvoiceId !== 'unconfirmed-import' ? unknownStockInvoiceId : current.invoiceId }));
    setShowDelegatedRecovery(true);
    if (!recoverButtonInline) focusActionFeedback();
  }}>Recover interrupted import</Button>;
  const processOption = access.automate && !stockAdded && !savedFormLocked && !duplicateRefusal && (!activeInvoice || editingSelectedInvoice);
  const moreOptionsHeld = [...heldFallbackActions, ...(!recoverButtonInline && !showDelegatedRecovery ? [recoverImportButton] : [])];
  /**
   * @cc [owner:nareshshah139,label:product] purchase-primary-names-next-step
   * While a bill is edited the actions bar MUST stay in reach. Its main button MUST name and perform the
   * next step: apply picked fixes, go to suggested fixes, go to the next check, then the existing final
   * action. Only the final action may save for review or post. One activation MUST NOT run two steps,
   * and a press on the bar straight after a step changes MUST NOT take focus from where that step put it.
   * J and K MUST only move between checks, and never inside an editable field.
   * Under 640 px wide it MUST stay near 120 px tall: guidance on one line whose blocker text may truncate but whose
   * Review checks link never does, the check count and
   * arrows beside a full-width main button, the last field still scrollable clear of it.
   */
  const invoiceActions = (
    <section aria-label="Invoice actions" className="sticky bottom-0 z-20 space-y-2 border-t bg-background py-1 sm:py-3" onMouseDown={event => { if (stepSettling) event.preventDefault(); }}>
      {duplicateRefusal && <div role="alert" className="flex flex-wrap items-center gap-2">
        <ReviewStatus tone="error">Nothing added</ReviewStatus>
        <span className="text-sm">{duplicateRefusal.existingInvoice ? `Already on ${duplicateRefusal.existingInvoice.invoiceNumber} · ${purchaseInvoiceStatusLabel(duplicateRefusal.existingInvoice)}` : 'Already on a saved invoice'}</span>
      </div>}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 max-sm:gap-x-2 max-sm:gap-y-0.5">
        <div className="min-w-0 flex-1 basis-24 space-y-1 empty:hidden max-sm:contents sm:basis-48">
          {!duplicateRefusal && !stockAdded && !stockStatusUnknown && activeInvoice?.status !== 'CANCELLED' && <p id="purchase-posting-guidance" className="text-sm empty:hidden max-sm:order-1 max-sm:flex max-sm:min-w-0 max-sm:basis-full max-sm:gap-1 max-sm:text-xs max-sm:leading-tight">{editingChecks && postingBlocker ? <><span className="max-sm:min-w-0 max-sm:truncate">{postingBlocker}</span>{!checkStops.length && !shownFixes.length && <> <a className="underline underline-offset-4 max-sm:shrink-0" href="#purchase-review-checklist" onClick={event => { event.preventDefault(); focusPurchaseField('purchase-review-checklist'); }}>Review checks</a></>}</> : <>{!access.commit ? 'Saves review; stock stays unchanged.' : linkedReceipt ? 'Posts bill; no stock added again.' : ''}</>}</p>}
          {checkStops.length > 0 && <nav aria-label="Invoice checks" className="flex items-center gap-x-1 max-sm:order-2 sm:flex-wrap sm:gap-x-2 sm:gap-y-1">
            <span className="mr-auto min-w-0 text-sm text-muted-foreground max-sm:sr-only" aria-live="polite">{!activeCheck ? checksLeftLabel(checkStops.length) : `Check ${activeCheckIndex + 1} of ${checkStops.length} · ${activeCheck.lineIndex === undefined ? '' : `Line ${activeCheck.lineIndex + 1} `}${activeCheck.label}`}</span>
            {activeCheck && <span aria-hidden="true" className="text-xs tabular-nums text-muted-foreground sm:hidden">{activeCheckIndex + 1}/{checkStops.length}</span>}
            <Button type="button" size="sm" variant="ghost" aria-label="Previous check" aria-keyshortcuts="K" className="max-sm:size-8 max-sm:px-0" disabled={busy || !adjacentCheck(-1)} onClick={() => navigateCheck(-1)}><ChevronLeft aria-hidden="true" className="sm:hidden" /><span className="max-sm:sr-only">Previous</span></Button>
            {step.kind !== 'next-check' && <Button type="button" size="sm" variant="outline" className="max-sm:size-8 max-sm:px-0" disabled={busy} onClick={() => navigateCheck(1)}>{adjacentCheck(1) ? <><ChevronRight aria-hidden="true" className="sm:hidden" /><span className="max-sm:sr-only">Next check</span></> : <><ChevronUp aria-hidden="true" className="sm:hidden" /><span className="max-sm:sr-only">Back to review</span></>}</Button>}
          </nav>}
        </div>
        <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-2 empty:hidden max-sm:order-3 max-sm:flex-1">
          {stockStatusUnknown ? (
            <Button variant="outline" onClick={() => unknownStockInvoiceId && refreshStockStatus(unknownStockInvoiceId)} disabled={busy}>Refresh stock status</Button>
          ) : duplicateRefusal ? (
            duplicateRefusal.existingInvoiceId && access.read && !comparison && <Button disabled={busy} onClick={() => compareSavedInvoice(duplicateRefusal.existingInvoiceId!, 'duplicate')}>Open existing invoice</Button>
          ) : stockAdded || activeInvoice?.status === "CANCELLED" ? null : activeInvoice?.status === "REVIEWED" ? (
            <>
              <Button onClick={() => saveAndPostInvoice()} disabled={!canCommit || busy}>
                {committing && <Spinner className="h-4 w-4 " />}
                {activeInvoice.workflowReceiptId ? "Post bill" : "Add stock"}
              </Button>
              {canReopenReview && <><label className="text-sm">Reason to reopen review<Input data-purchase-local-controls aria-label="Reason to reopen review" value={reopenReason} onChange={event => setReopenReason(event.target.value)} disabled={busy} /></label><Button variant="outline" onClick={reopenReviewedInvoice} disabled={busy || !reopenReason.trim()}>{reopeningReview ? "Reopening review…" : "Reopen review and fix products"}</Button></>}
            </>
          ) : canReview && !access.commit && !access.create ? (
            <Button onClick={reviewInvoice} disabled={busy}>Mark Reviewed</Button>
          ) : !activeInvoice || editingSelectedInvoice ? (
            <>
              <span className="sr-only" role="status">{step.label}</span>
              <Button key={step.kind} data-purchase-next-step={step.kind} className="h-auto min-h-10 max-w-full whitespace-normal text-left aria-disabled:opacity-50 max-sm:flex-1 max-sm:py-1"
                onClick={runStep} disabled={busy || (step.kind === 'final' && !!postingBlocker)} aria-disabled={stepSettling || undefined}
                aria-busy={step.kind === 'final' ? busy : undefined} aria-label={step.kind === 'final' ? confirmLabel : undefined}
                aria-describedby={step.kind === 'final' ? 'purchase-posting-guidance' : undefined} aria-keyshortcuts={step.kind === 'next-check' ? 'J' : undefined}>
                {busy && step.kind === 'final' && <Spinner className="h-4 w-4 " />}
                {step.label}
              </Button>
            </>
          ) : (
            <Button disabled={!access.create || busy} onClick={() => editSavedDraft(activeInvoice)}>Review issues</Button>
          )}
        </div>
        <div className="flex basis-full flex-wrap items-center gap-2 empty:hidden max-sm:order-4 max-sm:gap-x-3 sm:contents">
          {!stockAdded && !savedFormLocked && !duplicateRefusal && (!activeInvoice || editingSelectedInvoice) && (
            <Button variant="outline" className="max-sm:py-1" disabled={editsLocked || draftWriteBlocked} onClick={() => {
              const errors = [...validateDraft(header, lines), ...reportedAmountErrors(originalAmounts)];
              setValidationErrors(errors);
              return errors.length ? saveIncompleteDraft() : saveDraft();
            }}>Save draft</Button>
          )}
          {(processOption || moreOptionsHeld.length > 0) && <details className="relative text-sm">
            <summary className="cursor-pointer py-2 max-sm:py-1">More options</summary>
            <div className="absolute bottom-full left-0 z-10 w-72 space-y-2 rounded-md border bg-background p-3">
              {processOption && <>
                <p className="text-muted-foreground">Automatic processing saves corrections and adds stock if every check passes.</p>
                <Button variant="outline" disabled={busy || draftWriteBlocked} onClick={processSavedInvoice}>{saving ? "Saving…" : processing ? "Checking invoice…" : "Save & Process"}</Button>
              </>}
              {moreOptionsHeld.length > 0 && <div className="flex flex-col items-start gap-2">{moreOptionsHeld}</div>}
            </div>
          </details>}
        </div>
      </div>
    </section>
  );

  const recentInvoices = (
    <details className="rounded-lg border p-4" open={showIntakeHome}>
      <summary className="cursor-pointer text-sm font-medium">
        Recent invoices ({recent.length})
      </summary>
      <div className="py-3">
        <div className="flex items-center justify-between gap-3">
          <div>
            <CardDescription>Latest branch purchase invoices</CardDescription>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={loadRecent}
            disabled={loadingList}
            aria-label="Refresh purchase invoices"
          >
            {loadingList ? <Spinner className="h-4 w-4" /> : <RefreshCw className="h-4 w-4" />}
          </Button>
        </div>
      </div>
      <div>
        <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-3">
          {recent.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No purchase invoices found
            </p>
          ) : (
            recent.map((invoice) => (
              <button
                type="button"
                key={invoice.id}
                disabled={busy}
                onClick={() => {
                  if (activeInvoice?.id === invoice.id) {
                    navigateIntake(false);
                    return;
                  }
                  if (onInvoice) onInvoice(invoice.id);
                  else {
                    editSavedDraft(invoice);
                    navigateIntake(false);
                  }
                }}
                className={`min-w-0 w-full rounded-md border p-3 text-left transition-colors ${
                  activeInvoice?.id === invoice.id
                    ? "border-primary bg-primary/5"
                    : "hover:bg-muted"
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">
                      {invoice.invoiceNumber}
                    </p>
                    <p className="break-words text-xs text-muted-foreground">
                      {invoice.distributorName}
                    </p>
                  </div>
                  <ReviewStatus tone={purchaseInvoiceReviewTone(invoice)}>{purchaseInvoiceStatusLabel(invoice)}</ReviewStatus>
                </div>
                <div className="mt-2 flex items-center justify-between text-xs text-muted-foreground">
                  <span>{displayUtcDate(invoice.invoiceDate, "-")}</span>
                  <span>{currency.format(invoice.netPayable || 0)}</span>
                </div>
              </button>
            ))
          )}
        </div>
      </div>
    </details>
  );

  return (
    <PurchaseFieldReviewContext.Provider value={fieldTones}>
    <PurchaseSourceContext.Provider
      value={{
        enabled: showSourcePreview,
        documentId: previewDocument?.id,
        targets: sourceTargets,
        fieldIds: sourceTargets.map((target) => target.id),
        selectedId: selectedSourceId,
        select: (id) => selectSource(id),
      }}
    >
      {confirmDialog}
      {reasonDialog}
      <div
        onChangeCapture={event => {
          const target = event.target as HTMLElement;
          if (target.closest('[data-purchase-local-controls]')) return;
          if (target.closest('[data-purchase-catalogue-editor]')) {  return; }
          invalidatePending();
        }}
        onFocusCapture={(event) => {
          const id = (event.target as HTMLElement).id;
          if (sourceTargets.some((target) => target.id === id))
            setSelectedSourceId(id);
        }}
        ref={workbenchRef}
        className="space-y-5 [&_[id]]:scroll-mt-40 [&_[id]]:scroll-mb-48 md:[&_[id]]:scroll-mt-24 md:[&_[id]]:scroll-mb-32 [&_input]:min-w-0 [&_[data-slot=card]]:shadow-none"
        onClick={(event) => {
          const link = (event.target as HTMLElement).closest('a[href^="#"]');
          const target =
            link &&
            document.getElementById(link.getAttribute("href")!.slice(1));
          for (let element = target; element; element = element.parentElement) {
            if (element instanceof HTMLDetailsElement) element.open = true;
          }
          if (target?.id === "purchase-totals")
            target.querySelectorAll("details").forEach((details) => {
              details.open = true;
            });
        }}
      >
        {workflowReceiptId && (
          <p className="rounded-md border p-3 text-sm">
            Linked inward receipt: {workflowReceiptId}. Stock quantities are
            verified against that receipt before the bill is posted.
          </p>
        )}
        {activeInvoice && editingSelectedInvoice && !savedFormLocked && access.create && (
          <details open={linkedReceipt || undefined} className="space-y-2 rounded-md border p-3 text-sm">
            <summary className="cursor-pointer font-medium">{linkedReceipt ? "Correct the earlier stock receipt" : "Link stock received earlier"}</summary>
            <p>Choose the posted receipt for these goods. Removing a receipt link will make this bill add stock when posted.</p>
            <div className="flex flex-wrap items-end gap-2">
              <label>Receipt reference
                <input data-purchase-local-controls className="ml-2 rounded-md border p-2" value={receiptSearch} onChange={e => setReceiptSearch(e.target.value)} />
              </label>
              <Button type="button" variant="outline" disabled={busy} onClick={async () => {
                try {
                  const result = await apiClient.get<any>(`/inventory/workspace/documents?kind=INWARD_CHALLAN&status=POSTED&limit=100&search=${encodeURIComponent(receiptSearch)}`);
                  setReceiptOptions(result.rows || []);
                  if (!result.rows?.length) setNotice("No matching posted receipts. Check the reference and your receipt access.");
                } catch (err) { setError(getErrorMessage(err)); }
              }}>Find posted receipts</Button>
              {!!receiptOptions.length && <label>Posted receipt
                <NativeSelect className="ml-2" value={workflowReceiptId} disabled={busy} onChange={e => {
                  setWorkflowReceiptId(e.target.value);
                }}>
                  <option value="" disabled>Select the receipt for these goods</option>
                  {!receiptOptions.some(r => r.id === workflowReceiptId) && workflowReceiptId && <option value={workflowReceiptId}>Current receipt</option>}
                  {receiptOptions.map(receipt => <option key={receipt.id} value={receipt.id}>{receipt.reference} · {receipt.supplierGstin}</option>)}
                </NativeSelect>
              </label>}
              {workflowReceiptId && <Button type="button" variant="outline" disabled={busy} onClick={async () => {
                if (await confirm({ title: "Remove the receipt link?", description: "Remove it only if these goods have not already been added to inventory. Posting this bill will add stock.", confirmLabel: "Remove link", destructive: true })) {
                  setWorkflowReceiptId("");
                }
              }}>Remove incorrect receipt link</Button>}
            </div>
          </details>
        )}
        {!activeInvoice && serverDrafts.length > 0 && (
          <section className="space-y-2">
            <h4 className="font-semibold">Saved unfinished intake</h4>
            <div className="flex flex-wrap gap-2">
              {serverDrafts.map((saved) => (
                <Button
                  key={saved.id}
                  variant="outline"
                  onClick={() => restoreServerDraft(saved)}
                >
                  {saved.payload?.header?.invoiceNumber ||
                    saved.payload?.sourceDocument?.fileName ||
                    "Unfinished invoice"}{" "}
                  · {displayClinicDate(saved.updatedAt)}
                </Button>
              ))}
            </div>
          </section>
        )}
        {activeInvoice && !showIntakeHome && (
          <nav
            aria-label="Invoice navigation"
            className="sticky top-0 z-20 flex flex-wrap items-center justify-between gap-2 border-b bg-background py-3"
          >
            <Button
              variant="ghost"
              onClick={() => (onBack ? onBack() : navigateIntake(true))}
              disabled={busy}
            >
              <ArrowLeft className="h-4 w-4" />
              {onBack ? "Back to list" : "Back to Invoice OCR"}
            </Button>
            <div
              role="status"
              aria-label="Stock status"
              className={`min-w-0 rounded-md border px-3 py-2 text-sm ${reviewColors[stockStatusUnknown && !stockInFlight ? "warning" : stockAdded ? "success" : "neutral"]}`}
            >
              <p className="font-semibold">
                {stockInFlight
                  ? "Adding stock…"
                  : stockStatusUnknown
                  ? "Stock status unknown"
                  : committing
                    ? "Adding stock…"
                    : processing || saving
                      ? "Saving and checking invoice…"
                      : stockAdded
                        ? committedLabel
                        : "Stock not added"}
              </p>
              {stockAdded && activeInvoice.stockCommitReference && (
                <p className="break-all text-xs text-muted-foreground">
                  Reference: {activeInvoice.stockCommitReference}
                </p>
              )}
            </div>
            {showSourcePreview && (
              <a
                href="#purchase-source-preview"
                className="text-sm underline underline-offset-4 xl:hidden"
              >
                View source
              </a>
            )}
            <Button
              variant="outline"
              onClick={() => {
                resetDraft();
                onNew?.();
              }}
              disabled={busy || !!unknownStockInvoiceId}
            >
              New invoice
            </Button>
          </nav>
        )}
        {stockAdded && activeInvoice?.committedItems?.length && (
          <section
            className="space-y-2 rounded-md border border-success p-4"
            aria-label="Confirmed receipt"
          >
            <h4 className="font-semibold">
              {stockReceivedEarlier
                ? "Linked receipt confirmed"
                : "Stock added - saved receipt"}
            </h4>
            <ul className="divide-y">
              {activeInvoice.committedItems.map((item) => (
                <li
                  className="flex flex-wrap justify-between gap-2 py-2 text-sm"
                  key={item.inventoryItemId}
                >
                  <a
                    className="underline"
                    href={`/dashboard/inventory?area=stock&view=list&item=${encodeURIComponent(item.inventoryItemId)}&return=${encodeURIComponent(`area=purchases&view=intake&invoice=${activeInvoice.id}`)}`}
                  >
                    {item.productName} · {item.batchNumber}
                  </a>
                  <span>
                    {stockReceivedEarlier
                      ? `${item.purchasedQuantity + item.freeQuantity} units received earlier · 0 added again`
                      : `${item.quantityCommitted} stock units added`}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}
        {permissionsLoading && (
          <p role="status">Loading invoice permissions…</p>
        )}
        {permissionsError && (
          <Alert variant="destructive">
            <AlertDescription>{permissionsError}</AlertDescription>
          </Alert>
        )}
        {!permissionsLoading && !access.automate && (
          <p className="text-sm text-muted-foreground">
            Available actions reflect your invoice permissions. Automatic import
            requires create, review and stock access.
          </p>
        )}
        <div
          hidden={!!activeInvoice && !showIntakeHome}
          className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between"
        >
          <div>
            <h3
              ref={headingRef}
              tabIndex={-1}
              className="text-xl font-semibold tracking-tight"
            >
              Scan or enter bill
            </h3>
            {showIntakeHome && <p className="text-sm text-muted-foreground">
              Upload every page. Check the reading. Add stock when ready.
            </p>}
          </div>
          <div hidden={!hasDraftContent && !manualEntry} className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              onClick={() => {
                resetDraft();
                onNew?.();
              }}
              disabled={busy || !!unknownStockInvoiceId}
            >
              New invoice
            </Button>

          </div>
        </div>

        {activeInvoice && showIntakeHome && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border p-4">
            <div className="min-w-0">
              <p className="break-words text-sm font-medium">
                {activeInvoice.invoiceNumber} · {activeInvoice.distributorName}
              </p>
              <p className="text-sm text-muted-foreground">
                Your place and any unsaved corrections are kept in this tab.
              </p>
            </div>
            <Button
              variant="outline"
              onClick={() => navigateIntake(false)}
              disabled={busy}
            >
              Resume invoice
            </Button>
          </div>
        )}

        {!showIntakeHome && !activeInvoice && recentInvoices}
        {!showIntakeHome && <details><summary className="cursor-pointer text-sm">Review status guide</summary><ReviewLegend /></details>}
        {!showIntakeHome && <PurchaseReviewSummary
          hasContent={hasDraftContent}
          stockReceivedEarlier={linkedReceipt}
          saved={activeInvoice?.status === "REVIEWED"} committed={stockAdded} cancelled={activeInvoice?.status === "CANCELLED"} unknown={stockStatusUnknown}
          fixes={shownFixes.length} checks={checksRemaining} lines={sourceLines.length}
          calculated={calculatedNet}
          printed={sourceAmounts?.netPayable} />}


        <div
          ref={actionFeedbackRef}
          id="purchase-action-feedback"
          tabIndex={-1}
          className="space-y-3"
        >
          {(recoverButtonInline || showDelegatedRecovery) && <div aria-label="Interrupted import recovery" className="space-y-3 border-b pb-2">
            {recoverButtonInline && recoverImportButton}
            {showDelegatedRecovery && <div className="space-y-3">
              <p className="text-sm">Use the reference from the original operator's handoff. Recovery checks the exact invoice or stops unfinished work. Unknown historical stock stays locked for physical reconciliation.</p>
              <label className="block">Import attempt ID
                <input data-purchase-local-controls className="mt-1 block w-full rounded-md border p-2" value={delegatedRecovery.attemptId} disabled={resolvingImport || !!importAttemptId} onChange={event => setDelegatedRecovery(current => ({ ...current, attemptId: event.target.value }))} />
              </label>
              <label className="block">Original operator ID (optional)
                <input data-purchase-local-controls className="mt-1 block w-full rounded-md border p-2" value={delegatedRecovery.originalActorId} disabled={resolvingImport} onChange={event => setDelegatedRecovery(current => ({ ...current, originalActorId: event.target.value }))} />
              </label>
              <p className="text-sm">If the attempt has not registered yet, enter the original operator ID exactly as shown in their handoff.</p>
              <label className="block">Recovery reason
                <textarea data-purchase-local-controls className="mt-1 block w-full rounded-md border p-2" value={delegatedRecovery.reason} maxLength={500} disabled={resolvingImport} onChange={event => setDelegatedRecovery(current => ({ ...current, reason: event.target.value }))} />
              </label>
              {access.read && access.create && access.review ? <Button type="button" disabled={resolvingImport || extracting || !delegatedRecovery.attemptId.trim() || !delegatedRecovery.reason.trim()} onClick={recoverDelegatedImport}>Recover import outcome</Button>
                : <p>A colleague with purchase read, create and review access can recover this import using these details.</p>}
              <Button type="button" variant="outline" onClick={copyHandoff}>Copy recovery handoff</Button>
              {rejectedRecoveryReference && <p className="text-sm">This recovery reference was not accepted. This tab keeps the original reference and its stock lock. <a className="text-primary underline" target="_blank" rel="noopener noreferrer" href={`/dashboard/inventory?area=purchases&view=intake&new=recovery-${encodeURIComponent(rejectedRecoveryReference)}`}>Open another recovery page</a> to enter a corrected reference separately.</p>}
            </div>}
          </div>}
          {recoveryPanel}
          {notice && !(stockAdded && notice.startsWith("Restored")) && (
            <p role="status" className="flex items-start gap-2 text-sm">
              {stockAdded ? (
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
              ) : (
                <FileSearch className="mt-0.5 h-4 w-4 shrink-0" />
              )}
              {notice}
            </p>
          )}
          {shownCsvRowNotes.length > 0 && (
            <div role="note" aria-labelledby="csv-row-notes-title" className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm dark:border-amber-700 dark:bg-amber-950">
              <p id="csv-row-notes-title" className="font-medium">CSV rows this bill doesn't use</p>
              <p>This bill takes its dates from the first row. Check the file if these rows matter.</p>
              <ul className="mt-1 list-disc pl-5">{shownCsvRowNotes.map(note => <li key={note}>{note}</li>)}</ul>
            </div>
          )}
          {error && (error.startsWith("Could not copy.") || !recovery || !error.includes(recovery.message)) && (
            <Alert variant="destructive">
              <AlertTriangle className="h-4 w-4" />
              <AlertTitle>Request Failed</AlertTitle>
              <AlertDescription className="space-y-3">
                <p>{error}</p>
                {catalogueIssue && !stockAdded && !stockStatusUnknown && (
                  !savedFormLocked && access.create ? (
                    <Button variant="outline" onClick={openProductRecovery} disabled={busy || draftWriteBlocked}>
                      Fix products on this invoice
                    </Button>
                  ) : canReopenReview ? (
                    <p>Use “Reopen review and fix products” below to correct this bill before adding stock.</p>
                  ) : (
                    <p>A staff member with purchase edit and review permissions must correct the catalogue match.</p>
                  )
                )}
              </AlertDescription>
            </Alert>
          )}
          {validationErrors.length > 0 && (
            <Alert variant="destructive">
              <AlertTriangle className="h-4 w-4" />
              <AlertTitle>Fix Required</AlertTitle>
              <AlertDescription>
                <p className="mb-2">
                  These corrections were not saved. Fix the fields below, then
                  try again.
                </p>
                <ul className="list-disc pl-4 space-y-1">
                  {validationErrors.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              </AlertDescription>
            </Alert>
          )}
        </div>

        <div
          className={
            showSourcePreview
              ? "grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]"
              : ""
          }
        >
          <div className="min-w-0 space-y-5">
            {activeInvoice && (
              <section
                hidden={showIntakeHome}
                aria-labelledby="purchase-review-title"
                className="space-y-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h4
                      id="purchase-review-title"
                      className="text-lg font-semibold"
                    >
                      {activeInvoice.status === "STOCK_COMMITTED"
                        ? committedLabel
                        : "Finish invoice review"}
                    </h4>
                    <p className="text-sm text-muted-foreground">
                      {activeInvoice.invoiceNumber} ·{" "}
                      {activeInvoice.distributorName}
                    </p>
                  </div>
                  <ReviewStatus tone={stockInFlight ? "neutral" : stockStatusUnknown ? "warning" : purchaseInvoiceReviewTone(activeInvoice)}>{(stockInFlight ? "Adding stock…" : stockStatusUnknown ? "Stock status unknown" : purchaseInvoiceStatusLabel(activeInvoice))}</ReviewStatus>
                </div>
                {activeInvoice.status === "STOCK_COMMITTED" ? (
                  <p className="text-sm">
                    {stockReceivedEarlier ? "Bill posted. Stock was received earlier." : "Stock added. To fix a saved quantity, price or product detail, open the batch below."}
                  </p>
                ) : activeInvoice.status === "CANCELLED" ? (
                  <p className="text-sm">
                    This invoice is cancelled and cannot add stock.
                  </p>
                ) : (
                  <>
                    <p className="text-sm font-medium empty:hidden">
                      {stockInFlight
                        ? ""
                        : stockStatusUnknown
                        ? "The request was interrupted. Refresh stock status to confirm the saved outcome before continuing."
                        : activeInvoice.status === "REVIEWED"
                          ? linkedReceipt
                            ? "These goods were received earlier. Choose Post bill to record this invoice. No additional stock will be added."
                            : ""
                          : historicalStockHold
                            ? "Check this bill against opening stock with an inventory administrator before proceeding."
                          : awaitingManualReview
                            ? linkedReceipt ? "Confirm your review below, then choose Post bill. No additional stock will be added." : "Confirm your review below, then add stock."
                            : editingSelectedInvoice && access.automate
                              ? "Correct the highlighted details, then save corrections."
                              : canReview
                                ? linkedReceipt ? "Confirm your review below, then choose Post bill. No additional stock will be added." : "Confirm your review below, then add stock."
                                : "Check highlighted details, then save corrections."}
                    </p>
                    <div className="flex flex-wrap items-end justify-between gap-4">
                      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
                        <span>
                          {activeInvoice.items?.length || 0} items ·{" "}
                          {currency.format(activeInvoice.netPayable || 0)}
                        </span>
                        {!showSourcePreview && activeInvoice.documents?.[0] && (
                          <a
                            className="text-primary underline underline-offset-4"
                            href={`/api/pharmacy/purchase-invoices/documents/${encodeURIComponent(activeInvoice.documents[0].id)}`}
                            download={activeInvoice.documents[0].fileName}
                          >
                            Open original invoice
                          </a>
                        )}
                        {!editingSelectedInvoice && (
                          <div>
                            <Label htmlFor="review-goods-date">
                              Goods Received Date
                            </Label>
                            <Input
                              id="review-goods-date"
                              type="date"
                              value={reviewDate}
                              disabled={
                                !access.review ||
                                activeInvoice.status === "REVIEWED" ||
                                busy
                              }
                              onChange={(event) =>
                                setReviewDate(event.target.value)
                              }
                            />
                          </div>
                        )}
                      </div>
                    </div>
                    {editingSelectedInvoice && (
                      <nav
                        aria-label="Invoice sections"
                        className="flex flex-wrap gap-4 text-sm"
                      >
                        <a
                          className="underline underline-offset-4"
                          href="#distributor-name"
                        >
                          Invoice details
                        </a>
                        <a
                          className="underline underline-offset-4"
                          href="#purchase-line-items"
                        >
                          Products ({lines.length})
                        </a>
                        <a
                          className="underline underline-offset-4"
                          href="#purchase-totals"
                        >
                          Totals
                        </a>
                      </nav>
                    )}
                    {!access.review && (
                      <p className="text-sm text-muted-foreground">
                        A staff member with invoice review permission must
                        approve this invoice.
                      </p>
                    )}
                    {activeInvoice.status === "REVIEWED" && !access.commit && (
                      <p className="text-sm text-muted-foreground">
                        A staff member with stock permission must commit it.
                      </p>
                    )}
                    {!access.create && activeInvoice.status !== "REVIEWED" && (
                      <p className="text-sm text-muted-foreground">
                        A staff member with purchase draft permission must save
                        corrections.
                      </p>
                    )}
                  </>
                )}
                {!stockAdded &&
                  activeInvoice.status !== "REVIEWED" &&
                  activeInvoice.status !== "CANCELLED" &&
                  reviewChecklist}
              </section>
            )}

            {revisionChecking && (
              <p role="status" className="text-sm text-muted-foreground">
                Checking the saved invoice version…
              </p>
            )}
            {revisionConflict && (
              <Alert variant="destructive">
                <AlertTitle>Saved invoice changed</AlertTitle>
                <AlertDescription className="space-y-3">
                  <p>{revisionConflict}</p>
                  <Button
                    variant="outline"
                    onClick={reloadSavedInvoice}
                    disabled={revisionChecking || busy}
                  >
                    Compare with saved version
                  </Button>
                </AlertDescription>
              </Alert>
            )}
            {recoveryError && (
              <Alert>
                <AlertDescription>{recoveryError}</AlertDescription>
              </Alert>
            )}

            <div className="space-y-5">
              <div
                className="space-y-5 min-w-0"
                hidden={
                  !showIntakeHome && !!activeInvoice && !editingSelectedInvoice
                }
              >
                <details
                  hidden={savedFormLocked}
                  className="rounded-lg border p-4"
                  open={showIntakeHome || (!editingSelectedInvoice && !hasDraftContent && !manualEntry)}
                >
                  <summary className="cursor-pointer text-sm font-medium">
                    {editingSelectedInvoice && !showIntakeHome
                      ? "Replace invoice file"
                      : "Scan a bill"}
                  </summary>
                  <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
                    <PurchaseHelp label="Invoice import">Scanning keeps the original and fills in the details for you to check. You can correct any misread value before saving.</PurchaseHelp>
                  </div>
                  <div className="mt-3 space-y-4">
                    <div className="grid grid-cols-1 md:grid-cols-[minmax(0,1fr)_auto] gap-3">
                      <div>
                        <Label htmlFor="purchase-invoice-upload">
                          Upload invoice PDF or image
                        </Label>
                        <Input
                          id="purchase-invoice-upload"
                          ref={fileInputRef}
                          type="file"
                          accept="application/pdf,image/*"
                          multiple
                          onChange={(event) => {
                            setOcrFile(event.target.files?.[0] || null);
                            setOcrFiles(Array.from(event.target.files || []));
                          }}
                          disabled={extracting || saving || processing}
                        />
                        <p className="mt-1 text-xs text-muted-foreground">
                          PDF or photos · Up to 10 files · One invoice, in page order
                        </p>
                      </div>
                      <div className="flex flex-col gap-3">
                        <div>
                          <Label htmlFor="import-received-date">
                            Received on
                          </Label>
                          <Input
                            id="import-received-date"
                            type="date"
                            value={importReceivedDate}
                            onChange={(event) =>
                              setImportReceivedDate(event.target.value)
                            }
                            disabled={extracting || saving || processing}
                          />
                        </div>
                        <Button type="button" onClick={() => extractFromInvoiceFile(false)}
                          disabled={!access.create || busy || !!unknownStockInvoiceId || !ocrFile || !importReceivedDate} className="w-full md:w-auto">
                          {extracting ? <Spinner className="h-4 w-4 " /> : <FileSearch className="h-4 w-4" />}
                          {extracting ? "Reading bill…" : "Scan bill"}
                        </Button>
                        <a href="#distributor-name" className="text-center text-sm underline underline-offset-4" onClick={() => { setShowIntakeHome(false); setManualEntry(true); requestAnimationFrame(() => focusPurchaseField('distributor-name')); }}>Type instead</a>
                        {access.automate && <details className="text-sm">
                          <summary className="cursor-pointer py-2">Automatic import</summary>
                          <p className="my-2 text-muted-foreground">Adds stock if every automatic check passes.</p>
                          <Button type="button" variant="outline" onClick={() => extractFromInvoiceFile(true)} disabled={busy || !!unknownStockInvoiceId || !ocrFile || !importReceivedDate}>Import &amp; Add Stock</Button>
                        </details>}
                      </div>
                    </div>
                  </div>
                </details>

                {scanId && <PurchaseScanProgress scanId={scanId} />}

                {sourceDocument && !showIntakeHome && !savedFormLocked && !(showSourcePreview && previewDocument?.id === sourceDocument.id) && (
                  <div className="rounded-md border p-3 text-sm">
                    <p className="mb-1 font-medium">Original file saved</p>
                    {access.read && (
                      <OriginalDocumentLink document={sourceDocument} />
                    )}
                  </div>
                )}
                {ocrSummary && !showIntakeHome && !savedFormLocked && (pagesExcluded || currentHeaderFlags.length > 0) && (
                  <div className="rounded-md border bg-muted/40 px-3 py-2 text-sm">
                    {pagesExcluded && <>
                    <span className="font-medium">
                      {ocrSummary.fileName || "Invoice"}
                    </span>
                    <span className="text-muted-foreground">
                      {" "}
                      extracted from {ocrSummary.includedPageCount || 1}
                      {ocrSummary.pageCount &&
                      ocrSummary.pageCount !== ocrSummary.includedPageCount
                        ? ` of ${ocrSummary.pageCount}`
                        : ""}{" "}
                      page
                      {(ocrSummary.includedPageCount || 1) === 1 ? "" : "s"}
                      .
                    </span></>}
                    {currentHeaderFlags.length ? (
                      <div className="mt-2 flex flex-wrap gap-2">
                        {currentHeaderFlags.map((flag) => (
                          <Badge key={flag} variant="destructive">
                            {flag.replaceAll("_", " ")}
                          </Badge>
                        ))}
                      </div>
                    ) : null}
                  </div>
                )}

                {showIntakeHome && recentInvoices}

                <section
                  hidden={showIntakeHome || (!hasDraftContent && !manualEntry)}
                  aria-label="Invoice details and products"
                >
                  {!activeInvoice && (hasDraftContent || manualEntry) && reviewChecklist}
                  <fieldset
                    disabled={savedFormLocked || editsLocked}
                    className="mt-3 space-y-3 min-w-0"
                  >
                    <section aria-labelledby="purchase-bill-details-title" className="space-y-2 border-t pt-3">
                        <h4 id="purchase-bill-details-title" className="flex items-center gap-2 text-base font-semibold">
                          <Truck className="h-4 w-4" />
                          Distributor Bill
                        </h4>
                        {headerFlags && (
                          <section
                            id="purchase-header-checks"
                            className="space-y-3 border-b pb-4"
                          >
                            <details>
                              <summary className="cursor-pointer text-sm text-muted-foreground">
                                Advanced OCR flags
                              </summary>
                              <Label htmlFor="invoice-ocr-flags">
                                Invoice OCR Flags
                              </Label>
                              <Input
                                id="invoice-ocr-flags"
                                readOnly
                                disabled={
                                  savedFormLocked ||
                                  saving ||
                                  extracting ||
                                  processing
                                }
                                value={headerFlags}
                                onChange={(event) =>
                                  setHeaderFlags(event.target.value)
                                }
                              />
                            </details>
                          </section>
                        )}
                        <PurchaseLearnedChips corrections={headerLearned.filter(correction => !covered.learned.has(`header:${correction.field}`))} label="Supplier learned corrections" disabled={savedFormLocked || busy} onUndo={undoHeaderLearning} />
                        <div className="grid grid-cols-1 gap-x-3 gap-y-2 sm:grid-cols-3">
                          {!showSupplierReview && (
                            <>
                              <Field
                                id="distributor-name"
                                label="Distributor"
                                value={header.distributorName}
                                onChange={(event) =>
                                  updateHeader(
                                    "distributorName",
                                    event.target.value,
                                  )
                                }
                                placeholder="Distributor name"
                              />
                              <Field
                                id="distributor-gstin"
                                label="GSTIN"
                                value={header.distributorGstin}
                                onChange={(event) =>
                                  updateHeader(
                                    "distributorGstin",
                                    event.target.value.toUpperCase(),
                                  )
                                }
                                placeholder="36ABCDE1234F1Z5"
                              />
                            </>
                          )}
                          <Field
                            id="distributor-dl"
                            label="DL No."
                            value={header.distributorDlNo}
                            onChange={(event) =>
                              updateHeader(
                                "distributorDlNo",
                                event.target.value,
                              )
                            }
                            placeholder="Drug license number"
                          />
                          <Field
                            id="invoice-number"
                            label="Invoice No."
                            value={header.invoiceNumber}
                            onChange={(event) =>
                              updateHeader("invoiceNumber", event.target.value)
                            }
                          />
                          <Field
                            id="invoice-date"
                            label="Invoice Date"
                            type="date"
                            value={header.invoiceDate}
                            onChange={(event) =>
                              updateHeader("invoiceDate", event.target.value)
                            }
                          />
                          <Field
                            id="goods-date"
                            label="Goods Received"
                            type="date"
                            value={header.goodsReceivedDate}
                            onChange={(event) =>
                              updateHeader(
                                "goodsReceivedDate",
                                event.target.value,
                              )
                            }
                          />
                          <div className={CHECK_STOP_RING}>
                            <div className="flex items-center">
                              <Label htmlFor="bill-type">Bill Type</Label>
                              <SourceFieldLink
                                id="bill-type"
                                label="Bill Type"
                              />
                            </div>
                            <Select
                              value={header.billType}
                              onValueChange={(value: string) =>
                                updateHeader("billType", value as BillType)
                              }
                            >
                              <SelectTrigger id="bill-type" className="w-full">
                                <SelectValue placeholder="Bill type" />
                              </SelectTrigger>
                              <SelectContent>
                                <SelectItem value="CASH">Cash</SelectItem>
                                <SelectItem value="CREDIT">Credit</SelectItem>
                              </SelectContent>
                            </Select>
                          </div>
                          <Field
                            id="due-date"
                            label="Due Date"
                            type="date"
                            value={header.dueDate}
                            onChange={(event) =>
                              updateHeader("dueDate", event.target.value)
                            }
                            disabled={header.billType === "CASH"}
                          />
                        </div>
                        <details className="border-t pt-2">
                          <summary className="cursor-pointer text-sm font-medium">
                            Additional invoice details
                          </summary>
                          <div className="mt-3 space-y-3">
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                              <Field
                                id="food-license"
                                label="Food License"
                                value={header.distributorFoodLicense}
                                onChange={(event) =>
                                  updateHeader(
                                    "distributorFoodLicense",
                                    event.target.value,
                                  )
                                }
                                placeholder="Optional"
                              />
                              <Field
                                id="doctor-reg"
                                label="Doctor / Reg. No. (optional)"
                                value={header.doctorNameOrRegNo}
                                onChange={(event) =>
                                  updateHeader(
                                    "doctorNameOrRegNo",
                                    event.target.value,
                                  )
                                }
                                placeholder="Doctor name or registration"
                              />
                              <Field
                                id="eway-bill"
                                label="E-Way Bill"
                                value={header.eWayBillNo}
                                onChange={(event) =>
                                  updateHeader("eWayBillNo", event.target.value)
                                }
                                placeholder="Optional"
                              />
                              <Field
                                id="lr-no"
                                label="LR No."
                                value={header.lrNo}
                                onChange={(event) =>
                                  updateHeader("lrNo", event.target.value)
                                }
                                placeholder="Optional"
                              />
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                              <Field
                                id="buyer-code"
                                label="Buyer Code"
                                value={header.buyerCode}
                                onChange={(event) =>
                                  updateHeader("buyerCode", event.target.value)
                                }
                                placeholder="Optional"
                              />
                              <Field
                                id="urc-code"
                                label="URC Code"
                                value={header.urcCode}
                                onChange={(event) =>
                                  updateHeader("urcCode", event.target.value)
                                }
                                placeholder="Optional"
                              />
                              <Field
                                id="salesman"
                                label="Salesman"
                                value={header.salesmanName}
                                onChange={(event) =>
                                  updateHeader(
                                    "salesmanName",
                                    event.target.value,
                                  )
                                }
                                placeholder="Optional"
                              />
                              <Field
                                id="salesman-contact"
                                label="Salesman Contact"
                                value={header.salesmanContact}
                                onChange={(event) =>
                                  updateHeader(
                                    "salesmanContact",
                                    event.target.value,
                                  )
                                }
                                placeholder="Optional"
                              />
                            </div>

                            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                              <div>
                                <Label htmlFor="distributor-address">
                                  Distributor Address
                                  <SourceFieldLink
                                    id="distributor-address"
                                    label="Distributor address"
                                  />
                                </Label>
                                <Textarea
                                  id="distributor-address"
                                  value={header.distributorAddress}
                                  onChange={(event) =>
                                    updateHeader(
                                      "distributorAddress",
                                      event.target.value,
                                    )
                                  }
                                  placeholder="Optional"
                                />
                              </div>
                              <div>
                                <Label htmlFor="purchase-notes">Notes</Label>
                                <Textarea
                                  id="purchase-notes"
                                  value={header.handwrittenNotes}
                                  onChange={(event) =>
                                    updateHeader(
                                      "handwrittenNotes",
                                      event.target.value,
                                    )
                                  }
                                  placeholder="Handwritten or OCR notes"
                                />
                              </div>
                            </div>
                          </div>
                        </details>
                    </section>

                    {lines.some((line) => line.productName.trim()) &&
                      !savedFormLocked && (
                        <details open={(!catalogueReady && (!shownFixes.length || uncoveredBlockers.length > 0)) || undefined} className="border-y py-2"><summary className="cursor-pointer py-1 text-sm font-medium">Product matching and catalogue details</summary><Card id="purchase-master-matching" tabIndex={-1}>
                          <CardHeader>
                            <CardTitle className="flex items-center gap-2">
                              <FileSearch className="h-5 w-5" />
                              Product matching and details
                            </CardTitle>
                          </CardHeader>
                          <CardContent className="space-y-3">
                            {masterMatches.map((match) => {
                              if (!access.create) return;
                              const line = lines[match.lineIndex];
                              const best = match.recommendedAction === "CREATE_NEW" ? undefined : match.candidates[0];
                              const status = masterStatuses[match.lineIndex];
                              const confirmMatchKey = `${match.lineIndex}:MATCH_EXISTING`;
                              const exactProduct = match.catalogueResolution && 'product' in match.catalogueResolution ? match.catalogueResolution.product : undefined;
                              const offered = covered.productLines.has(match.lineIndex);
                              const savedProduct = offered ? undefined : exactProduct || status?.drug || best?.drug;
                              return (
                                <div
                                  key={`${match.lineIndex}-${fieldValue(match.ocr?.productName)}`}
                                  className="rounded-md border p-3"
                                >
                                  <div className="mb-3 flex flex-col gap-2 md:flex-row md:items-start md:justify-between">
                                    <div>
                                      <p className="text-sm font-medium">
                                        Line {match.lineIndex + 1}:{" "}
                                        {line?.productName ||
                                          fieldValue(match.ocr?.productName)}
                                      </p>
                                    </div>
                                    {status ? (
                                      <ReviewStatus tone="success">
                                        {masterActionLabel(status.action)}{" "}
                                        {status.drug.name}
                                      </ReviewStatus>
                                    ) : best && offered ? null : best ? (
                                      <ReviewStatus tone="warning">
                                        {match.matchLabel || "Possible match"} · confirm
                                      </ReviewStatus>
                                    ) : (
                                      <Badge variant="outline">
                                        Not in inventory
                                      </Badge>
                                    )}
                                  </div>

                                  {savedProduct && !status && (
                                    <div className="rounded-md bg-muted/40 p-3 text-sm">
                                      <p className="font-medium">
                                        {[savedProduct.name, savedProduct.packSizeLabel, savedProduct.manufacturerName].filter(Boolean).join(" · ")}
                                      </p>
                                      {best?.reasons?.length ? (
                                        <div className="mt-3 flex flex-wrap gap-2">
                                          {best.reasons.map((reason) => (
                                            <Badge key={reason} variant="outline">
                                              {reason}
                                            </Badge>
                                          ))}
                                        </div>
                                      ) : null}
                                    </div>
                                  )}

                                  {best && !status && !offered && (
                                    <div className="mt-3 flex flex-col gap-2 md:flex-row md:justify-end">
                                      <Button
                                        type="button"
                                        variant="outline"
                                        onClick={() =>
                                          confirmMasterLine(
                                            match,
                                            "MATCH_EXISTING",
                                            best,
                                          )
                                        }
                                        disabled={
                                          !access.create ||
                                          busy ||
                                          masterConfirming !== null
                                        }
                                      >
                                        {masterConfirming ===
                                          confirmMatchKey && (
                                          <Spinner className="h-4 w-4 mr-2 " />
                                        )}
                                        Confirm Match
                                      </Button>
                                    </div>
                                  )}
                                  {savedProduct && access.catalogDetails && (
                                    <details
                                      className="mt-3"
                                      open={
                                        productFocus?.productId === savedProduct.id || !!savedProduct.catalogIssues?.length &&
                                        (status ||
                                          match.recommendedAction ===
                                            "MATCH_EXISTING")
                                          ? true
                                          : undefined
                                      }
                                    >
                                      <summary className="cursor-pointer text-sm font-medium">
                                        Check or correct saved product details
                                      </summary>
                                      {!!savedProduct.catalogIssues?.length && (
                                        <p
                                          role="alert"
                                          className="my-2 text-sm text-destructive"
                                        >
                                          {savedProduct.productKind === "MEDICINE" && "This product is saved as a medicine. "}
                                          Missing:{" "}
                                          {catalogueFields(savedProduct.catalogIssues).map(field => catalogueFieldLabels[field]).join(", ")}.
                                          {access.editProduct && " Choose the correct product kind if this is a cosmetic or consumable."}
                                        </p>
                                      )}
                                      {access.editProduct ? (
                                        <PurchaseProductDetails
                                          key={`${catalogueIdentity.scope}:${catalogueIdentity.invoiceId || "new"}:${line?.localId}:${JSON.stringify(savedProduct)}`}
                                          id={`product-${match.lineIndex}-edit`}
                                          product={savedProduct}
                                          missingFields={match.catalogueResolution?.state === 'incomplete' ? match.catalogueResolution.missingFields : []}
                                          saveLabel="Save details and recheck invoice"
                                          savedMessage="Product details saved. See the invoice product check above."
                                          disabled={
                                            busy || masterConfirming !== null
                                          }
                                          onSave={(catalog) =>
                                            saveProductDetails(
                                              savedProduct,
                                              catalog,
                                            )
                                          }
                                        />
                                      ) : choosesKindOnly(savedProduct) ? (
                                        <PurchaseProductKind
                                          key={`${catalogueIdentity.scope}:${catalogueIdentity.invoiceId || "new"}:${line?.localId}:${savedProduct.id}`}
                                          id={`product-${match.lineIndex}-edit`}
                                          disabled={busy || masterConfirming !== null || draftWriteBlocked}
                                          onSave={(productKind) => saveProductKind(savedProduct, productKind)}
                                        />
                                      ) : (
                                        <p className="mt-2 text-sm">
                                          {savedProduct.catalogIssues?.length
                                            ? "Staff with product-edit permission must correct this saved record."
                                            : "Only staff with product-edit permission can change this saved record."}
                                        </p>
                                      )}
                                    </details>
                                  )}
                                  {!status &&
                                    (access.catalogDetails ? (
                                      <details className="mt-3">
                                        <summary className="cursor-pointer text-sm">
                                          Create new item
                                        </summary>
                                        <PurchaseProductDetails
                                          id={`product-${match.lineIndex}-new`}
                                          createLabel="Create new item"
                                          invoiceKind={line?.productKind || ""}
                                          onKindChange={kind => { if (line) updateLine(line.localId, "productKind", kind); }}
                                          disabled={editsLocked}
                                          saveDisabled={masterRefreshing}
                                          onSave={(catalog) =>
                                            confirmMasterLine(
                                              match,
                                              "CREATE_NEW",
                                              undefined,
                                              catalog,
                                            )
                                          }
                                        />
                                      </details>
                                    ) : (
                                      <p className="mt-3 text-sm">
                                        Product creation requires the updated
                                        backend. Reload after the update
                                        completes.
                                      </p>
                                    ))}
                                  {!status && <div data-purchase-local-controls><PurchaseManualMatchSearch
                                    key={`manual-match:${line?.localId || match.lineIndex}`}
                                    lineNumber={match.lineIndex + 1}
                                    disabled={busy || masterConfirming !== null}
                                    onSelect={drug => { void confirmMasterLine(match, "MATCH_EXISTING", { drug, score: 0, confidence: "LOW" }); }}
                                  /></div>}
                                </div>
                              );
                            })}
                          </CardContent>
                        </Card></details>
                      )}

                    <section id="purchase-line-items" className="space-y-3">
                      <div className="flex items-center justify-between">
                        <h4 className="font-semibold">Products on this bill</h4>
                        <div className="flex flex-wrap items-center justify-end gap-2">
                          <PurchaseLineViewToggle view={lineView} onChange={setLineView} />
                          {lineView === "cards" && lines.some((line, index) => !rowShown(line, index)) && <Button variant="ghost" onClick={() => setRowOpen(Object.fromEntries(lines.map(line => [line.localId, true])))}>{lines.length === 1 ? "Show product" : `Show all ${lines.length} products`}</Button>}
                          <Button variant="outline" onClick={addLine}>
                            <Plus className="h-4 w-4 mr-2" />
                            Add Line
                          </Button>
                        </div>
                      </div>

                      {sharedTermsEditor}
                      {lineView === "table" ? lineTable : lines.map((line, index) => {
                        const amounts = calculateLine(line);
                        return (
                          <section
                            key={line.localId}
                            className="rounded-lg border"
                            aria-label={`Product line ${index + 1}`}
                            hidden={!rowShown(line, index)}
                            data-reveal-on-focus
                          >
                            <details id={`${line.localId}-review`} open={rowShown(line, index)} onToggle={event => { const open = event.currentTarget.open; setRowOpen(rows => rows[line.localId] === open ? rows : { ...rows, [line.localId]: open }); }}>
                            <summary className="cursor-pointer list-none p-4">
                              <span className="inline-flex w-full flex-wrap items-center justify-between gap-2 align-middle text-sm">
                                <span className="min-w-0">
                                  <strong>
                                    {index + 1}.{" "}
                                    {line.productName.trim() || "New product"}
                                  </strong>
                                  <span className="mt-1 block text-muted-foreground">
                                    {line.batchNumber || "Batch needed"} ·{" "}
                                    {line.quantityPurchased || "0"} paid +{" "}
                                    {line.freeQuantity || "0"} free
                                  </span>
                                </span>
                                <span className="flex items-center gap-3">
                                  {flagGroupsLeft(currentLineFlags[index], line.localId, index) > 0 && (
                                    <span className="text-destructive">
                                      {flagGroupsLeft(currentLineFlags[index], line.localId, index)}{" "}
                                      {flagGroupsLeft(currentLineFlags[index], line.localId, index) === 1
                                        ? "check"
                                        : "checks"}
                                    </span>
                                  )}
                                  <strong>
                                    {currency.format(amounts.total)}
                                  </strong>
                                </span>
                              </span>
                            </summary>
                                                          <div className="space-y-3 px-4 pb-4">
                                {lineNotes(line, index)}
                                {batchOpen && <label className="flex items-center gap-2 text-sm">{lineBatchSelect(line, index)}Select line {index + 1} for shared terms</label>}
                                <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
<Field id={`${line.localId}-product`} label="Product" value={line.productName} className="col-span-2" onChange={event => updateLine(line.localId, "productName", event.target.value)} />
<Field id={`${line.localId}-pack-size`} label="Pack Size" value={line.packSize} onChange={event => updateLine(line.localId, "packSize", event.target.value)} />
<StockUnitField id={`${line.localId}-unit`} value={line.packUnitType} locked={savedFormLocked} onChange={unit => updateLine(line.localId, "packUnitType", unit)} />
<Field id={`${line.localId}-batch`} label="Batch" value={line.batchNumber} onChange={event => updateLine(line.localId, "batchNumber", event.target.value)} />
<Field id={`${line.localId}-expiry-month`} label="Exp. Month" value={line.expiryMonth} type="number" min="1" max="12" onChange={event => updateLine(line.localId, "expiryMonth", event.target.value)} />
<Field id={`${line.localId}-expiry-year`} label="Exp. Year" value={line.expiryYear} type="number" min="2020" max="2100" onChange={event => updateLine(line.localId, "expiryYear", event.target.value)} />
<Field id={`${line.localId}-qty`} label="Paid Qty" value={line.quantityPurchased} type="number" min="0" step="1" onChange={event => updateLine(line.localId, "quantityPurchased", event.target.value)} />
<Field id={`${line.localId}-free-qty`} label="Free Qty" value={line.freeQuantity} type="number" min="0" step="1" onChange={event => updateLine(line.localId, "freeQuantity", event.target.value)} />
<Field id={`${line.localId}-rate`} label="Rate" value={line.purchaseRate} type="number" min="0" step="0.01" onChange={event => updateLine(line.localId, "purchaseRate", event.target.value)} />
<Field id={`${line.localId}-mrp`} label="MRP" value={line.mrp} type="number" min="0" step="0.01" onChange={event => updateLine(line.localId, "mrp", event.target.value)} />
<Field id={`${line.localId}-discount`} label="Disc %" value={line.discountPercent} type="number" min="0" step="0.01" onChange={event => updateLine(line.localId, "discountPercent", event.target.value)} />
<Field id={`${line.localId}-cgst`} label="CGST %" value={line.cgstPercent} type="number" min="0" step="0.01" onChange={event => updateLine(line.localId, "cgstPercent", event.target.value)} />
<Field id={`${line.localId}-sgst`} label="SGST %" value={line.sgstPercent} type="number" min="0" step="0.01" onChange={event => updateLine(line.localId, "sgstPercent", event.target.value)} />
<Field id={`${line.localId}-igst`} label="IGST %" value={line.igstPercent} type="number" min="0" step="0.01" onChange={event => updateLine(line.localId, "igstPercent", event.target.value)} />
{lineGstZeroToggle(line, index)}
                                </div>
                                {lineOtherDetails(line, index)}
                              </div>
                            </details>
</section>
                        );
                      })}
                    </section>

                    <PurchaseReviewSection id="purchase-totals" needsReview={totalsNeedReview} className="rounded-lg border px-3 py-1" summary={<>
                      <span className="text-base font-semibold">Check bill total</span>
                      <ReviewStatus tone={totalsStatus.tone}>{totalsStatus.label}</ReviewStatus>
                      <span className="tabular-nums">{currency.format(totalsComparison.hasPrinted ? Number(sourceAmounts?.netPayable) : calculatedNet)}</span>
                    </>}>
                      <div className="space-y-4 pb-2 pt-3">
                        <details>
                          <summary className="cursor-pointer text-sm font-medium">
                            Reported discounts, TCS &amp; rounding
                          </summary>
                          <p className="my-3 text-sm text-muted-foreground">
                            Trade, special, cash, damage, visibility and
                            credit/debit amounts are reported summaries already
                            included in line taxable values. To change the
                            payable, adjust the line discounts or scheme
                            amounts. TCS and rounding apply to the bill total.
                          </p>
                          <div className="grid grid-cols-2 gap-3">
                            <Field
                              id="trade-discount"
                              label="Trade Disc."
                              type="number"
                              step="0.01"
                              value={header.tradeDiscount}
                              onChange={(event) =>
                                updateHeader(
                                  "tradeDiscount",
                                  event.target.value,
                                )
                              }
                            />
                            <Field
                              id="special-discount"
                              label="Special Disc."
                              type="number"
                              step="0.01"
                              value={header.specialDiscount}
                              onChange={(event) =>
                                updateHeader(
                                  "specialDiscount",
                                  event.target.value,
                                )
                              }
                            />
                            <Field
                              id="cash-discount"
                              label="Cash Disc."
                              type="number"
                              step="0.01"
                              value={header.cashDiscount}
                              onChange={(event) =>
                                updateHeader("cashDiscount", event.target.value)
                              }
                            />
                            <Field
                              id="damage-adjustment"
                              label="Damage Adj."
                              type="number"
                              step="0.01"
                              value={header.damageAdjustment}
                              onChange={(event) =>
                                updateHeader(
                                  "damageAdjustment",
                                  event.target.value,
                                )
                              }
                            />
                            <Field
                              id="visibility-amount"
                              label="Visibility"
                              type="number"
                              step="0.01"
                              value={header.visibilityAmount}
                              onChange={(event) =>
                                updateHeader(
                                  "visibilityAmount",
                                  event.target.value,
                                )
                              }
                            />
                            <Field
                              id="credit-debit-adjustment"
                              label="Cr/Db Adj."
                              type="number"
                              step="0.01"
                              value={header.creditDebitAdjustment}
                              onChange={(event) =>
                                updateHeader(
                                  "creditDebitAdjustment",
                                  event.target.value,
                                )
                              }
                            />
                            <Field
                              id="tcs-amount"
                              label="TCS"
                              type="number"
                              step="0.01"
                              value={header.tcsAmount}
                              onChange={(event) =>
                                updateHeader("tcsAmount", event.target.value)
                              }
                            />
                            <Field
                              id="rounding"
                              label="Rounding"
                              type="number"
                              step="0.01"
                              value={header.rounding}
                              onChange={(event) =>
                                updateHeader("rounding", event.target.value)
                              }
                            />
                          </div>
                        </details>

                        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,9rem),1fr))] gap-3">
                          <SummaryValue
                            label="Gross"
                            value={currency.format(totals.grossAmount)}
                          />
                          <SummaryValue
                            label="Taxable"
                            value={currency.format(totals.taxableAmount)}
                          />
                          <SummaryValue
                            label="GST"
                            value={currency.format(totals.totalGst)}
                          />
                          <SummaryValue
                            label="TCS"
                            value={currency.format(totals.tcsAmount)}
                          />
                          <SummaryValue
                            label="Net Payable"
                            value={currency.format(totals.netPayable)}
                            strong
                          />
                        </div>
                        <div
                          className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,9rem),1fr))] gap-3 border-t pt-4"
                          aria-label="Receipt quantity and margin summary"
                        >
                          <SummaryValue
                            label="Lines"
                            value={String(lines.length)}
                          />
                          <SummaryValue
                            label="Paid stock units"
                            value={String(receiptSummary.paid)}
                          />
                          <SummaryValue
                            label="Free stock units"
                            value={String(receiptSummary.free)}
                          />
                          <SummaryValue
                            label="Received stock units"
                            value={String(receiptSummary.received)}
                          />
                          <SummaryValue
                            label="Indicative margin at MRP"
                            value={
                              receiptSummary.marginPercent === null
                                ? "Unknown"
                                : `${receiptSummary.marginPercent.toFixed(2)}%`
                            }
                          />
                        </div>
                        <div className="flex justify-end">
                          <PurchaseHelp label="Quantities and margin">
                            Quantities count each line’s declared stock units,
                            including free units, without multiplying by pack
                            contents. Margin is a percentage of sales at each
                            unit’s MRP before selling discounts: GST is excluded
                            from sales and purchase cost; TCS and rounding are
                            excluded. Missing MRP makes margin unknown.
                          </PurchaseHelp>
                        </div>
                        <ReportedAmountsEditor
                          id="invoice"
                          needsReview={totalsNeedReview}
                          values={originalAmounts}
                          labels={reportedHeaderAmounts}
                          disabled={
                            savedFormLocked ||
                            saving ||
                            extracting ||
                            processing
                          }
                          onChange={(key, value) =>
                            updateReportedAmount(key, value)
                          }
                        />
                      </div>
                    </PurchaseReviewSection>

                    {warnings.length > 0 && (
                      <div className="space-y-3">
                        {warnings.length > 0 && (
                          <Alert>
                            <AlertTriangle className="h-4 w-4" />
                            <AlertTitle>Warnings</AlertTitle>
                            <AlertDescription>
                              <ul className="list-disc pl-4 space-y-1">
                                {warnings.map((item) => (
                                  <li key={item}>{item}</li>
                                ))}
                              </ul>
                            </AlertDescription>
                          </Alert>
                        )}
                      </div>
                    )}
                  </fieldset>
                </section>
              </div>

              <aside className="space-y-5 min-w-0">
                {(unlinkedUploads.length > 0 || uploadListError) && (
                  <details className="rounded-lg border p-4">
                    <summary className="cursor-pointer text-sm font-medium">
                      Saved uploads ({unlinkedUploads.length})
                    </summary>
                    <CardHeader>
                      <CardTitle className="text-base">
                        Uploads awaiting invoice details
                      </CardTitle>
                      <CardDescription>
                        Originals stay saved even when extraction fails. Showing
                        the latest 20.
                      </CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-3">
                      {uploadListError && (
                        <p className="text-sm text-destructive">
                          Could not load saved uploads: {uploadListError}
                        </p>
                      )}
                      {unlinkedUploads.map((document) => (
                        <div
                          key={document.id}
                          className="space-y-2 rounded-md border p-3"
                        >
                          <OriginalDocumentLink document={document} />
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={
                              saving ||
                              extracting ||
                              processing ||
                              savedFormLocked
                            }
                            onClick={() => {
                              setSourceDocument(document);
                              setNotice(
                                "Original selected for this draft. Save draft links the file to the invoice.",
                              );
                            }}
                          >
                            Use for this draft
                          </Button>
                        </div>
                      ))}
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={loadUnlinkedUploads}
                      >
                        Refresh saved uploads
                      </Button>
                    </CardContent>
                  </details>
                )}

                {activeInvoice && !showIntakeHome && (
                  <details className="rounded-lg border p-4">
                    <summary className="cursor-pointer text-sm font-medium">
                      Saved invoice details
                    </summary>
                    <div className="mt-4 space-y-4">
                      {!!activeInvoice.documents?.length && (
                        <div className="space-y-2 text-sm">
                          <p className="font-medium">Original documents</p>
                          {activeInvoice.documents.map((document) => (
                            <OriginalDocumentLink
                              key={document.id}
                              document={document}
                            />
                          ))}
                        </div>
                      )}
                      {activeInvoice.stockCommitReference && (
                        <div className="rounded-md border px-3 py-2 text-sm">
                          <span className="text-muted-foreground">
                            Reference:{" "}
                          </span>
                          <span className="font-medium">
                            {activeInvoice.stockCommitReference}
                          </span>
                        </div>
                      )}

                      <div className="space-y-2">
                        <div className="flex items-center justify-between">
                          <h5 className="text-sm font-medium">Lines</h5>
                          <Badge variant="outline">
                            {activeInvoice.items?.length || 0}
                          </Badge>
                        </div>
                        <Table>
                          <TableHeader>
                            <TableRow>
                              <TableHead>Product</TableHead>
                              <TableHead className="text-right">Qty</TableHead>
                              <TableHead className="text-right">
                                Total
                              </TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {!activeInvoice.items?.length ? (
                              <TableRow>
                                <TableCell
                                  colSpan={3}
                                  className="h-16 text-center text-muted-foreground"
                                >
                                  No lines
                                </TableCell>
                              </TableRow>
                            ) : (
                              activeInvoice.items.map((item) => (
                                <TableRow key={item.id || item.lineNumber}>
                                  <TableCell>
                                    <div className="font-medium">
                                      {item.productName}
                                    </div>
                                    <div className="text-xs text-muted-foreground">
                                      {item.batchNumber} · Exp{" "}
                                      {item.expiryMonth}/{item.expiryYear}
                                    </div>
                                  </TableCell>
                                  <TableCell className="text-right">
                                    {numberFormat.format(
                                      (item.quantityPurchased || 0) +
                                        (item.freeQuantity || 0),
                                    )}
                                  </TableCell>
                                  <TableCell className="text-right">
                                    {currency.format(item.lineTotal || 0)}
                                  </TableCell>
                                </TableRow>
                              ))
                            )}
                          </TableBody>
                        </Table>
                      </div>

                      {activeInvoice.committedItems?.length ? (
                        <Alert>
                          <Send className="h-4 w-4" />
                          <AlertTitle>Committed Items</AlertTitle>
                          <AlertDescription>
                            {activeInvoice.committedItems.length} line
                            {activeInvoice.committedItems.length === 1
                              ? ""
                              : "s"}{" "}
                            posted to inventory.
                          </AlertDescription>
                        </Alert>
                      ) : null}
                    </div>
                  </details>
                )}
              </aside>
            </div>
          </div>
          {showSourcePreview && previewDocument && (
            <PurchaseSourcePreview
              key={previewDocument.id}
              document={previewDocument}
              targets={sourceTargets}
              selectedId={selectedSourceId}
              onSelect={(id) => selectSource(id, true)}
              canLocate={access.create}
            />
          )}
        </div>
        {activeInvoice && !showIntakeHome && <details className="border-t pt-4"><summary className="cursor-pointer py-2 font-medium">Invoice history and documents</summary><PurchaseDocumentActions invoice={activeInvoice} onRefresh={async () => { await refreshStockStatus(activeInvoice.id); }} onEdit={!savedFormLocked ? () => editSavedDraft(activeInvoice) : undefined} /></details>}
        {actionsShown && invoiceActions}
      </div>
    </PurchaseSourceContext.Provider>
    </PurchaseFieldReviewContext.Provider>
  );
}

const STEP_SETTLE_MS = 700;

const TOTALS_FIELD_ID = /^(?:invoice-reported-|(?:purchase-totals|trade-discount|special-discount|cash-discount|damage-adjustment|visibility-amount|credit-debit-adjustment|tcs-amount|rounding)$)/;

type FieldProps = React.InputHTMLAttributes<HTMLInputElement> & {
  id: string;
  label: string;
};

type LineTableColumn = "number" | "product" | "pack" | "unit" | "batch" | "expiry" | "paid" | "free" | "rate" | "mrp" | "discount" | "cgst" | "sgst" | "igst" | "total" | "checks" | "more";
/** Bill-line table columns, widths in rem. Fixed widths keep every value readable and the layout steady while staff type. */
const LINE_TABLE_COLUMNS: { key: LineTableColumn; label: string; width: number; numeric?: boolean }[] = [
  { key: "number", label: "#", width: 3 },
  { key: "product", label: "Product", width: 14 },
  { key: "pack", label: "Pack", width: 4.5 },
  { key: "unit", label: "Unit", width: 7 },
  { key: "batch", label: "Batch", width: 9 },
  { key: "expiry", label: "Expiry", width: 8.5 },
  { key: "paid", label: "Paid", width: 4.75, numeric: true },
  { key: "free", label: "Free", width: 4.25, numeric: true },
  { key: "rate", label: "Rate", width: 5.75, numeric: true },
  { key: "mrp", label: "MRP", width: 5.75, numeric: true },
  { key: "discount", label: "Disc %", width: 4.5, numeric: true },
  { key: "cgst", label: "CGST %", width: 4.75, numeric: true },
  { key: "sgst", label: "SGST %", width: 4.75, numeric: true },
  { key: "igst", label: "IGST %", width: 4.75, numeric: true },
  { key: "total", label: "Total", width: 7.5, numeric: true },
  { key: "checks", label: "Checks", width: 5.5 },
  { key: "more", label: "", width: 3 },
];
const LINE_TABLE_WIDTH = LINE_TABLE_COLUMNS.reduce((sum, column) => sum + column.width, 0);
/**
 * # and Product stay pinned on the left, Total, Checks and the details button on the right, so only the
 * middle values scroll sideways. Phones pin nothing: pinned columns would cover the whole screen.
 */
function lineTablePin(key: LineTableColumn, background: string, layer: string) {
  const left = { number: "md:left-0", product: "md:left-[3rem] md:border-r" } as Partial<Record<LineTableColumn, string>>;
  const right = { more: "lg:right-0", checks: "lg:right-[3rem]", total: "lg:right-[8.5rem] lg:border-l" } as Partial<Record<LineTableColumn, string>>;
  if (left[key]) return `md:sticky ${left[key]} ${layer} ${background}`;
  if (right[key]) return `lg:sticky ${right[key]} ${layer} ${background}`;
  return "";
}

function OriginalDocumentLink({ document }: { document: OriginalDocument }) {
  return (
    <a
      className="block break-words text-sm text-primary underline underline-offset-4"
      href={`/api/pharmacy/purchase-invoices/documents/${encodeURIComponent(document.id)}`}
      download={document.fileName}
    >
      Download original: {document.fileName} (
      {Math.max(1, Math.round(document.sizeBytes / 1024))} KB)
    </a>
  );
}

function ReportedAmountsEditor({
  id,
  needsReview = true,
  values,
  labels,
  disabled,
  onChange,
}: {
  id: string;
  needsReview?: boolean;
  values: Record<string, unknown> | null | undefined;
  labels: Record<string, string>;
  disabled: boolean;
  onChange: (key: string, value: string) => void;
}) {
  const disclosure = useReviewDisclosure(needsReview);
  const fields = Object.entries(labels).filter(
    ([key]) => values?.[key] !== undefined && values?.[key] !== null,
  );
  if (!fields.length) return null;
  return (
    <details {...disclosure} className="rounded-md border p-3">
      <summary className="cursor-pointer text-sm font-medium">
        Amounts read from invoice
      </summary>
      <div className="mt-3 grid grid-cols-1 sm:grid-cols-3 gap-3">
        {fields.map(([key, label]) => (
          <Field
            key={key}
            id={`${id}-reported-${key}`}
            label={`Reported ${label}`}
            type="number"
            min="0"
            step="0.01"
            value={String(values?.[key] ?? "")}
            disabled={disabled}
            onChange={(event) => onChange(key, event.target.value)}
          />
        ))}
      </div>
    </details>
  );
}

function Field({ id, label, className, ...props }: FieldProps) {
  const source = useContext(PurchaseSourceContext);
  const tone = usePurchaseFieldTone(id);
  return (
    <div className={`${className ?? ""} ${CHECK_STOP_RING}`}>
      <div className="flex flex-wrap items-center gap-2">
        <Label htmlFor={id}>{label}</Label>
        <PurchaseFieldStatus id={id} />
        <SourceFieldLink id={id} label={label} />
      </div>
      <Input
        id={id}
        {...props}
        aria-invalid={tone === "error" || undefined}
        aria-describedby={tone ? `${id}-review-state` : undefined}
        className={`${tone ? reviewColors[tone] : ""} ${source.enabled && source.selectedId === id ? "outline-2 outline-info" : ""}`}
      />
    </div>
  );
}

function StockUnitField({ id, value, locked, onChange }: { id: string; value: string; locked: boolean; onChange: (unit: string) => void }) {
  const source = useContext(PurchaseSourceContext);
  const tone = usePurchaseFieldTone(id);
  const storedText = locked && value.trim() && !stockUnitFor(value) ? value.trim() : undefined;
  const className = `w-full rounded-md ${tone ? reviewColors[tone] : ""} ${source.enabled && source.selectedId === id ? "outline-2 outline-info" : ""}`;
  return (
    <div className={CHECK_STOP_RING}>
      <div className="flex flex-wrap items-center gap-2">
        <Label htmlFor={id}>Stock unit</Label>
        <PurchaseFieldStatus id={id} />
        <SourceFieldLink id={id} label="Stock unit" />
      </div>
      {storedText ? (
        <Input id={id} value={storedText} readOnly aria-describedby={tone ? `${id}-review-state` : undefined} className={className} />
      ) : (
        <NativeSelect
          id={id}
          value={stockUnitLabel(value) ?? ""}
          onChange={event => onChange(event.target.value)}
          aria-invalid={tone === "error" || undefined}
          aria-describedby={tone ? `${id}-review-state` : undefined}
          className={className}
        >
          <option value="">Choose a unit</option>
          {STOCK_UNITS.map(unit => <option key={unit.stored} value={unit.label}>{unit.label}</option>)}
        </NativeSelect>
      )}
    </div>
  );
}

function ReadOnlyAmount({ label, value }: { label: string; value: number }) {
  return (
    <div>
      <Label>{label}</Label>
      <div className="flex h-9 items-center rounded-md border bg-muted px-3 text-sm font-medium">
        {currency.format(value || 0)}
      </div>
    </div>
  );
}

/**
 * @cc [owner:nareshshah139,label:accessibility] purchase-summary-full-values
 * Receipt summary amounts and quantities MUST remain fully visible without ellipses when the
 * containing panel narrows or text is enlarged. Supporting explanations may use help tooltips.
 */
function SummaryValue({
  label,
  value,
  strong,
}: {
  label: string;
  value: string;
  strong?: boolean;
}) {
  return (
    <div className="rounded-md border px-3 py-2">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p
        className={`break-words text-base tabular-nums ${strong ? "font-semibold" : "font-medium"}`}
      >
        {value}
      </p>
    </div>
  );
}
