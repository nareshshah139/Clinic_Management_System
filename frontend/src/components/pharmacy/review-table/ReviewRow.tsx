"use client";
import type { ComponentProps, ReactNode } from "react";
import { Check, ChevronDown, ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { gstinOf, gstinValid } from "@/lib/gstin";
import type { CatalogueResolution } from "@/lib/purchase-invoice-catalogue";
import type { LineForm, MasterCandidate, MasterMatch } from "@/lib/purchase-invoice-types";
import { calculateLine, reportedHeaderAmounts } from "@/lib/purchase-review/calc";
import { openChecks, totalsView, zeroGstOffered, type CellView, type OpenCheck, type ReviewContext, type RowStatus } from "@/lib/purchase-review/checks";
import { HEADER_CELLS, LINE_CELLS, TOTALS_CELLS, cellDomId, type CellRef, type HeaderCell, type LineCell, type ReviewState, type RowId, type TotalsCell } from "@/lib/purchase-review/model";
import type { CosmeticCreateGroup } from "@/lib/purchase-product-kind";
import { STOCK_UNITS } from "@/lib/stock-unit";
import { ProductCell } from "./ProductCell";
import { FIX_BUTTON, LINK_BUTTON, ReviewCell, amount, cellWhy, whyId, type InlineChoice } from "./ReviewCell";
import { DETAIL_CELL, DETAIL_GRID, ReadOnlyValue, RowDetail } from "./RowDetail";

export type ReviewAccess = {
  /** Create permission: edit cells, pick fixes, add and remove lines. */
  edit: boolean;
  /** Review permission: Verify. */
  verify: boolean;
  /** Create new item and the cosmetic shortcut. */
  catalogDetails: boolean;
  /** View crop and Whole bill. */
  sourceHighlights: boolean;
};

/** What the server says of a saved bill that nobody may change any more. */
export type Settled = "reviewed" | "committed" | "cancelled";
/** A row's status as shown: the review's own, or the server's for a settled bill. */
export type RowShow = RowStatus | Settled;
const SETTLED_WORDS: Record<Settled, string> = { reviewed: "Reviewed", committed: "Posted", cancelled: "Cancelled" };
const isSettled = (status: RowShow | "agree" | "differ"): status is Settled => status in SETTLED_WORDS;

/** What every row needs from the table: the review, its derived views, and the table's own open crop and details. */
export type RowUi = {
  state: ReviewState;
  ctx: ReviewContext;
  access: ReviewAccess;
  status: Readonly<Record<string, RowShow>>;
  /** Set for a bill the server reports reviewed, posted or cancelled: rows show that, and no cell is hot. */
  settled?: Settled;
  view: (ref: CellRef) => CellView;
  choices: (view: CellView) => InlineChoice[];
  edit: (ref: CellRef, value: string) => void;
  choose: (choice: InlineChoice) => void;
  undoLearned: (ref: CellRef, view: CellView) => void;
  enter: (ref: CellRef) => void;
  crop: string | null;
  canCrop: boolean;
  toggleCrop: (row: string) => void;
  cropPanel: (row: string) => ReactNode;
  detailOpen: (row: string) => boolean;
  setDetail: (row: string, open: boolean) => void;
  /** Verifies a row; `fromKeys` is a press of a focused Verify by Enter or Space. */
  verify: (row: RowId, fromKeys?: boolean) => void;
  /** Whether a product check is running, so an unchecked product reads as checking rather than not checked. */
  productChecking: boolean;
  /** The signed-in user, so a row they verified reads "by you" and anyone else's reads with that person's name. */
  userId?: string;
  unverify: (row: RowId) => void;
  /** Gives or takes back a line's explicit 0% GST confirmation. */
  confirmZeroGst: (row: string, confirmed: boolean) => void;
};

/**
 * Column tracks in em of the table's own text size, so a larger text setting widens them. A fixed track fits a typical value
 * on one line: a 12-character batch and its 13-character fix, a 5-digit quantity, a rate of "12,345.50", a line total of
 * "17,48,12,280.00". The line status fits Crop beside Verify with the status above them. Each grid's minimum fits the
 * 64em at which the table switches to the phone layout; the product (and the header's flexible cells) take the rest.
 * A header date fits a blank "dd/mm/yyyy" in the red cell's heavier text (7em), Bill Type fits "Credit" and each word of
 * its fixes, and the supplier leaves its check message 8em. Below 70em the header's status and buttons move under its
 * cells, across the row, so the cells keep that room at a laptop's 1280px. On a phone narrower than 30em three cells
 * cannot each hold a blank date, so the header pairs its dates and Bill Type two to a line.
 */
export const LINE_GRID = "grid-cols-[1.6em_1.8em_minmax(11em,1fr)_10em_4.8em_3.9em_3.3em_5.7em_4.5em_9em_8.2em]";
const HEADER_GRID = "grid-cols-[1.6em_1.8em_minmax(8em,1.2fr)_minmax(10.6em,1fr)_minmax(8em,1.2fr)_minmax(7em,.75fr)_minmax(7em,.75fr)_minmax(6.6em,.75fr)_minmax(7em,.75fr)] @min-[70em]:grid-cols-[1.6em_1.8em_minmax(8em,1.2fr)_minmax(10.6em,1fr)_minmax(8em,1.2fr)_minmax(7em,.75fr)_minmax(7em,.75fr)_minmax(6.6em,.75fr)_minmax(7em,.75fr)_minmax(9.2em,1.4fr)]";
const TOTALS_GRID = "grid-cols-[1.6em_1.8em_minmax(5.5em,.6fr)_repeat(5,minmax(7.5em,1fr))_minmax(9em,1.6fr)]";

const ROW_BUTTON = "inline-flex min-h-[1.75em] h-auto py-px items-center whitespace-nowrap rounded-md border bg-background px-2 text-[calc(0.75rem+var(--app-text-increase))] @max-[64em]:min-h-10 @max-[64em]:w-10 @max-[64em]:justify-center @max-[64em]:rounded-lg @max-[64em]:px-0 @max-[64em]:font-semibold";

export function rowShell(status: RowShow | "agree" | "differ") {
  const green = status === "verified" || status === "entered" || status === "agree" || status === "reviewed" || status === "committed";
  return cn(
    "relative border-b border-border outline-none last:border-b-0 focus:z-[1] focus:shadow-[inset_0_0_0_2px_var(--ring)]",
    "before:absolute before:inset-y-0 before:left-0 before:z-[1] before:w-1 before:content-['']",
    status === "cancelled" ? "bg-muted/40 before:bg-muted-foreground/40" : green ? "bg-success-soft/45 before:bg-success" : "bg-destructive-soft/35 before:bg-destructive",
  );
}

function cellProps(ui: RowUi, ref: CellRef, spec: { label: string; ids: readonly string[]; money?: "amount" | "price" }, extra: Partial<ComponentProps<typeof ReviewCell>> = {}): ComponentProps<typeof ReviewCell> {
  const view = ui.view(ref);
  const line = ref.row !== "header" && ref.row !== "totals";
  return {
    id: cellDomId(ref),
    aliases: line ? spec.ids.slice(1).map(id => `${ref.row}-${id}`) : undefined,
    label: spec.label,
    view,
    row: ref.row,
    field: ref.field,
    readOnly: !ui.access.edit,
    choices: ui.access.edit ? ui.choices(view) : [],
    onEdit: value => ui.edit(ref, value),
    onChoose: ui.choose,
    onUndoLearned: ui.access.edit && view.learned ? () => ui.undoLearned(ref, view) : undefined,
    onEnter: () => ui.enter(ref),
    money: spec.money,
    ...extra,
  };
}

type ActionsProps = {
  ui: RowUi;
  row: RowId;
  name: string;
  checks: readonly OpenCheck[];
  layout: "header" | "line";
};

/** Who verified a row, as its status names them: "you" for a verification made in this tab or stamped with the user. */
export function verifierName(by: { id: string; name?: string } | undefined, userId: string | undefined) {
  return !by || by.id === userId ? "you" : by.name || "another user";
}

/**
 * @cc [owner:nareshshah139,label:accessibility] review-line-status-compact
 * On a desktop line row the status MUST sit above Crop and Verify in one narrow column. While checks are open it MUST
 * show a red mark and the count of open checks, with "Needs verification" kept for screen readers; otherwise it MUST show
 * its words, and a verified row MUST name its verifier ("by you" or "by" and a name) and say when it was verified with
 * its crop. Checks that belong to no cell MUST show under the row's cells, not in the status column.
 */
/**
 * @cc [owner:nareshshah139,label:accessibility] review-verify-keyboard
 * A row's Verify MUST be in the Tab order while the row can be verified, after its cells, named "Verify header" or
 * "Verify line N"; a Verify that cannot be pressed MUST be disabled and so skipped by Tab. Verifying from the keyboard
 * MUST leave focus on the verified row, so Tab goes on into it and J walks on to the next row that needs verification.
 */
/**
 * @cc [owner:nareshshah139,label:accessibility] review-status-whole
 * A row's status, its verifier's name and its checks MUST wrap inside their column or strip at every width and text
 * size, never pushed past either edge of it. Below 70em the header's status and buttons MUST sit under its cells.
 */
function RowActions({ ui, row, name, checks, layout }: ActionsProps) {
  const status = ui.status[row];
  const verified = status === "verified";
  const green = verified || status === "entered" || status === "reviewed" || status === "committed";
  const counted = !verified && checks.length > 0;
  const line = layout === "line";
  const evidence = ui.state.evidence[row]?.verified;
  const blockers = checks.map(check => check.message);
  const cropButton = ui.canCrop && (
    <button type="button" tabIndex={-1} aria-label="View crop" aria-pressed={ui.crop === row} onClick={() => ui.toggleCrop(row)}
      className={cn(ROW_BUTTON, ui.crop === row && "border-primary bg-primary text-primary-foreground", layout === "line" && "@max-[64em]:order-4")}>
      Crop
    </button>
  );
  const verifyButton = ui.access.verify && !verified && (
    <button type="button" aria-label={`Verify ${name}`} disabled={!!checks.length} title={blockers.length ? `Resolve first: ${blockers.join(", ")}` : undefined} onClick={event => ui.verify(row, event.detail === 0)}
      className={cn(ROW_BUTTON, "font-semibold hover:border-success-border hover:bg-success-soft disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-background", layout === "line" && "@max-[64em]:order-[18]")}>
      <span className="@max-[64em]:hidden">Verify</span><Check aria-hidden="true" className="size-4 @min-[64em]:hidden" />
    </button>
  );
  const undo = ui.access.verify && verified && (
    <button type="button" tabIndex={-1} className={cn(LINK_BUTTON, layout === "line" && "@max-[64em]:order-[21] @max-[64em]:ml-6")} aria-label={`Mark ${name} as needing verification again`} onClick={() => ui.unverify(row)}>undo</button>
  );
  const statusText = (
    <span className={cn(
      "mr-auto min-w-0 pt-0.5 text-[calc(0.71875rem+var(--app-text-increase))] font-semibold leading-tight @max-[64em]:mr-0 @max-[64em]:pt-0 @max-[64em]:pl-6 @max-[64em]:text-[calc(0.6875rem+var(--app-text-increase))]",
      status === "cancelled" ? "text-muted-foreground" : green ? "text-success-text" : "text-destructive",
      line ? "@min-[64em]:basis-full @max-[64em]:order-[20] @max-[64em]:basis-full" : "@max-[64em]:order-2 @max-[64em]:col-span-full",
    )}>
      <i aria-hidden="true" className={cn("mr-1 inline-block size-2.5 rounded-[2px] align-[-1px]", status === "cancelled" ? "bg-muted-foreground/40" : green ? "bg-success" : "bg-destructive")} />
      <span className={cn(line && counted && "@min-[64em]:sr-only")}>{isSettled(status) ? SETTLED_WORDS[status] : verified ? "Verified" : status === "entered" ? "Entered" : "Needs verification"}</span>
      {(verified || counted) && (
        <small className={cn(
          "@max-[64em]:inline @max-[64em]:text-[calc(0.6875rem+var(--app-text-increase))] @max-[64em]:font-semibold @max-[64em]:text-inherit @max-[64em]:before:content-['_·_']",
          counted && line ? "text-[calc(0.71875rem+var(--app-text-increase))]" : "text-[calc(0.65625rem+var(--app-text-increase))] font-normal text-muted-foreground",
          line ? !counted && "before:content-['_·_']" : "block",
        )}>
          {verified ? <>by {verifierName(evidence?.by, ui.userId)}{evidence?.crop && <> · <span>with crop</span></>}</> : `${checks.length} open`}
        </small>
      )}
      {!line && !verified && checks.some(check => !check.cell) && (
        <small className="block whitespace-normal text-[calc(0.65625rem+var(--app-text-increase))] font-normal text-destructive-text @max-[64em]:text-[calc(0.6875rem+var(--app-text-increase))]">
          {checks.filter(check => !check.cell).map(check => check.message).join(" · ")}
        </small>
      )}
    </span>
  );
  if (!line) {
    return (
      <div className="flex min-w-0 flex-wrap items-start justify-end-safe gap-1.5 pt-1 pr-2 @max-[70em]:col-[3/-1] @max-[70em]:pb-1 @max-[70em]:pl-[5px] @max-[64em]:contents">
        {statusText}
        <div className="flex items-start gap-1.5 @max-[64em]:order-1 @max-[64em]:col-start-[-2] @max-[64em]:justify-end">{cropButton}{verifyButton}{undo}</div>
      </div>
    );
  }
  return (
    <div className="flex min-w-0 flex-wrap content-start items-start justify-end-safe gap-x-1 gap-y-0.5 pt-0.5 pr-1.5 @max-[64em]:contents">
      {statusText}{cropButton}{verifyButton}{undo}
    </div>
  );
}

/** Line cells too narrow to hold a check message; the row shows their messages under its cells. */
const NARROW_CELLS: ReadonlySet<LineCell> = new Set(["expiry", "quantityPurchased", "freeQuantity", "purchaseRate", "gst"]);

const lineSpec = (field: LineCell) => LINE_CELLS.find(spec => spec.field === field)!;
const totalsSpec = (field: TotalsCell) => TOTALS_CELLS.find(spec => spec.field === field)!;
const DATES = new Set<HeaderCell>(["invoiceDate", "goodsReceivedDate", "dueDate"]);
const BILL_TYPES = [{ value: "CASH", label: "Cash" }, { value: "CREDIT", label: "Credit" }];
const ROW_HEADER_CELLS = HEADER_CELLS.filter(spec => spec.place === "row");

export function HeaderRow({ ui, detail, onSaveSupplier }: { ui: RowUi; detail?: ReactNode; onSaveSupplier?: (supplier: { name: string; gstNumber: string }) => void }) {
  const { state, ctx } = ui;
  const checks = ui.settled ? [] : openChecks(state, "header", ctx);
  const gstin = gstinOf(state.header.distributorGstin);
  const saved = ctx.suppliers?.find(supplier => gstin ? gstinOf(supplier.gstNumber) === gstin : supplier.name.trim().toUpperCase() === state.header.distributorName.trim().toUpperCase());
  const newSupplier = (ctx.fixes ?? []).find(fix => fix.choices[0]?.patch?.target === "new-supplier");
  const patch = newSupplier?.choices[0]?.patch;
  const offer = !saved && !!onSaveSupplier && ui.access.edit && patch?.target === "new-supplier" && gstinValid(patch.gstNumber) ? patch : undefined;
  /** The supplier fix carries the GSTIN repaired by its check digit; saving it writes that GSTIN into the row first. */
  const repair = offer && offer.gstNumber !== gstin ? offer.gstNumber : undefined;
  const save = () => {
    if (!offer) return;
    if (repair) ui.edit({ row: "header", field: "distributorGstin" }, repair);
    onSaveSupplier?.({ name: state.header.distributorName.trim(), gstNumber: offer.gstNumber });
  };
  const open = ui.detailOpen("header");

  const cell = (spec: (typeof ROW_HEADER_CELLS)[number]) => {
    const ref: CellRef = { row: "header", field: spec.field };
    const base = cellProps(ui, ref, spec, {
      caption: spec.label,
      kind: DATES.has(spec.field) ? "date" : spec.field === "billType" ? "select" : "text",
      options: spec.field === "billType" ? BILL_TYPES : undefined,
      className: cn("@min-[64em]:my-0.5", spec.field === "distributorName" && "@max-[64em]:col-span-full", spec.field === "distributorGstin" && "@max-[64em]:col-span-2 @max-[30em]:col-span-4",
        spec.field === "invoiceNumber" && "@max-[30em]:col-span-2", (DATES.has(spec.field) || spec.field === "billType") && "@max-[30em]:col-span-3", "@max-[64em]:order-3"),
    });
    if (spec.field === "distributorName") {
      base.choices = base.choices?.filter(choice => choice.fix !== newSupplier);
      base.extra = saved ? <span className="text-[calc(0.71875rem+var(--app-text-increase))] text-success-text">✓ saved supplier</span>
        : offer && !repair ? <button type="button" tabIndex={-1} className={FIX_BUTTON} title={newSupplier!.notes.join(" · ")} onClick={save}>Save as new supplier</button> : undefined;
    }
    if (spec.field === "distributorGstin") {
      if (repair) {
        base.why = "";
        base.extra = <button type="button" tabIndex={-1} className={FIX_BUTTON} title={newSupplier!.notes.join(" · ")} onClick={save}>→ {repair} + save supplier</button>;
      } else if (saved && gstin) base.extra = <span className="text-[calc(0.71875rem+var(--app-text-increase))] text-success-text">✓ matches saved supplier</span>;
    }
    return <ReviewCell key={spec.field} {...base} />;
  };

  return (
    <div role="group" aria-label="Bill header" id="review-row-header" data-review-row="header" data-status={ui.status.header} tabIndex={-1} className={rowShell(ui.status.header)}>
      <div className={cn(HEADER_GRID, "items-stretch @min-[64em]:grid @max-[64em]:grid @max-[64em]:grid-cols-[repeat(auto-fill,minmax(6.8rem,1fr))] @max-[30em]:grid-cols-6 @max-[64em]:gap-x-1 @max-[64em]:gap-y-0.5 @max-[64em]:py-1 @max-[64em]:pr-1 @max-[64em]:pl-2")}>
        <button type="button" tabIndex={-1} aria-label="Bill header details" aria-expanded={open} onClick={() => ui.setDetail("header", !open)}
          className="mt-0.5 ml-0.5 h-[1.7em] w-[1.55em] rounded border-0 bg-transparent text-muted-foreground hover:bg-accent @max-[64em]:hidden">
          {open ? <ChevronDown aria-hidden="true" className="size-3" /> : <ChevronRight aria-hidden="true" className="size-3" />}
        </button>
        <div aria-hidden="true" className="pt-[5px] pr-1 text-right text-muted-foreground @max-[64em]:hidden" title="Bill header">H</div>
        <div aria-hidden="true" className="flex h-10 items-center pl-6 text-[calc(0.75rem+var(--app-text-increase))] font-semibold @min-[64em]:hidden @max-[64em]:order-1 @max-[64em]:col-[1/-2]">Bill header</div>
        {ROW_HEADER_CELLS.map(cell)}
        <RowActions ui={ui} row="header" name="header" checks={checks} layout="header" />
      </div>
      <RowDetail id="header-detail" label="Bill header details" open={open} onToggle={next => ui.setDetail("header", next)}>
        <div className={DETAIL_GRID}>
          {HEADER_CELLS.filter(spec => spec.place === "detail").map(spec => (
            <ReviewCell key={spec.field} {...cellProps(ui, { row: "header", field: spec.field }, spec, { caption: spec.label, tabIndex: open ? undefined : -1, className: cn(DETAIL_CELL, spec.field === "distributorAddress" && "col-span-2") })} />
          ))}
        </div>
        {detail}
      </RowDetail>
      {ui.cropPanel("header")}
    </div>
  );
}

const PHONE_SEP = "hidden px-0 text-[calc(0.625rem+var(--app-text-increase))] text-muted-foreground @max-[64em]:inline";

type LineRowProps = {
  ui: RowUi;
  line: LineForm;
  n: number;
  resolution: CatalogueResolution | undefined;
  match?: MasterMatch;
  group?: CosmeticCreateGroup;
  mismatch?: string;
  removable: boolean;
  detail?: ReactNode;
  onRemove: () => void;
  onCreateCosmetic?: (group: CosmeticCreateGroup) => void;
  onCreateNew?: () => void;
  onConfirmMatch?: (candidate: MasterCandidate) => void;
  onCompleteDetails?: () => void;
};

/**
 * @cc [owner:nareshshah139,label:accessibility] review-check-message-room
 * A check message of a line cell narrower than 8em (expiry, quantities, rate, GST %) MUST show under the row's cells,
 * across the row and named with its cell's label, never wrapped inside the cell. The cell MUST stay red and its field
 * MUST name the message with aria-describedby.
 */
/**
 * @cc [owner:nareshshah139,label:product] review-zero-gst-control
 * A line that offers the 0% GST confirmation MUST show it as a tick named "Line N: this product is 0% GST" under its
 * cells, beside the GST check it settles, unticked until staff tick it. Only users who can edit MAY change it, and a
 * settled bill MUST NOT show it.
 */
/**
 * @cc [owner:nareshshah139,label:product] review-remove-line-apart
 * A line MUST be removed only with Remove line in its row's details, never with a control beside Verify.
 */
export function LineRow({ ui, line, n, ...props }: LineRowProps) {
  const { state, ctx } = ui;
  const id = line.localId;
  const checks = ui.settled ? [] : openChecks(state, id, ctx);
  const calc = calculateLine(line);
  const printedTotal = state.printed.lines[id]?.lineTotal ?? null;
  const totalDiffers = checks.some(check => check.kind === "amount" && check.cell?.field === "lineTotal");
  const gstInvalid = checks.some(check => check.kind === "invalid" && check.cell?.field === "gst");
  const open = ui.detailOpen(id);
  const ref = (field: LineCell): CellRef => ({ row: id, field });
  const moved: { id: string; label: string; why: ReactNode }[] = [];
  const cell = (field: LineCell, extra: Partial<ComponentProps<typeof ReviewCell>> = {}) => {
    const props = cellProps(ui, ref(field), lineSpec(field), extra);
    const why = NARROW_CELLS.has(field) && cellWhy(props);
    if (why) moved.push({ id: props.id, label: props.label, why });
    return <ReviewCell key={field} {...props} whyApart={!!why} />;
  };
  const rowChecks = ui.status[id] === "verified" ? [] : checks.filter(check => !check.cell);
  const totalCheck = checks.find(check => check.kind === "amount" && check.cell?.field === "lineTotal");
  const productWhy = checks.find(check => check.cell?.field === "productName" && check.kind !== "product")?.message ?? "";
  const zeroGst = !ui.settled && zeroGstOffered(state, id);
  return (
    <div role="group" aria-label={`Line ${n} · ${line.productName || "new line"}`} id={`review-row-${id}`} data-review-row={id} data-status={ui.status[id]} tabIndex={-1} className={rowShell(ui.status[id])}>
      <div className={cn(LINE_GRID, "items-stretch @min-[64em]:grid @max-[64em]:flex @max-[64em]:flex-wrap @max-[64em]:items-center @max-[64em]:gap-x-px @max-[64em]:py-1 @max-[64em]:pr-1 @max-[64em]:pl-2")}>
        <button type="button" tabIndex={-1} aria-label={`Line ${n} details`} aria-expanded={open} onClick={() => ui.setDetail(id, !open)}
          className="mt-0.5 ml-0.5 inline-flex h-[1.7em] w-[1.55em] items-center justify-center rounded border-0 bg-transparent text-muted-foreground hover:bg-accent @max-[64em]:order-1 @max-[64em]:m-0 @max-[64em]:min-h-10 @max-[64em]:w-auto @max-[64em]:min-w-[22px] @max-[64em]:gap-px @max-[64em]:px-0.5 @max-[64em]:text-[calc(0.75rem+var(--app-text-increase))]">
          <span className="@min-[64em]:hidden">{n}</span>
          {open ? <ChevronDown aria-hidden="true" className="size-3" /> : <ChevronRight aria-hidden="true" className="size-3" />}
        </button>
        <div aria-hidden="true" className="pt-[5px] pr-1 text-right text-muted-foreground @max-[64em]:hidden">{n}</div>
        <ProductCell
          cell={cellProps(ui, ref("productName"), lineSpec("productName"), { why: productWhy, className: "@min-[64em]:mt-0.5 @max-[64em]:order-2 @max-[64em]:min-w-[min(100%,11em)] @max-[64em]:flex-1" })}
          resolution={props.resolution} match={props.match} group={props.group} mismatch={props.mismatch}
          canCreate={ui.access.edit && ui.access.catalogDetails} canEdit={ui.access.edit} checking={ui.productChecking} settled={!!ui.settled}
          onCreateCosmetic={props.onCreateCosmetic} onCreateNew={props.onCreateNew} onConfirmMatch={props.onConfirmMatch} onCompleteDetails={props.onCompleteDetails}
          onOpenDetail={() => ui.setDetail(id, true)}
        />
        {cell("batchNumber", { className: "@min-[64em]:mt-0.5 @max-[64em]:order-6 @max-[64em]:shrink-0", fit: 6 })}
        <span aria-hidden="true" className={cn(PHONE_SEP, "order-7")}>·</span>
        {cell("expiry", { className: "@min-[64em]:mt-0.5 @max-[64em]:order-8 @max-[64em]:shrink-0", fit: 7 })}
        <span aria-hidden="true" className={cn(PHONE_SEP, "order-9")}>·</span>
        {cell("quantityPurchased", { align: "right", className: "@min-[64em]:mt-0.5 @max-[64em]:order-10 @max-[64em]:shrink-0", fit: 2 })}
        <span aria-hidden="true" className={cn(PHONE_SEP, "order-11")}>+</span>
        {cell("freeQuantity", { align: "right", className: "@min-[64em]:mt-0.5 @max-[64em]:order-12 @max-[64em]:shrink-0", fit: 1 })}
        <span aria-hidden="true" className={cn(PHONE_SEP, "order-[13]")}>×</span>
        {cell("purchaseRate", { align: "right", className: "@min-[64em]:mt-0.5 @max-[64em]:order-[14] @max-[64em]:shrink-0", fit: 5 })}
        <span aria-hidden="true" className={cn(PHONE_SEP, "order-[15]")}>·</span>
        {cell("gst", { why: gstInvalid ? "type 9+9 or IGST 18" : undefined, className: "@min-[64em]:mt-0.5 @max-[64em]:order-[16] @max-[64em]:shrink-0", fit: 3 })}
        {cell("lineTotal", {
          align: "right",
          placeholder: amount(calc.total),
          note: printedTotal === null ? "not printed" : undefined,
          why: totalDiffers ? <><span className="@min-[64em]:hidden">Line total </span>calc {amount(calc.total)}</> : undefined,
          whyTitle: totalCheck?.message,
          className: "@min-[64em]:mt-0.5",
          fit: 7,
          phone: { box: "@max-[64em]:order-3 @max-[64em]:shrink-0", sub: "@max-[64em]:order-[32] @max-[64em]:basis-full @max-[64em]:pl-6" },
        })}
        <span aria-hidden="true" className="hidden @max-[64em]:order-5 @max-[64em]:block @max-[64em]:basis-full" />
        <span aria-hidden="true" className="hidden @max-[64em]:order-[17] @max-[64em]:block @max-[64em]:flex-1" />
        <RowActions ui={ui} row={id} name={`line ${n}`} checks={checks} layout="line" />
        {(moved.length > 0 || rowChecks.length > 0 || zeroGst) && (
          <div className="flex flex-wrap gap-x-3 px-[5px] pb-1 text-[calc(0.71875rem+var(--app-text-increase))] leading-snug text-destructive-text @min-[64em]:col-[3/-2] @max-[64em]:order-[19] @max-[64em]:basis-full @max-[64em]:pl-6">
            {moved.map(entry => <span key={entry.id} id={whyId(entry.id)} data-review-why=""><b className="font-semibold">{entry.label}</b> · {entry.why}</span>)}
            {rowChecks.map(check => <span key={check.message} data-review-why="">{check.message}</span>)}
            {zeroGst && (
              <label className="inline-flex items-center gap-1.5 font-medium text-foreground @max-[64em]:min-h-10">
                <input type="checkbox" aria-label={`Line ${n}: this product is 0% GST`} checked={line.gstZeroConfirmed === "yes"} disabled={!ui.access.edit}
                  onChange={event => ui.confirmZeroGst(id, event.target.checked)} className="size-3.5 accent-primary" />
                This product is 0% GST
              </label>
            )}
          </div>
        )}
      </div>
      <RowDetail id={`${id}-detail`} label={`Line ${n} details`} open={open} onToggle={next => ui.setDetail(id, next)}>
        <div className={DETAIL_GRID}>
          {LINE_CELLS.filter(spec => spec.place === "detail").map(spec => (
            <ReviewCell key={spec.field} {...cellProps(ui, ref(spec.field), spec, {
              caption: spec.label,
              className: DETAIL_CELL,
              tabIndex: open ? undefined : -1,
              align: ["mrp", "oldMrp", "discountPercent", "specialDiscountPercent", "schemeAmount", "taxableAmount", "gstAmount"].includes(spec.field) ? "right" : undefined,
              kind: spec.field === "packUnitType" ? "select" : "text",
              options: spec.field === "packUnitType" ? STOCK_UNITS.map(unit => ({ value: unit.label, label: unit.label })) : undefined,
            })} />
          ))}
          <ReadOnlyValue label="CGST / SGST / IGST">{`${line.cgstPercent || 0}% / ${line.sgstPercent || 0}% / ${line.igstPercent || 0}%`}</ReadOnlyValue>
          <ReadOnlyValue label="Gross">{amount(calc.gross)}</ReadOnlyValue>
          <ReadOnlyValue label="Taxable">{amount(calc.taxable)}</ReadOnlyValue>
          <ReadOnlyValue label="GST amount">{amount(calc.gst)}</ReadOnlyValue>
          <ReadOnlyValue label="Line total (calc)">{amount(calc.total)}</ReadOnlyValue>
          {ui.access.edit && (
            <div className="px-[5px] py-0.5">
              <span aria-hidden="true" className="block text-[calc(0.65625rem+var(--app-text-increase))]">&nbsp;</span>
              <button type="button" tabIndex={-1} aria-label={`Remove line ${n}`} disabled={!props.removable} onClick={props.onRemove} className="inline-flex min-h-[1.7em] h-auto items-center rounded-md border bg-background px-2 text-[calc(0.75rem+var(--app-text-increase))] font-medium hover:bg-accent disabled:opacity-40 @max-[64em]:min-h-10">Remove line</button>
            </div>
          )}
        </div>
        {props.detail}
      </RowDetail>
      {ui.cropPanel(id)}
    </div>
  );
}

const TOTALS_ROW: readonly TotalsCell[] = ["grossAmount", "taxableAmount", "totalGst", "rounding", "netPayable"];
const TOTALS_CAPTION: Partial<Record<TotalsCell, string>> = { grossAmount: "Gross", taxableAmount: "Taxable", totalGst: "GST", rounding: "Round-off", netPayable: "Net payable" };

/**
 * @cc [owner:nareshshah139,label:calculation] review-totals-rows-computed
 * The totals rows MUST be computed from the lines and MUST offer no Verify. Each printed total MUST show its calculated
 * amount beside it: agreeing, within Rs 1 with the difference as information, differing, or not printed. The status
 * MUST name every differing total and the count of lines whose printed amounts differ. When totals agree it MUST name
 * only the totals the bill printed, so a bill that printed only its net never reads as agreeing on gross. A bill that
 * prints no total MUST read "No printed totals to compare", in red, and ask for the printed net payable in its cell. A bill cell whose value
 * is not an amount MUST be red with its message.
 */
export function TotalsRows({ ui, detail }: { ui: RowUi; detail?: ReactNode }) {
  const totals = totalsView(ui.state);
  const byKey = new Map(totals.comparisons.map(entry => [entry.key, entry]));
  const differing = totals.comparisons.filter(entry => entry.state === "differs").map(entry => reportedHeaderAmounts[entry.key]);
  const agree = totals.agree && !totals.issues.length;
  const agreeing = (["grossAmount", "taxableAmount", "totalGst", "netPayable"] as const).every(key => byKey.get(key)?.state !== "unknown") ? "gross, taxable, GST and net"
    : totals.comparisons.filter(entry => entry.state !== "unknown").map(entry => reportedHeaderAmounts[entry.key]).join(", ");
  const unprinted = !totals.printed && !totals.issues.length && !totals.lineDiffs.length;
  const open = ui.detailOpen("totals");
  const cell = (field: TotalsCell) => {
    const comparison = field === "rounding" ? undefined : byKey.get(field as keyof typeof reportedHeaderAmounts);
    const props = cellProps(ui, { row: "totals", field }, totalsSpec(field), {
      caption: `${TOTALS_CAPTION[field]} · bill`,
      align: "right",
      className: "@min-[64em]:m-0.5",
    });
    const view = props.view;
    const askNet = !totals.printed && field === "netPayable";
    props.hot = view.hot || askNet || comparison?.state === "differs" || !!props.choices?.length;
    if (askNet && !view.why) props.why = "enter the net payable printed on the bill";
    props.note = !comparison ? (props.choices?.length ? undefined : "from the bill")
      : comparison.state === "match" ? <span className="text-success-text">✓ lines agree</span>
      : comparison.state === "within" ? <span className="text-info-text">lines {amount(comparison.calculated)} · within Rs 1 ({amount(comparison.difference ?? 0)})</span>
      : comparison.state === "differs" ? <span className="font-semibold text-destructive-text">lines {amount(comparison.calculated)}</span>
      : <span>not printed · lines {amount(comparison.calculated)}</span>;
    props.view = { ...view, was: undefined };
    return <ReviewCell key={field} {...props} />;
  };
  return (
    <div role="group" aria-label="Totals" id="review-row-totals" data-review-row="totals" data-status={agree ? "agree" : "differ"} tabIndex={-1} className={rowShell(agree ? "agree" : "differ")}>
      <div className={cn(TOTALS_GRID, "items-stretch @min-[64em]:grid @max-[64em]:grid @max-[64em]:grid-cols-2 @max-[64em]:gap-x-1.5 @max-[64em]:gap-y-0.5 @max-[64em]:py-1 @max-[64em]:pr-1 @max-[64em]:pl-2")}>
        <button type="button" tabIndex={-1} aria-label="Totals details" aria-expanded={open} onClick={() => ui.setDetail("totals", !open)}
          className="mt-0.5 ml-0.5 h-[1.7em] w-[1.55em] rounded border-0 bg-transparent text-muted-foreground hover:bg-accent @max-[64em]:hidden">
          {open ? <ChevronDown aria-hidden="true" className="size-3" /> : <ChevronRight aria-hidden="true" className="size-3" />}
        </button>
        <div aria-hidden="true" className="pt-[5px] pr-1 text-right text-muted-foreground @max-[64em]:hidden">Σ</div>
        <div className="py-[3px] pl-1.5 text-[calc(0.71875rem+var(--app-text-increase))] leading-tight @max-[64em]:order-1 @max-[64em]:flex @max-[64em]:min-h-10 @max-[64em]:items-center @max-[64em]:pl-6">
          <b className="block font-semibold @max-[64em]:text-[calc(0.75rem+var(--app-text-increase))]">Totals<span className="@min-[64em]:hidden"> · computed</span></b>
          <span className="block text-muted-foreground @max-[64em]:hidden">computed, no click</span>
        </div>
        {TOTALS_ROW.map(field => <div key={field} className="@max-[64em]:order-3">{cell(field)}</div>)}
        <div className="flex min-w-0 flex-wrap items-start justify-end-safe gap-1.5 pt-1 pr-2 @max-[64em]:contents">
          <div role="status" className={cn("mr-auto py-0.5 pr-2 pl-1 text-[calc(0.71875rem+var(--app-text-increase))] leading-tight @max-[64em]:order-2 @max-[64em]:col-span-2 @max-[64em]:pl-6", agree ? "text-success-text" : "text-destructive-text")}>
            <b className={cn("block font-semibold", agree ? "text-success-text" : "text-destructive")}>{agree ? "Totals agree with the bill" : unprinted ? "No printed totals to compare" : "Totals differ"}</b>
            {agree ? <span className="block text-foreground">{agreeing}</span> : unprinted ? <span className="block">enter the net payable from the bill</span> : <>
              {differing.length > 0 && <span className="block">{differing.join(", ")}</span>}
              {totals.lineDiffs.length > 0 && <span className="block">{totals.lineDiffs.length === 1 ? "1 line's printed amount differs" : `${new Set(totals.lineDiffs.map(diff => diff.localId)).size} lines' printed amounts differ`}</span>}
              {totals.issues.map(issue => <span key={issue} className="block">{issue}</span>)}
            </>}
          </div>
          {ui.canCrop && (
            <button type="button" tabIndex={-1} aria-label="View crop" aria-pressed={ui.crop === "totals"} onClick={() => ui.toggleCrop("totals")}
              className={cn(ROW_BUTTON, ui.crop === "totals" && "border-primary bg-primary text-primary-foreground", "@max-[64em]:order-1 @max-[64em]:justify-self-end")}>
              <span className="@max-[64em]:hidden">View crop</span><span className="@min-[64em]:hidden">Crop</span>
            </button>
          )}
        </div>
      </div>
      <RowDetail id="totals-detail" label="Totals details" open={open} onToggle={next => ui.setDetail("totals", next)}>
        <div className={DETAIL_GRID}>
          {TOTALS_CELLS.filter(spec => spec.place === "detail" && spec.field !== "rounding").map(spec => (
            <ReviewCell key={spec.field} {...cellProps(ui, { row: "totals", field: spec.field }, spec, { caption: spec.label, className: DETAIL_CELL, align: "right", tabIndex: open ? undefined : -1 })} />
          ))}
        </div>
        {totals.lineDiffs.length > 0 && (
          <ul className="mt-1.5 text-[calc(0.71875rem+var(--app-text-increase))] text-destructive-text">
            {totals.lineDiffs.map(diff => {
              const index = ui.state.lines.findIndex(entry => entry.localId === diff.localId);
              return <li key={`${diff.localId}:${diff.key}`}>Line {index + 1} {diff.key === "lineTotal" ? "line total" : diff.key === "gstAmount" ? "GST" : "taxable"}: bill {amount(diff.printed)}, lines {amount(diff.calculated)}</li>;
            })}
          </ul>
        )}
        {detail}
      </RowDetail>
      {ui.cropPanel("totals")}
    </div>
  );
}

