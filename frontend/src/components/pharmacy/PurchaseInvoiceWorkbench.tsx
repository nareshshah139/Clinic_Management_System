"use client";

import { displayUtcDate, displayClinicDate } from '@/lib/date-display';
import { Spinner } from '@/components/ui/spinner';
import { assessCatalogue, catalogueFieldLabels, catalogueFingerprint, sameCatalogueRequest, type CatalogueAssessment, type CatalogueRequest, type CatalogueRow } from '@/lib/purchase-invoice-catalogue';
import { PurchaseDocumentActions } from "@/components/inventory/PurchaseDocumentActions";
import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  FileSearch,
  RefreshCw,
  Send,
} from "lucide-react";
import { PurchaseSourcePreview } from "./PurchaseSourcePreview";
import {
  HEADER_SOURCE_IDS,
  LINE_SOURCE_IDS,
  sourceFieldLabel,
  type SourceTarget,
} from "@/lib/purchase-invoice-source";
import {
  PurchaseProductDetails,
  type PurchaseProductCatalog,
} from "./PurchaseProductDetails";
import { PurchaseManualMatchSearch } from "./PurchaseManualMatchSearch";
import { PurchaseSupplierReview } from "./PurchaseSupplierReview";
import { usePurchaseSuppliers } from "./usePurchaseSuppliers";
import { usePurchaseSource } from "./usePurchaseSource";
import { parseLearnedCorrections, undoConflicts, type LearnedCorrection } from "@/lib/purchase-learning";
import { PurchaseScanProgress } from "./PurchaseScanProgress";
import { suggestedFixes, type SuggestedFix } from "@/lib/purchase-suggested-fixes";
import { resolvedServerIssues } from "@/lib/purchase-current-issues";
import { AgreedTermHint, useAgreedTerms } from "./AgreedTerms";
import { ReviewStatus, reviewColors } from "@/components/ui/ReviewStatus";
import { PurchaseHelp } from "./PurchaseHelp";
import { ReviewTable, type ReviewTableHandle } from "./review-table/ReviewTable";
import type { CosmeticCreateGroup } from "@/lib/purchase-product-kind";
import {
  focusPurchaseField,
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
  buildDraftPayload,
  calculateReceiptSummary,
  calculateTotals,
  draftWarnings,
  preserveInvoiceTotals as preservePrintedTotals,
  reportedAmountErrors as printedAmountErrors,
  validateDraft,
} from "@/lib/purchase-review/calc";
import {
  defaultHeader as newHeader, emptyLine as newLine, formString, lineFromExtracted as readLine, loadReview, reviewReducer,
  type ExtractedPurchaseLine, type LocalId, type Printed, type ReviewAction, type ReviewLoad,
} from "@/lib/purchase-review/model";
import { REVIEW_POLICY, nextStep, pendingFlags, reviewRows, rowStatus, submission, totalsView, type ReviewContext, type ReviewedDraft } from "@/lib/purchase-review/checks";
import { decodeEvidence, encodeEvidence } from "@/lib/purchase-review/persist";
import { usePurchasePermissions } from "@/hooks/usePurchasePermissions";
import { apiClient } from "@/lib/api";
import { handleUnauthorizedRedirect } from "@/lib/authRedirect";
import { getErrorMessage } from "@/lib/utils";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useConfirm, usePrompt } from "@/components/ui/confirm-dialog";
import { NativeSelect } from '@/components/ui/native-select';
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

type ImportAttemptOutcome = { attemptId?: string; outcome?: string; invoiceId?: string | null };

function liveImportAgreesWithAttempt(data: OcrExtractionResponse, attempt: ImportAttemptOutcome, attemptId: string) {
  if (attempt.attemptId !== attemptId) return false;
  if (data.automation?.status === "NOT_SAVED") return attempt.outcome === "NO_STOCK_WRITTEN" && attempt.invoiceId === null;
  if (data.automation?.status === "DUPLICATE") return ["DRAFT_SAVED", "STOCK_COMMITTED"].includes(attempt.outcome || "") && !!data.invoice?.id && attempt.invoiceId === data.invoice.id;
  return false;
}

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

/** The line values a confirmed catalogue match writes back. */
function linePatchValues(patch: NonNullable<MasterConfirmationResponse["linePatch"]>): Partial<LineForm> {
  const values: Partial<LineForm> = { recordPackOnProduct: patch.recordPackOnProduct ? formString(patch.recordPackOnProduct) : undefined };
  for (const key of ["productName", "manufacturer", "packSize", "packUnitType", "mrp", "purchaseRate"] as const) {
    if (patch[key] !== undefined) values[key] = formString(patch[key]);
  }
  return values;
}

function defaultHeader(): HeaderForm {
  return newHeader(todayInput());
}

function emptyLine(serialNumber: number): LineForm {
  return newLine(makeLocalId(), serialNumber, nextExpiryYear());
}

function lineFromExtracted(item: ExtractedPurchaseLine, index: number): LineForm {
  return readLine(item, index, emptyLine(index + 1));
}

function freshLoad(header: HeaderForm = defaultHeader()): ReviewLoad {
  return { header, lines: [emptyLine(1)], headerFlags: [] };
}

/** Printed amounts in the reading's own shape (items in line order), which saved drafts and the source viewer use. */
function reportedFromPrinted(printed: Printed, lines: readonly LineForm[]): Record<string, unknown> {
  return { ...printed.header, items: lines.map(line => ({ ...printed.lines[line.localId] })) };
}

/** Evidence kept in this tab belongs to the saved revision it was verified on, or to the unsaved draft. */
const evidenceRevision = (revision: string | null | undefined) => revision || "unsaved";
const reviewRecordUrl = (invoiceId: string) => `/inventory/workspace/intake/review/${encodeURIComponent(invoiceId)}`;

const NO_ROWS: CatalogueRow[] = [];

const COSMETIC_CATALOG = { productKind: "COSMETIC", category: "Cosmetic", composition1: "", dosageForm: "", strength: "", requiresPrescription: false } as const;

function masterActionLabel(action: MasterStatus["action"]) {
  return action === "MATCH_EXISTING" ? "Matched" : "Created";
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
 * A row MUST show Verified only after the reviewer verifies it at its current values, or while the server reports the
 * invoice reviewed or committed. A row with an unresolved error MUST stay red, and its Verify MUST stay disabled. Empty
 * OCR flags MUST NOT make a row green. Any change to a verified row's values or product resolution, by an edit, an
 * inline fix, a bill-wide pick, or after saving or recovering a draft, MUST return the row to needs verification and
 * show the verified value struck through. Confirming final approval MUST NOT invalidate a current successful catalogue
 * check. An unknown stock outcome or a stale revision MUST suppress that global success state.
 */
/**
 * @cc [owner:nareshshah139,label:product] invoice-verification-summary
 * Only a server-confirmed stock commit may show the final step as complete. Zero OCR flags MUST NOT imply human
 * verification. A missing printed total MUST stay unknown. A difference above one paise MUST be shown with its amount.
 * Linked receipts MUST name the final action Post bill.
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
 * Scan-summary warnings MUST reflect unresolved header checks. Checks on a row verified at its current values MUST
 * disappear from the summary, including after draft recovery, without erasing the original extraction flags.
 */
/**
 * @cc [owner:nareshshah139,label:product;security] purchase-conflict-visible-recovery
 * Recognized save conflicts MUST show their blocker and authorized saved invoice identity and status.
 * Opening the existing invoice MUST retain attempted edits and re-read it before offering corrections.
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
  const [review, dispatchReview] = useReducer(reviewReducer, undefined, () => loadReview(freshLoad()));
  const { header, lines } = review;
  /** Products created from this bill's lines since it was loaded; the cosmetic shortcut may look past them. */
  const [createdProducts, setCreatedProducts] = useState<ReadonlySet<string>>(() => new Set());
  const noteCreated = (responses: readonly MasterConfirmationResponse[]) => {
    const ids = responses.filter(response => response.action === "CREATE_NEW").map(response => response.drug.id);
    if (ids.length) setCreatedProducts(current => new Set([...current, ...ids]));
  };
  const loadInto = (input: ReviewLoad) => {
    setCreatedProducts(new Set());
    dispatchReview({ type: "load", input });
  };
  const [editingId, setEditingId] = useState<string | null>(null);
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
  const [ocrFiles, setOcrFiles] = useState<File[]>([]);
  const [additionalSourceIds, setAdditionalSourceIds] = useState<string[]>([]);
  const [ocrFile, setOcrFile] = useState<File | null>(null);
  const [ocrSummary, setOcrSummary] = useState<
    OcrExtractionResponse["extraction"] | null
  >(null);
  const [masterMatches, setMasterMatches] = useState<MasterMatch[]>([]);
  const [masterConfirming, setMasterConfirming] = useState<string | null>(null);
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
  const latestReview = useRef(review);
  latestReview.current = review;
  /** Product recovery lands on the first line whose product check is not ready, or on the line given. */
  const focusProductMatching = (lineId?: string, search = false) => requestAnimationFrame(() => {
    const current = latestReview.current;
    const index = lineId ? current.lines.findIndex(line => line.localId === lineId) : current.lines.findIndex(line => current.products[line.localId]?.state !== "ready");
    const line = current.lines[index];
    if (line) focusPurchaseField(search ? `purchase-product-search-${index + 1}` : `${line.localId}-product`);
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
    local: { header: HeaderForm; lines: LineForm[]; amounts: Record<string, unknown>; flags: string[]; learned: LearnedCorrection[] };
    saved: PurchaseInvoice;
  } | null>(null);
  const [pendingMismatch, setPendingMismatch] = useState<{
    attempt: PurchaseAttempt; match: MasterMatch; candidate: MasterCandidate; line: LineForm; mismatches: string[]; reference?: string;
  } | null>(null);
  /** A refusal from a group create, shown once the product check that linking the other lines started has answered. */
  const heldMismatch = useRef<NonNullable<typeof pendingMismatch> | null>(null);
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
  const [wholeBill, setWholeBill] = useState(false);
  const tableRef = useRef<ReviewTableHandle>(null);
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
  const [error, setError] = useState<string | null>(null);
  /** Lines with their flags as read, the shape sessionStorage and the intake payload keep. */
  const linesAsRead = useMemo(() => lines.map(line => ({ ...line, ocrFlags: (review.flags.lines[line.localId] ?? []).join(", ") })), [lines, review.flags.lines]);
  const reported = useMemo(() => reportedFromPrinted(review.printed, lines), [review.printed, lines]);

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
        const revision =
          saved.draftServerRevision || saved.originalAmounts?.updatedAt || null;
        loadInto({
          header: saved.header,
          lines: saved.lines,
          headerFlags: splitFlags(saved.headerFlags || "") || [],
          headerLearned: parseLearnedCorrections(saved.headerLearned),
          reported: saved.originalAmounts,
          revision: evidenceRevision(revision),
          evidence: decodeEvidence(saved.evidence),
        });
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
        setDraftServerRevision(revision);
        recoveredRevision.current = revision;
        setRevisionChecking(!!saved.editingId);
        initializedReceipt.current = saved.workflowReceiptId || null;
        recoveredIntake.current = saved.serverDraft?.id || null;
        setAdditionalSourceIds(saved.additionalSourceIds || []);
        setWorkflowReceiptId(saved.workflowReceiptId || "");
        setServerDraft(saved.serverDraft || null);
        draftRequestKey.current = saved.draftRequestKey || "";
        setSourceDocument(saved.sourceDocument || null);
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
          lines: linesAsRead,
          editingId,
          draftServerRevision,
          headerFlags: review.flags.header.join(", "),
          headerLearned: review.headerLearned,
          evidence: encodeEvidence(review, evidenceRevision(draftServerRevision)),
          ocrSummary,
          originalAmounts: reported,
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
    review,
    linesAsRead,
    header,
    editingId,
    ocrSummary,
    reported,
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
    for (const [field, value] of Object.entries(changes)) reviewDispatch({ type: "edit", ref: { row: "header", field: field as "distributorName" }, value: String(value ?? "") });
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

  const IDENTITY_CELLS = new Set(["productName", "packSize", "packUnitType"]);
  /**
   * Every change the table makes goes through here: it drops the approval, catalogue answers and
   * pending writes that belonged to the earlier values, as an edit in the old form did.
   */
  const reviewDispatch = (action: ReviewAction) => {
    if (action.type === "undoLearning") {
      const values = action.scope === "header" ? header : lines.find(line => line.localId === action.scope);
      if (!values) return;
      void Promise.resolve(confirmUndoOverEdits(values, action.correction)).then(ok => {
        if (!ok) return;
        invalidatePending();
        setManualReviewCandidateId(null);
        if (action.scope !== "header") { setMasterMatches([]); setMasterStatuses({}); }
        dispatchReview(action);
      });
      return;
    }
    if (action.type !== "verify" && action.type !== "unverify") {
      invalidatePending();
      setManualReviewCandidateId(null);
    }
    dispatchReview(action);
    if (action.type === "removeLine" || (action.type === "edit" && action.ref.row !== "header" && action.ref.row !== "totals" && IDENTITY_CELLS.has(action.ref.field))) {
      setMasterMatches([]);
      setMasterStatuses({});
    }
    if (action.type === "edit" && action.ref.row === "header") {
      if (action.ref.field === "goodsReceivedDate") setReviewDate(action.value);
      if (action.ref.field === "billType" && action.value.trim().toUpperCase() === "CASH") dispatchReview({ type: "edit", ref: { row: "header", field: "dueDate" }, value: "" });
    }
  };

  const resetDraft = (start: HeaderForm = defaultHeader()) => {
    invalidatePending();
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

    setSourceDocument(null);
    loadInto(freshLoad(start));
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
    overrides: Partial<HeaderForm> = {},
    revision: string | null = null,
  ) => {
    invalidatePending();

    const defaults = defaultHeader();
    setShowIntakeHome(false);
    setManualReviewCandidateId(null);
    setActiveInvoice(null);
    setEditingId(null);
    setDraftServerRevision(null);
    setRevisionConflict(null);
    setRevisionChecking(false);
    recoveredInvoiceId.current = null;
    recoveredRevision.current = null;
    const extractedLines = Array.isArray(draft.items) ? draft.items : [];
    loadInto({
      header: {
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
        ...overrides,
      },
      lines: extractedLines.length ? extractedLines.map(lineFromExtracted) : [emptyLine(1)],
      headerFlags: purchaseBlockingIssues(draft.ocrFlags || extraction?.flags || []),
      headerLearned: parseLearnedCorrections(draft.learnedCorrections),
      reported: draft as Record<string, unknown>,
      revision,
    });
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
    const id = lines[lineIndex]?.localId;
    if (!patch || !id) return;
    reviewDispatch({ type: "productResolved", id, resolution: { state: "unchecked" }, patch: linePatchValues(patch) });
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
      const held = heldMismatch.current;
      heldMismatch.current = null;
      if (held && attemptCurrent(held.attempt)) setPendingMismatch(held);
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
    setProductFocus({ request: catalogue.request, lineIndex: row.lineIndex, productId: row.resolution.product.id, field: row.resolution.missingFields[0], focus });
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
      if (action === "CREATE_NEW") noteCreated([response]);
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

  /**
   * Creates one cosmetic product for every identical line of the group, then links the others to it through the server's
   * match. A line the server reports as a different product stays unresolved behind the mismatch warning.
   */
  const createCosmeticGroup = async (group: CosmeticCreateGroup) => {
    if (!access.create || !access.catalogDetails || masterConfirming !== null) return;
    const indexes = group.localIds.map(id => lines.findIndex(line => line.localId === id)).filter(index => index >= 0);
    if (!indexes.length) return;
    const attempt = captureAttempt();
    const request = ++matchRequest.current;
    setMasterConfirming("cosmetic");
    setNotice(null);
    setError(null);
    const confirmed: [number, MasterConfirmationResponse][] = [];
    let refused: { index: number; drug: MasterDrug; mismatches: string[]; reference?: string } | undefined;
    try {
      const created = await apiClient.confirmPharmacyPurchaseMaster<MasterConfirmationResponse>({ action: "CREATE_NEW", catalog: COSMETIC_CATALOG, item: linePayload(lines[indexes[0]]) });
      if (!attemptCurrent(attempt) || request !== matchRequest.current) return;
      confirmed.push([indexes[0], created]);
      for (const index of indexes.slice(1)) {
        try {
          confirmed.push([index, await apiClient.confirmPharmacyPurchaseMaster<MasterConfirmationResponse>({ action: "MATCH_EXISTING", drugId: created.drug.id, item: linePayload(lines[index]) })]);
        } catch (err) {
          const conflict = err as { status?: number; body?: { code?: string; mismatches?: unknown[] } };
          if (conflict.status !== 409 || conflict.body?.code !== "PURCHASE_PRODUCT_MISMATCH") throw err;
          refused ??= { index, drug: created.drug, reference: purchaseRecovery(err, attempt).reference,
            mismatches: Array.isArray(conflict.body.mismatches) ? conflict.body.mismatches.filter((value): value is string => typeof value === "string") : [] };
        }
        if (!attemptCurrent(attempt) || request !== matchRequest.current) return;
      }
      const covered = confirmed.map(([index]) => index + 1);
      setNotice(`Created ${created.drug.name} as cosmetic / skin care for ${covered.length === 1 ? "line" : "lines"} ${covered.join(", ")}. Stock has not changed.`);
    } catch (err) {
      if (attemptCurrent(attempt)) captureRecovery(err, attempt);
    } finally {
      if (attemptCurrent(attempt)) {
        setMasterConfirming(null);
        noteCreated(confirmed.map(([, response]) => response));
        for (const [index, response] of confirmed) applyLinePatch(index, response.linePatch);
        if (confirmed.length) setMasterStatuses(current => ({ ...current, ...Object.fromEntries(confirmed.map(([index, response]) => [index, { action: response.action, drug: response.drug, message: response.message }])) }));
        const match = refused && masterMatches.find(entry => entry.lineIndex === refused?.index);
        if (refused && match) {
          // Linking the other lines starts a new edit and a product check that clears warnings, so the warning and its
          // retry belong to that edit and wait for the check.
          const mismatch = { attempt: captureAttempt(), reference: refused.reference, match: structuredClone(match), line: { ...lines[refused.index] }, mismatches: refused.mismatches,
            candidate: { drug: structuredClone(refused.drug), score: 0, confidence: "LOW" as const, mismatches: refused.mismatches } };
          if (mismatch.attempt.generation === attempt.generation) setPendingMismatch(mismatch);
          else heldMismatch.current = mismatch;
        }
      }
    }
  };

  /**
   * @cc [owner:nareshshah139,label:product;state] catalogue-save-and-recheck
   * Saving details MUST invalidate approval before PATCH, refresh every occurrence of the saved
   * product and recheck current lines without invoice or stock writes. Stale completions MUST NOT
   * alter another editor. Failed saves MUST retain form entries; failed checks MUST offer check-only retry.
   */
  const saveProductDetails = async (drug: MasterDrug, catalog: PurchaseProductCatalog): Promise<string | null | undefined> => {
    if (!access.editProduct) return 'Product-edit permission is required to correct this saved product.';
    if (catalogueTimer.current) clearTimeout(catalogueTimer.current);
    const request = { ...catalogueIdentityRef.current, generation: editorGeneration.current, sequence: ++catalogueSequence.current };
    const sourceLines = lines;
    setCatalogue({ state: 'pending', request });

    setMasterConfirming(`edit:${drug.id}`);
    setProductFocus(null);
    setError(null);
    let updated: MasterDrug;
    try {
      updated = await apiClient.patch<MasterDrug>(`/pharmacy/purchase-invoices/master-records/${drug.id}`, catalog);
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
      sessionStorage.setItem(recoveryKey, JSON.stringify({ ...stored, version: 1, header, lines: linesAsRead,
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
      sessionStorage.setItem(recoveryKey, JSON.stringify({ ...stored, version: 1, header, lines: linesAsRead,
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
        sessionStorage.setItem(recoveryKey, JSON.stringify({ ...stored, version: 1, header, lines: linesAsRead,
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

      applyExtractedDraft(draft, data.extraction, data.masterMatches, automate ? {} : { goodsReceivedDate: importReceivedDate });
      attempt = captureAttempt();
      if (!automate) {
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

  /** The final gate: every row verified at its current values, totals agreeing, nothing left the reviewer cannot settle. */
  const prepareReviewedDraft = (): ReviewedDraft | null => {
    const result = submission(review, reviewCtx);
    setValidationErrors(result.errors);
    if (!result.draft) { focusActionFeedback(); return null; }
    return result.draft;
  };

  /**
   * @cc [owner:nareshshah139,label:product] saved-review-evidence-write
   * After a draft save, verified rows MUST be saved under `review:<invoiceId>`, keyed to the revision that save
   * returned. A failed write MUST NOT fail the save and MUST be reported, so rows reopen needing verification.
   */
  const keepReviewEvidence = async (invoice: PurchaseInvoice, state: typeof review) => {
    const record = encodeEvidence(state, invoice.updatedAt || "");
    if (!record.rows.some(row => row.verified)) return true;
    if (!invoice.updatedAt) return false;
    try {
      const saved = await apiClient.get<{ record: { version: number } | null }>(reviewRecordUrl(invoice.id));
      await apiClient.post("/inventory/workspace/intake", { requestKey: `review:${invoice.id}`, invoiceId: invoice.id, version: saved?.record?.version, documentIds: [], payload: record });
      return true;
    } catch {
      return false;
    }
  };
  /**
   * @cc [owner:nareshshah139,label:state] saved-review-evidence-read
   * Opening a saved invoice MUST read the review record saved beside it for any user who can read purchases. A missing,
   * unreadable or stale record, or one that arrives after the editor moved on, MUST change no row.
   */
  const restoreSavedEvidence = (invoiceId: string) => {
    if (!access.read) return;
    const generation = editorGeneration.current;
    apiClient
      .get<{ record: { payload: unknown } | null }>(reviewRecordUrl(invoiceId))
      .then(saved => {
        if (mounted.current && generation === editorGeneration.current) dispatchReview({ type: "restoreEvidence", record: decodeEvidence(saved?.record?.payload) });
      })
      .catch(() => {});
  };

  /**
   * @cc [owner:nareshshah139,label:product] draft-review-intent
   * Ordinary draft saves MUST preserve pending checks and row verifications and stay stock neutral. A confirmed
   * submission MUST supply its values and checks to the same revision-checked save without reading newer state.
   */
  const saveDraft = async (confirmed?: ReviewedDraft) => {
    if (!access.create || saveLock.current || extracting || draftWriteBlocked)
      return;
    setNotice(null);
    setError(null);
    const pending = pendingFlags(review, reviewCtx);
    const submitted = confirmed || {
      header,
      lines: lines.map(line => ({ ...line, ocrFlags: (pending.lines[line.localId] ?? []).join(", ") })),
      headerFlags: pending.header,
      printed: review.printed,
    };
    const errors = [
      ...validateDraft(submitted.header, submitted.lines),
      ...printedAmountErrors(submitted.printed, submitted.lines),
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
        ...preservePrintedTotals(
          buildDraftPayload(submitted.header, submitted.lines),
          submitted.printed,
          submitted.lines,
        ),
        expectedUpdatedAt: editingId
          ? draftServerRevision || undefined
          : undefined,
        ocrFlags: submitted.headerFlags,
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
      const checksKept = await keepReviewEvidence(created, review);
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
      setSourceDocument(created.documents?.[0] || sourceDocument);
      void loadUnlinkedUploads();
      setNotice(
        created.status === "STOCK_COMMITTED" || created.stockCommittedAt
          ? `Invoice ${created.invoiceNumber}: ${purchaseInvoiceStatusLabel(created)}.`
          : `Invoice ${created.invoiceNumber} saved. Stock not added. Check the bill before adding stock.${checksKept ? "" : " Row checks were not saved, so rows will need verifying again when this bill is reopened."}`,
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
    invalidatePending();
    setCatalogueIssue(false);
    applyExtractedDraft({
      ...invoice,
      invoiceDate: dateInputFromIso(invoice.invoiceDate),
      goodsReceivedDate: dateInputFromIso(invoice.goodsReceivedDate),
      dueDate: dateInputFromIso(invoice.dueDate),
      ocrFlags: invoice.ocrFlags || [],
    } as ExtractedPurchaseDraft, undefined, undefined, {}, invoice.updatedAt || null);
    restoreSavedEvidence(invoice.id);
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
          lines: linesAsRead,
          editingId,
          draftServerRevision,
          headerFlags: review.flags.header.join(", "),
          headerLearned: review.headerLearned,
          evidence: encodeEvidence(review, evidenceRevision(draftServerRevision)),
          ocrSummary,
          originalAmounts: reported,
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
    loadInto({
      header: p.header,
      lines: p.lines,
      headerFlags: splitFlags(p.headerFlags || "") || [],
      headerLearned: parseLearnedCorrections(p.headerLearned),
      reported: p.originalAmounts,
      revision: evidenceRevision(revision),
      evidence: decodeEvidence(p.evidence),
    });
    setEditingId(p.editingId || null);
    setOcrSummary(p.ocrSummary || null);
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
    } else {
      setRevisionConflict(null);
      restoreSavedEvidence(invoice.id);
    }
  };
  /**
   * @cc [owner:nareshshah139,label:state] purchase-comparison-preserves-local
   * Reading a comparison MUST NOT replace fields or advance the saved revision. Only an explicit choice MAY adopt the compared record; local corrections MUST retain the selected saved identity and original receipt/document links.
   */
  const compareSavedInvoice = async (id: string, mode: 'duplicate' | 'stale') => {
    if (!access.read || unknownStockInvoiceId) return;
    const request = ++comparisonRequest.current;
    const attempt = captureAttempt();
    const local = structuredClone({ header, lines: linesAsRead, amounts: reported, flags: review.flags.header, learned: review.headerLearned });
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
      loadInto({
        header: { ...local.header, invoiceNumber: saved.invoiceNumber, distributorGstin: saved.distributorGstin, distributorName: saved.distributorName, source: saved.source as SourceType || 'MANUAL' },
        lines: local.lines.map(line => ({ ...line, ocrSourceRef: undefined })),
        headerFlags: local.flags,
        headerLearned: local.learned,
        reported: local.amounts,
      });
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
        loadInto({
          header: {
            ...defaultHeader(),
            distributorName: supplier?.name || "",
            distributorGstin: receipt.supplierGstin || "",
            goodsReceivedDate: receipt.payload.date || todayInput(),
          },
          headerFlags: [],
          lines: receipt.payload.lines.map((l: any, i: number) => ({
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
        });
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
   * Invalid, upload-only or unknown checks, rows not verified at their current values, historical holds, missing
   * permissions and stale revisions MUST block posting.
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
    const confirmedReviewDate = reviewDate;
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
          goodsReceivedDate: confirmedReviewDate,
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
  const catalogueRows = catalogue.state === 'assessed' && catalogueCurrent(catalogue.request) ? catalogue.rows : NO_ROWS;
  // The table reads catalogue answers from the review, where a change of product turns a verified row red.
  useEffect(() => {
    for (const row of catalogueRows) {
      if (JSON.stringify(review.products[row.localId]) !== JSON.stringify(row.resolution)) dispatchReview({ type: "productResolved", id: row.localId, resolution: row.resolution });
    }
  }, [catalogueRows, review.products]);
  const supplierGstin = !activeInvoice || editingSelectedInvoice ? header.distributorGstin : activeInvoice.distributorGstin;
  const agreedTerms = useAgreedTerms(supplierGstin, lines.map((line, index) => {
    const row = catalogueRows.find(candidate => candidate.localId === line.localId);
    const catalogueDrugId = row && 'product' in row.resolution ? row.resolution.product.id : undefined;
    return { productName: line.productName, drugId: masterStatuses[index]?.drug.id ?? catalogueDrugId };
  }));
  const catalogueReady = catalogueRows.length === lines.length && catalogueRows.length > 0 && catalogueRows.every(row => row.resolution.state === 'ready');
  const catalogueBlockers = catalogueRows.filter(row => row.resolution.state !== 'ready');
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
  const sourceAmounts: Record<string, unknown> | null = viewingSavedInvoice ? activeInvoice : reported;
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


  const showSupplierReview =
    !activeInvoice ||
    (!stockAdded && !["REVIEWED", "CANCELLED"].includes(activeInvoice.status));
  const editingChecks =
    !savedFormLocked && (!activeInvoice || editingSelectedInvoice);
  const reviewSuppliers = supplierDirectory.loaded && !supplierDirectory.loading && !supplierDirectory.loadError ? supplierDirectory.suppliers : null;
  // Saved issues the table cannot settle row by row stay with the server: products (the live catalogue check), totals
  // (the totals rows) and the automatic-intake-only exceptions.
  const rowIssueKey = editingSelectedInvoice
    ? activeIssues.filter(raw => {
      const issue = purchaseReviewIssue(raw);
      return !manualReviewOnlyIssue(raw) && issue.key !== "header:supplier-match" && !["product", "totals", "manual"].includes(issue.category || "");
    }).join("\n")
    : "";
  const baseCtx = useMemo<ReviewContext>(() => ({
    policy: REVIEW_POLICY,
    // Only someone who can save a supplier is asked to: the check would otherwise block review-only users.
    suppliers: access.saveSupplier && editingChecks ? reviewSuppliers : null,
    serverIssues: rowIssueKey ? rowIssueKey.split("\n") : [],
  }), [access.saveSupplier, editingChecks, reviewSuppliers, rowIssueKey]);
  const pending = useMemo(() => pendingFlags(review, baseCtx), [review, baseCtx]);
  const liveFixes = useMemo(() => editingChecks && access.create && !draftWriteBlocked && !stockStatusUnknown
    ? suggestedFixes({
      header, headerFlags: pending.header, headerLearned: review.headerLearned,
      lines: lines.map(line => ({ line, flags: pending.lines[line.localId] ?? [] })),
      printedAmounts: reported, totals, catalogue: catalogueRows, masterMatches, matchedLines: new Set(Object.keys(masterStatuses).map(Number)),
      suppliers: reviewSuppliers, canSaveSupplier: !!access.saveSupplier, today: todayInput(),
    })
    : [], [editingChecks, access.create, access.saveSupplier, draftWriteBlocked, stockStatusUnknown, header, lines, pending, review.headerLearned, reported, totals, catalogueRows, masterMatches, masterStatuses, reviewSuppliers]);
  // A picked bill-wide fix no longer differs from the cells, so it drops out of the live list; keep showing it for undo.
  const pickedFixes = useRef(new Map<string, SuggestedFix>());
  const reviewCtx = useMemo<ReviewContext>(() => {
    for (const fix of liveFixes) pickedFixes.current.set(fix.id, fix);
    const kept = Object.keys(review.billWide).filter(id => !liveFixes.some(fix => fix.id === id)).flatMap(id => pickedFixes.current.get(id) ?? []);
    return { ...baseCtx, fixes: [...kept, ...liveFixes] };
  }, [baseCtx, liveFixes, review.billWide]);
  const rowsLeft = reviewRows(review).filter(row => rowStatus(review, row, reviewCtx) === "open").length;
  const totalsCheck = totalsView(review);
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
      (!pending.header.length &&
        Object.values(pending.lines).every(flags => !flags.length))) &&
    !!reviewDate;
  const savedTotalsResolved = editingChecks && activeIssues.length > 0
    ? resolvedServerIssues(activeIssues, preservePrintedTotals(buildDraftPayload(header, lines), review.printed, lines))
    : new Set<string>();
  const coveredOcrKeys = new Set([
    ...review.flags.header.map(flag => purchaseReviewIssue(flag).key),
    ...lines.flatMap((line, index) => (review.flags.lines[line.localId] ?? []).map(flag => purchaseReviewIssue(flag, index).key)),
    ...(editingSelectedInvoice ? (activeInvoice?.ocrFlags || []).map(flag => purchaseReviewIssue(flag).key) : []),
    ...(editingSelectedInvoice ? (activeInvoice?.items || []).flatMap((item, index) => (item.ocrFlags || []).map(flag => purchaseReviewIssue(flag, index).key)) : []),
  ]);
  const correctionIssues = uniquePurchaseReviewIssues(activeIssues.filter(issue => !savedTotalsResolved.has(issue) && !manualReviewOnlyIssue(issue)))
    .filter(issue => !coveredOcrKeys.has(issue.key) && issue.key !== "header:supplier-match");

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
   * Switching an incomplete reading to manual entry MUST clear extracted values, prior checks and row verifications,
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
    resetDraft({ ...defaultHeader(), source: 'MANUAL' });
    setSourceDocument(original); setAdditionalSourceIds(originals);
    setActiveInvoice(saved); setEditingId(id); setDraftServerRevision(revision); setWorkflowReceiptId(receipt);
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
          <Button variant="outline" disabled={busy} onClick={() => { const id = pendingMismatch.line.localId; setPendingMismatch(null); focusProductMatching(id, true); }}>Choose another product</Button>
          <Button variant="outline" disabled={busy} onClick={() => { const id = pendingMismatch.line.localId; setPendingMismatch(null); focusPurchaseField(`${id}-product`); }}>Correct invoice details</Button>
          <Button variant="ghost" disabled={busy || !access.create} onClick={() => confirmMasterLine(pendingMismatch.match, 'MATCH_EXISTING', pendingMismatch.candidate, undefined, pendingMismatch.attempt)}>Confirm this match</Button>
        </div>
        <p className="text-sm text-muted-foreground">Confirm only after checking both products and pack details against the original invoice.</p>
      </div>}
      {!comparison && !pendingMismatch && !unknownStockInvoiceId && recoveryIssues.length > 0 && <ul className="space-y-2">{recoveryIssues.map(issue => <li key={issue.key} className="space-y-1 text-sm">{recovery && <><p>{issue.message}</p><p className="text-muted-foreground">{issue.help}</p></>}{issue.category !== 'historical' && purchaseRecoveryTarget(issue, lines.map(line => line.localId)) && access.create && !savedFormLocked && <Button size="sm" variant="outline" disabled={busy} onClick={() => focusRecoveryIssue(issue)}>Correct {issue.lineIndex === undefined ? issue.label : `line ${issue.lineIndex + 1} ${issue.label}`}</Button>}</li>)}</ul>}
      {fallbackActions.length > 0 && <div className="flex flex-wrap gap-2">{fallbackActions}</div>}
    </section>
  );

  const confirmLabel = access.commit ? postingLabel : "Confirm reviewed values & mark reviewed";
  const finalErrors = submission(review, reviewCtx).errors;
  const postingBlocker = stockStatusUnknown
    ? "Refresh stock status before continuing."
    : draftWriteBlocked
      ? "Reload the saved invoice to resolve the revision conflict before posting."
      : historicalStockHold
        ? "An inventory administrator must check this bill against opening stock before posting."
        : !access.review || !access.create
          ? "Confirming this invoice requires create and review permissions."
          : !catalogueReady
            ? "Resolve the product checks before adding stock."
            : rowsLeft
              ? `${rowsLeft} ${rowsLeft === 1 ? "row" : "rows"} to verify`
              : finalErrors.length > 0
                ? finalErrors[0]
                : !reviewDate
                  ? "Enter the goods received date before adding stock."
                  : null;
  const step = nextStep(review, reviewCtx);
  const stepLabel = step.kind === "final" ? confirmLabel : step.label;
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
    if (step.kind === "final") void saveAndPostInvoice(access.commit);
    else tableRef.current?.goTo(step);
  };
  const verifiedCount = reviewRows(review).length - rowsLeft;
  const differingTotals = totalsCheck.comparisons.filter(entry => entry.state === "differs").map(entry => TOTALS_LABEL[entry.key]);
  const progress = `${verifiedCount} of ${reviewRows(review).length} rows verified · ${totalsCheck.agree && !totalsCheck.issues.length ? "totals agree" : differingTotals.length ? `totals differ: ${differingTotals.join(", ")}` : totalsCheck.lineDiffs.length ? "line amounts differ" : "totals need checking"}`;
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
  const sourceView = usePurchaseSource(showSourcePreview ? previewDocument?.id : undefined);
  const tableSource = showSourcePreview && previewDocument
    ? { documentId: previewDocument.id, map: sourceView.map, pages: sourceView.pages, loadPage: sourceView.loadPage }
    : undefined;
  const tableLocked = draftWriteBlocked || stockStatusUnknown || stockAdded || (!!activeInvoice && (!editingSelectedInvoice || ["REVIEWED", "STOCK_COMMITTED", "CANCELLED"].includes(activeInvoice.status)));
  const tableAccess = {
    edit: access.create && !savedFormLocked,
    verify: access.review,
    catalogDetails: !!access.catalogDetails && access.create,
    sourceHighlights: !!access.sourceHighlights && access.read,
  };
  const matchesByLine = useMemo(() => lines.map((_, index) => masterMatches.find(match => match.lineIndex === index)), [lines, masterMatches]);
  const [creatingProduct, setCreatingProduct] = useState<string | null>(null);
  const openCreateNew = (id: LocalId) => {
    const index = lines.findIndex(line => line.localId === id);
    setCreatingProduct(id);
    requestAnimationFrame(() => focusPurchaseField(`product-${index}-new-kind`));
  };
  const saveSupplier = async ({ name, gstNumber }: { name: string; gstNumber: string }) => {
    if (!access.saveSupplier || savingSupplier) return;
    setSavingSupplier(true);
    setError(null);
    try {
      await supplierDirectory.create(name, gstNumber);
      setManualReviewCandidateId(null);
      setNotice(`Supplier ${name} saved. Stock has not changed.`);
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setSavingSupplier(false);
    }
  };
  /** Fix choices that need the server: a saved product to link, or a supplier to save. */
  const chooseFix = (fix: SuggestedFix, choice: number) => {
    const patch = fix.choices[choice]?.patch;
    if (patch?.target === "product") void confirmMasterLine(matchesByLine[patch.lineIndex] ?? patch.match, "MATCH_EXISTING", patch.candidate, undefined, captureAttempt());
    else if (patch?.target === "new-supplier") void saveSupplier({ name: patch.name, gstNumber: patch.gstNumber });
  };
  const lineDetail = (id: LocalId) => {
    const index = lines.findIndex(line => line.localId === id);
    const line = lines[index];
    const match = matchesByLine[index];
    if (!line) return null;
    const status = masterStatuses[index];
    const best = match && match.recommendedAction !== "CREATE_NEW" ? match.candidates[0] : undefined;
    const exactProduct = match?.catalogueResolution && "product" in match.catalogueResolution ? match.catalogueResolution.product : undefined;
    const savedProduct = exactProduct || status?.drug || best?.drug;
    const open = !status && !!match && review.products[id]?.state !== "ready";
    return (
      <div className="space-y-2 pt-1 text-sm">
        <AgreedTermHint term={agreedTerms.termFor(index)} line={line} />
        {match && access.create && savedProduct && access.catalogDetails && (
          <details open={productFocus?.productId === savedProduct.id || (!!savedProduct.catalogIssues?.length && (status || match.recommendedAction === "MATCH_EXISTING")) ? true : undefined}>
            <summary className="cursor-pointer font-medium">Check or correct saved product details</summary>
            {!!savedProduct.catalogIssues?.length && (
              <p role="alert" className="my-2 text-destructive">
                Complete the saved product details: {savedProduct.catalogIssues.join(", ")}. Choose the correct product kind if this is a cosmetic or consumable.
              </p>
            )}
            {access.editProduct ? (
              <PurchaseProductDetails
                key={`${catalogueIdentity.scope}:${catalogueIdentity.invoiceId || "new"}:${id}:${JSON.stringify(savedProduct)}`}
                id={`product-${index}-edit`}
                product={savedProduct}
                missingFields={match.catalogueResolution?.state === "incomplete" ? match.catalogueResolution.missingFields : []}
                saveLabel="Save details and recheck invoice"
                savedMessage="Product details saved. The product cell shows the new check."
                disabled={busy || masterConfirming !== null}
                onSave={catalog => saveProductDetails(savedProduct, catalog)}
              />
            ) : (
              <p className="mt-2">Staff with product-edit permission must correct this saved record.</p>
            )}
          </details>
        )}
        {open && access.create && (access.catalogDetails ? (
          <details open={creatingProduct === id || undefined} onToggle={event => { if (!event.currentTarget.open && creatingProduct === id) setCreatingProduct(null); }}>
            <summary className="cursor-pointer">Create new item</summary>
            <PurchaseProductDetails
              id={`product-${index}-new`}
              createLabel="Create new item"
              invoiceKind={line.productKind || ""}
              onKindChange={kind => reviewDispatch({ type: "productResolved", id, resolution: review.products[id] ?? { state: "unchecked" }, patch: { productKind: kind || undefined } })}
              disabled={editsLocked}
              saveDisabled={masterRefreshing}
              onSave={catalog => confirmMasterLine(match, "CREATE_NEW", undefined, catalog)}
            />
          </details>
        ) : (
          <p>Product creation requires the updated backend. Reload after the update completes.</p>
        ))}
        {open && access.create && (
          <div data-purchase-local-controls>
            <PurchaseManualMatchSearch
              key={`manual-match:${id}`}
              lineNumber={index + 1}
              disabled={busy || masterConfirming !== null}
              onSelect={drug => { void confirmMasterLine(match, "MATCH_EXISTING", { drug, score: 0, confidence: "LOW" }); }}
            />
          </div>
        )}
      </div>
    );
  };
  const headerDetail = showSupplierReview ? (
    <PurchaseSupplierReview
      name={header.distributorName}
      gstNumber={header.distributorGstin}
      directory={supplierDirectory}
      canLoad={access.create || access.read}
      canSave={!!access.saveSupplier}
      canEdit={!!access.editSupplier}
      offered={liveFixes.some(fix => fix.choices[0]?.patch?.target === "new-supplier")}
      readOnly={!editingChecks}
      disabled={editsLocked}
      nextAction={postingLabel}
      onChange={(distributorName, distributorGstin) => updateHeaderFields({ distributorName, distributorGstin })}
      onSaved={() => setManualReviewCandidateId(null)}
      onBusy={setSavingSupplier}
      onEdit={activeInvoice && access.create && !savedFormLocked ? () => editSavedDraft(activeInvoice) : undefined}
    />
  ) : null;
  const totalsDetail = (
    <div className="space-y-3 pt-2">
      <p className="max-w-prose text-muted-foreground">
        Trade, special, cash, damage, visibility and credit/debit amounts are reported summaries already included in line
        taxable values. To change the payable, adjust the line discounts or scheme amounts. TCS and rounding apply to the bill total.
      </p>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,9rem),1fr))] gap-3">
        <SummaryValue label="Gross" value={currency.format(totals.grossAmount)} />
        <SummaryValue label="Taxable" value={currency.format(totals.taxableAmount)} />
        <SummaryValue label="GST" value={currency.format(totals.totalGst)} />
        <SummaryValue label="TCS" value={currency.format(totals.tcsAmount)} />
        <SummaryValue label="Net Payable" value={currency.format(totals.netPayable)} strong />
      </div>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,9rem),1fr))] gap-3 border-t pt-3" aria-label="Receipt quantity and margin summary">
        <SummaryValue label="Lines" value={String(lines.length)} />
        <SummaryValue label="Paid stock units" value={String(receiptSummary.paid)} />
        <SummaryValue label="Free stock units" value={String(receiptSummary.free)} />
        <SummaryValue label="Received stock units" value={String(receiptSummary.received)} />
        <SummaryValue label="Indicative margin at MRP" value={receiptSummary.marginPercent === null ? "Unknown" : `${receiptSummary.marginPercent.toFixed(2)}%`} />
      </div>
      <PurchaseHelp label="Quantities and margin">
        Quantities count each line’s declared stock units, including free units, without multiplying by pack contents.
        Margin is a percentage of sales at each unit’s MRP before selling discounts: GST is excluded from sales and purchase
        cost; TCS and rounding are excluded. Missing MRP makes margin unknown.
      </PurchaseHelp>
    </div>
  );

  /**
   * @cc [owner:nareshshah139,label:product] purchase-primary-names-next-step
   * While a bill is edited the actions bar MUST stay in reach. Its main button MUST name and perform the next step. It
   * reads "Next to verify · N left" while any row needs verification, and jumps to the next red row and focuses its first
   * red cell. It reads "Check totals" while totals disagree. Then it shows the existing final action. Only the final
   * action may save for review or post. One activation MUST NOT run two steps, and a press on the bar straight after a
   * step changes MUST NOT take focus from where that step put it. Under 640 px wide the bar MUST stay near 120 px tall,
   * with guidance on one truncated line and a full-width main button, and the last row MUST still scroll clear of it.
   * While pinned, the bar MUST sit flush with the bottom of the window: the page's scroll padding MUST NOT leave a band
   * below it where page content shows.
   */
  const stepButton = (
    <Button key={step.kind} data-purchase-next-step={step.kind} className="h-auto min-h-10 max-w-full whitespace-normal aria-disabled:opacity-50 max-sm:flex-1 max-sm:py-1"
      onClick={runStep} disabled={busy || (step.kind === "final" && !!postingBlocker)} aria-disabled={stepSettling || undefined}
      aria-busy={step.kind === "final" ? busy : undefined} aria-label={step.kind === "final" ? confirmLabel : undefined}
      aria-describedby="purchase-posting-guidance" aria-keyshortcuts={step.kind === "next-row" ? "J" : undefined}>
      {busy && step.kind === "final" && <Spinner className="h-4 w-4 " />}
      {stepLabel}
    </Button>
  );
  const guidance = duplicateRefusal || stockAdded || stockStatusUnknown || activeInvoice?.status === "CANCELLED" ? ""
    : activeInvoice?.status === "REVIEWED" ? (!access.commit ? "Saves review; stock stays unchanged." : linkedReceipt ? "Posts bill; no stock added again." : "")
    : editingChecks || (canReview && !access.create) ? (step.kind === "final" && postingBlocker && editingChecks ? postingBlocker : `${progress}${step.kind === "final" && !access.commit ? " · saves review; stock stays unchanged" : step.kind === "final" && linkedReceipt ? " · posts bill; no stock added again" : ""}`)
    : "";
  const invoiceActions = (
    <section aria-label="Invoice actions" className="sticky -bottom-4 z-20 space-y-1 md:-bottom-6 border-t bg-background py-2 sm:py-3" onMouseDown={event => { if (stepSettling) event.preventDefault(); }}>
      {duplicateRefusal && <div role="alert" className="flex flex-wrap items-center gap-2">
        <ReviewStatus tone="error">Nothing added</ReviewStatus>
        <span className="text-sm">{duplicateRefusal.existingInvoice ? `Already on ${duplicateRefusal.existingInvoice.invoiceNumber} · ${purchaseInvoiceStatusLabel(duplicateRefusal.existingInvoice)}` : 'Already on a saved invoice'}</span>
      </div>}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <p id="purchase-posting-guidance" role="status" className="min-w-0 flex-1 truncate text-sm empty:hidden max-sm:order-2 max-sm:basis-full max-sm:text-xs max-sm:leading-tight" title={guidance || undefined}>{guidance}</p>
        <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-2 empty:hidden max-sm:order-1 max-sm:flex-1 max-sm:flex-nowrap">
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
            rowsLeft ? stepButton : <Button onClick={reviewInvoice} disabled={busy}>Mark Reviewed</Button>
          ) : !activeInvoice || editingSelectedInvoice ? (
            <>
              {step.kind === "next-row" && <Button type="button" variant="ghost" className="max-sm:hidden" aria-keyshortcuts="K" disabled={busy} onClick={() => tableRef.current?.walk(-1)}>Previous</Button>}
              {stepButton}
            </>
          ) : (
            <Button disabled={!access.create || busy} onClick={() => editSavedDraft(activeInvoice)}>Review issues</Button>
          )}
          {!stockAdded && !savedFormLocked && !duplicateRefusal && (!activeInvoice || editingSelectedInvoice) && (
            <Button variant="outline" className="max-sm:shrink-0" disabled={editsLocked || draftWriteBlocked} onClick={() => {
              const errors = [...validateDraft(header, lines), ...printedAmountErrors(review.printed, lines)];
              setValidationErrors(errors);
              return errors.length ? saveIncompleteDraft() : saveDraft();
            }}>Save draft</Button>
          )}
          {(processOption || moreOptionsHeld.length > 0) && <details className="relative shrink-0 text-sm">
            <summary className="cursor-pointer py-2 max-sm:list-none max-sm:[&::-webkit-details-marker]:hidden" aria-label="More options"><span className="max-sm:sr-only">More options</span><span aria-hidden="true" className="px-1 text-lg leading-none sm:hidden">⋯</span></summary>
            <div className="absolute right-0 bottom-full z-10 w-72 space-y-2 rounded-md border bg-background p-3">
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
    <>
      {confirmDialog}
      {reasonDialog}
      <div
        onChangeCapture={event => {
          const target = event.target as HTMLElement;
          if (target.closest('[data-purchase-local-controls], [data-purchase-catalogue-editor], [data-review-table]')) return;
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
              <Button variant="ghost" onClick={() => setWholeBill(true)}>
                Whole bill
              </Button>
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

        <div>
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
                {ocrSummary && !showIntakeHome && !savedFormLocked && (pagesExcluded || pending.header.length > 0) && (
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
                    {pending.header.length ? (
                      <div className="mt-2 flex flex-wrap gap-2">
                        {pending.header.map((flag) => (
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
                  id="purchase-line-items"
                  tabIndex={-1}
                  hidden={showIntakeHome || (!hasDraftContent && !manualEntry)}
                  aria-label="Invoice details and products"
                  data-review-table
                  className="min-w-0 space-y-2"
                >
                  {(catalogue.state === "failed" || catalogueRows.some(row => row.resolution.state === "unchecked")) && editingChecks && (
                    <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
                      <span>{catalogue.state === "failed" && catalogue.productSaved ? "Product details saved. Invoice check could not finish. Retry the check without saving again." : "Invoice products could not be checked. Retry the check before final review."}</span>
                      {(access.create || access.review) && <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => refreshMasterMatches()}>Retry product check</Button>}
                    </div>
                  )}
                  <fieldset disabled={editsLocked} className="min-w-0">
                    <ReviewTable
                      ref={tableRef}
                      state={review}
                      dispatch={reviewDispatch}
                      ctx={reviewCtx}
                      access={tableAccess}
                      locked={tableLocked}
                      source={tableSource}
                      matches={matchesByLine}
                      createdProducts={createdProducts}
                      mismatches={pendingMismatch ? { [pendingMismatch.line.localId]: "These look like different products. Compare them under Finish this purchase." } : undefined}
                      title={[header.distributorName, header.invoiceNumber, `${lines.length} ${lines.length === 1 ? "line" : "lines"}`].filter(Boolean).join(" · ")}
                      newLine={() => emptyLine(lines.length + 1)}
                      productChecking={catalogue.state === "pending" || (catalogue.state === "unchecked" && canCheckCatalogue)}
                      onWholeBill={focus => { if (focus) setSelectedSourceId(focus); setWholeBill(true); }}
                      onSaveSupplier={savingSupplier ? undefined : saveSupplier}
                      onFixChoice={chooseFix}
                      onCreateCosmetic={group => void createCosmeticGroup(group)}
                      onCreateNew={openCreateNew}
                      onCompleteDetails={id => { const row = catalogueRows.find(entry => entry.lineIndex === lines.findIndex(line => line.localId === id)); if (row) openCatalogueDetails(row); }}
                      onConfirmMatch={(id, candidate) => { const index = lines.findIndex(line => line.localId === id); const match = matchesByLine[index]; if (match) void confirmMasterLine(match, "MATCH_EXISTING", candidate); }}
                      lineDetail={lineDetail}
                      headerDetail={headerDetail}
                      totalsDetail={totalsDetail}
                    />
                  </fieldset>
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
        </div>
        {activeInvoice && !showIntakeHome && <details className="border-t pt-4"><summary className="cursor-pointer py-2 font-medium">Invoice history and documents</summary><PurchaseDocumentActions invoice={activeInvoice} onRefresh={async () => { await refreshStockStatus(activeInvoice.id); }} onEdit={!savedFormLocked ? () => editSavedDraft(activeInvoice) : undefined} /></details>}
        {actionsShown && invoiceActions}
      </div>
      {showSourcePreview && previewDocument && (
        <Dialog open={wholeBill} onOpenChange={setWholeBill}>
          <DialogContent className="max-w-[min(1100px,calc(100%-2rem))] sm:max-w-[min(1100px,calc(100%-2rem))]">
            <DialogTitle>Whole bill</DialogTitle>
            <PurchaseSourcePreview
              key={previewDocument.id}
              document={previewDocument}
              targets={sourceTargets}
              selectedId={selectedSourceId}
              onSelect={setSelectedSourceId}
              canLocate={access.create}
            />
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}

const STEP_SETTLE_MS = 700;

const TOTALS_LABEL: Record<string, string> = { grossAmount: "Gross", taxableAmount: "Taxable", totalCgst: "CGST", totalSgst: "SGST", totalIgst: "IGST", totalGst: "GST", netPayable: "Net payable" };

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
