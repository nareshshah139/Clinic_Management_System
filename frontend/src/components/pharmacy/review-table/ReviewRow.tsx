"use client";
import type { ComponentProps, ReactNode } from "react";
import { Check, ChevronDown, ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { gstinOf, gstinValid } from "@/lib/gstin";
import type { CatalogueResolution } from "@/lib/purchase-invoice-catalogue";
import type { LineForm, MasterCandidate, MasterMatch } from "@/lib/purchase-invoice-types";
import { calculateLine, reportedHeaderAmounts } from "@/lib/purchase-review/calc";
import { openChecks, totalsView, type CellView, type OpenCheck, type ReviewContext, type RowStatus } from "@/lib/purchase-review/checks";
import { HEADER_CELLS, LINE_CELLS, TOTALS_CELLS, cellDomId, type CellRef, type HeaderCell, type LineCell, type ReviewState, type RowId, type TotalsCell } from "@/lib/purchase-review/model";
import type { CosmeticCreateGroup } from "@/lib/purchase-product-kind";
import { STOCK_UNITS } from "@/lib/stock-unit";
import { ProductCell } from "./ProductCell";
import { FIX_BUTTON, LINK_BUTTON, ReviewCell, amount, type InlineChoice } from "./ReviewCell";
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

/** What every row needs from the table: the review, its derived views, and the table's own open crop and details. */
export type RowUi = {
  state: ReviewState;
  ctx: ReviewContext;
  access: ReviewAccess;
  status: Readonly<Record<string, RowStatus>>;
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
  verify: (row: RowId) => void;
  unverify: (row: RowId) => void;
};

const ROW_BUTTON = "inline-flex h-6 items-center whitespace-nowrap rounded-md border bg-background px-2 text-[12px] max-[720px]:h-10 max-[720px]:w-10 max-[720px]:justify-center max-[720px]:rounded-lg max-[720px]:px-0 max-[720px]:font-semibold";

export function rowShell(status: RowStatus | "agree" | "differ") {
  const green = status === "verified" || status === "entered" || status === "agree";
  return cn(
    "relative border-b border-border outline-none last:border-b-0 focus:z-[1] focus:shadow-[inset_0_0_0_2px_var(--ring)]",
    "before:absolute before:inset-y-0 before:left-0 before:z-[1] before:w-1 before:content-['']",
    green ? "bg-success-soft/45 before:bg-success" : "bg-destructive-soft/35 before:bg-destructive",
  );
}

function cellProps(ui: RowUi, ref: CellRef, spec: { label: string; ids: readonly string[] }, extra: Partial<ComponentProps<typeof ReviewCell>> = {}): ComponentProps<typeof ReviewCell> {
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
    ...extra,
  };
}

type ActionsProps = {
  ui: RowUi;
  row: RowId;
  name: string;
  checks: readonly OpenCheck[];
  layout: "header" | "line";
  onRemove?: () => void;
  removeDisabled?: boolean;
};

/** Status, View crop, Verify, undo and remove. Every button stays out of the Tab order, so Tab walks cells like a sheet. */
function RowActions({ ui, row, name, checks, layout, onRemove, removeDisabled }: ActionsProps) {
  const status = ui.status[row];
  const verified = status === "verified";
  const evidence = ui.state.evidence[row]?.verified;
  const blockers = checks.map(check => check.message);
  const cropButton = ui.canCrop && (
    <button type="button" tabIndex={-1} aria-label="View crop" aria-pressed={ui.crop === row} onClick={() => ui.toggleCrop(row)}
      className={cn(ROW_BUTTON, ui.crop === row && "border-primary bg-primary text-primary-foreground", layout === "line" && "max-[720px]:order-4")}>
      <span className="max-[720px]:hidden">View crop</span><span className="min-[720px]:hidden">Crop</span>
    </button>
  );
  const verifyButton = ui.access.verify && !verified && (
    <button type="button" tabIndex={-1} aria-label={`Verify ${name}`} disabled={!!checks.length} title={blockers.length ? `Resolve first: ${blockers.join(", ")}` : undefined} onClick={() => ui.verify(row)}
      className={cn(ROW_BUTTON, "font-semibold hover:border-success-border hover:bg-success-soft disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-background", layout === "line" && "max-[720px]:order-[18]")}>
      <span className="max-[720px]:hidden">Verify</span><Check aria-hidden="true" className="size-4 min-[720px]:hidden" />
    </button>
  );
  const undo = ui.access.verify && verified && (
    <button type="button" tabIndex={-1} className={cn(LINK_BUTTON, layout === "line" && "max-[720px]:order-[21] max-[720px]:ml-6")} aria-label={`Mark ${name} as needing verification again`} onClick={() => ui.unverify(row)}>undo</button>
  );
  const statusText = (
    <span className={cn(
      "mr-auto whitespace-nowrap pt-0.5 text-[11.5px] font-semibold leading-tight max-[720px]:mr-0 max-[720px]:pt-0 max-[720px]:pl-6 max-[720px]:text-[length:11px]",
      verified || status === "entered" ? "text-success-text" : "text-destructive",
      layout === "line" ? "max-[720px]:order-[20] max-[720px]:basis-full" : "max-[720px]:order-2 max-[720px]:col-span-3",
    )}>
      {verified ? "Verified" : status === "entered" ? "Entered" : "Needs verification"}
      {(verified || checks.length > 0) && (
        <small className="block text-[10.5px] font-normal text-muted-foreground max-[720px]:inline max-[720px]:text-[length:11px] max-[720px]:font-semibold max-[720px]:text-inherit max-[720px]:before:content-['_·_']">
          {verified ? (evidence?.crop ? "with crop" : "by you") : `${checks.length} open`}
        </small>
      )}
    </span>
  );
  if (layout === "header") {
    return (
      <div className="flex items-start justify-end gap-1.5 pt-1 pr-2 max-[720px]:contents">
        {statusText}
        <div className="flex items-start gap-1.5 max-[720px]:order-1 max-[720px]:col-start-3 max-[720px]:justify-end">{cropButton}{verifyButton}{undo}</div>
      </div>
    );
  }
  return (
    <div className="flex items-start justify-end gap-1.5 pt-1 pr-2 max-[720px]:contents">
      {statusText}{cropButton}{verifyButton}{undo}
      {onRemove && ui.access.edit && (
        <button type="button" tabIndex={-1} aria-label={`Remove ${name}`} disabled={removeDisabled} onClick={onRemove}
          className="h-6 w-[22px] rounded-[5px] border-0 bg-transparent text-[14px] leading-none text-muted-foreground hover:bg-destructive-soft hover:text-destructive-text disabled:opacity-40 max-[720px]:hidden">×</button>
      )}
    </div>
  );
}

const lineSpec = (field: LineCell) => LINE_CELLS.find(spec => spec.field === field)!;
const totalsSpec = (field: TotalsCell) => TOTALS_CELLS.find(spec => spec.field === field)!;
const DATES = new Set<HeaderCell>(["invoiceDate", "goodsReceivedDate", "dueDate"]);
const BILL_TYPES = [{ value: "CASH", label: "Cash" }, { value: "CREDIT", label: "Credit" }];
const ROW_HEADER_CELLS = HEADER_CELLS.filter(spec => spec.place === "row");

export function HeaderRow({ ui, detail, onSaveSupplier }: { ui: RowUi; detail?: ReactNode; onSaveSupplier?: (supplier: { name: string; gstNumber: string }) => void }) {
  const { state, ctx } = ui;
  const checks = openChecks(state, "header", ctx);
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
      className: cn("min-[720px]:my-0.5", spec.field === "distributorName" && "max-[720px]:col-span-3", spec.field === "distributorGstin" && "max-[720px]:col-span-2", "max-[720px]:order-3"),
    });
    if (spec.field === "distributorName") {
      base.choices = base.choices?.filter(choice => choice.fix !== newSupplier);
      base.extra = saved ? <span className="text-[11.5px] text-success-text">✓ saved supplier</span>
        : offer && !repair ? <button type="button" tabIndex={-1} className={FIX_BUTTON} title={newSupplier!.notes.join(" · ")} onClick={save}>Save as new supplier</button> : undefined;
    }
    if (spec.field === "distributorGstin") {
      if (repair) {
        base.why = "";
        base.extra = <button type="button" tabIndex={-1} className={FIX_BUTTON} title={newSupplier!.notes.join(" · ")} onClick={save}>→ {repair} + save supplier</button>;
      } else if (saved && gstin) base.extra = <span className="text-[11.5px] text-success-text">✓ matches saved supplier</span>;
    }
    return <ReviewCell key={spec.field} {...base} />;
  };

  return (
    <div role="group" aria-label="Bill header" id="review-row-header" data-review-row="header" data-status={ui.status.header} tabIndex={-1} className={rowShell(ui.status.header)}>
      <div className="grid-cols-[22px_26px_minmax(200px,1.15fr)_minmax(190px,1fr)_118px_96px_100px_80px_100px_290px] items-stretch min-[720px]:grid max-[720px]:grid max-[720px]:grid-cols-3 max-[720px]:gap-x-1 max-[720px]:gap-y-0.5 max-[720px]:py-1 max-[720px]:pr-1 max-[720px]:pl-2">
        <button type="button" tabIndex={-1} aria-label="Bill header details" aria-expanded={open} onClick={() => ui.setDetail("header", !open)}
          className="mt-0.5 ml-0.5 h-[22px] w-5 rounded border-0 bg-transparent text-muted-foreground hover:bg-accent max-[720px]:hidden">
          {open ? <ChevronDown aria-hidden="true" className="size-3" /> : <ChevronRight aria-hidden="true" className="size-3" />}
        </button>
        <div aria-hidden="true" className="pt-[5px] pr-1 text-right text-muted-foreground max-[720px]:hidden" title="Bill header">H</div>
        <div aria-hidden="true" className="flex h-10 items-center pl-6 text-[12px] font-semibold min-[720px]:hidden max-[720px]:order-1 max-[720px]:col-span-2">Bill header</div>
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

const PHONE_SEP = "hidden px-0 text-[length:10px] text-muted-foreground max-[720px]:inline";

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
};

export function LineRow({ ui, line, n, ...props }: LineRowProps) {
  const { state, ctx } = ui;
  const id = line.localId;
  const checks = openChecks(state, id, ctx);
  const calc = calculateLine(line);
  const printedTotal = state.printed.lines[id]?.lineTotal ?? null;
  const totalDiffers = checks.some(check => check.kind === "amount" && check.cell?.field === "lineTotal");
  const gstInvalid = checks.some(check => check.kind === "invalid" && check.cell?.field === "gst");
  const open = ui.detailOpen(id);
  const ref = (field: LineCell): CellRef => ({ row: id, field });
  const cell = (field: LineCell, extra: Partial<ComponentProps<typeof ReviewCell>> = {}) => <ReviewCell key={field} {...cellProps(ui, ref(field), lineSpec(field), extra)} />;
  const totalCheck = checks.find(check => check.kind === "amount" && check.cell?.field === "lineTotal");
  const productWhy = checks.find(check => check.cell?.field === "productName" && check.kind !== "product")?.message ?? "";
  return (
    <div role="group" aria-label={`Line ${n} · ${line.productName || "new line"}`} id={`review-row-${id}`} data-review-row={id} data-status={ui.status[id]} tabIndex={-1} className={rowShell(ui.status[id])}>
      <div className="grid-cols-[22px_26px_minmax(250px,1fr)_98px_76px_44px_40px_76px_60px_150px_290px] items-stretch min-[720px]:grid max-[720px]:flex max-[720px]:flex-wrap max-[720px]:items-center max-[720px]:gap-x-px max-[720px]:py-1 max-[720px]:pr-1 max-[720px]:pl-2">
        <button type="button" tabIndex={-1} aria-label={`Line ${n} details`} aria-expanded={open} onClick={() => ui.setDetail(id, !open)}
          className="mt-0.5 ml-0.5 inline-flex h-[22px] w-5 items-center justify-center rounded border-0 bg-transparent text-muted-foreground hover:bg-accent max-[720px]:order-1 max-[720px]:m-0 max-[720px]:h-10 max-[720px]:w-auto max-[720px]:min-w-[22px] max-[720px]:gap-px max-[720px]:px-0.5 max-[720px]:text-[12px]">
          <span className="min-[720px]:hidden">{n}</span>
          {open ? <ChevronDown aria-hidden="true" className="size-3" /> : <ChevronRight aria-hidden="true" className="size-3" />}
        </button>
        <div aria-hidden="true" className="pt-[5px] pr-1 text-right text-muted-foreground max-[720px]:hidden">{n}</div>
        <ProductCell
          cell={cellProps(ui, ref("productName"), lineSpec("productName"), { why: productWhy, className: "min-[720px]:mt-0.5 max-[720px]:order-2 max-[720px]:min-w-0 max-[720px]:flex-1" })}
          resolution={props.resolution} match={props.match} group={props.group} mismatch={props.mismatch}
          canCreate={ui.access.edit && ui.access.catalogDetails} canEdit={ui.access.edit}
          onCreateCosmetic={props.onCreateCosmetic} onCreateNew={props.onCreateNew} onConfirmMatch={props.onConfirmMatch}
          onOpenDetail={() => ui.setDetail(id, true)}
        />
        {cell("batchNumber", { className: "min-[720px]:mt-0.5 max-[720px]:order-6 max-[720px]:w-[70px] max-[720px]:shrink-0" })}
        <span aria-hidden="true" className={cn(PHONE_SEP, "order-7")}>·</span>
        {cell("expiry", { className: "min-[720px]:mt-0.5 max-[720px]:order-8 max-[720px]:w-[60px] max-[720px]:shrink-0" })}
        <span aria-hidden="true" className={cn(PHONE_SEP, "order-9")}>·</span>
        {cell("quantityPurchased", { align: "right", className: "min-[720px]:mt-0.5 max-[720px]:order-10 max-[720px]:w-7 max-[720px]:shrink-0" })}
        <span aria-hidden="true" className={cn(PHONE_SEP, "order-11")}>+</span>
        {cell("freeQuantity", { align: "right", className: "min-[720px]:mt-0.5 max-[720px]:order-12 max-[720px]:w-[22px] max-[720px]:shrink-0" })}
        <span aria-hidden="true" className={cn(PHONE_SEP, "order-[13]")}>×</span>
        {cell("purchaseRate", { align: "right", className: "min-[720px]:mt-0.5 max-[720px]:order-[14] max-[720px]:w-[60px] max-[720px]:shrink-0" })}
        <span aria-hidden="true" className={cn(PHONE_SEP, "order-[15]")}>·</span>
        {cell("gst", { why: gstInvalid ? "type 9+9 or IGST 18" : undefined, className: "min-[720px]:mt-0.5 max-[720px]:order-[16] max-[720px]:w-[38px] max-[720px]:shrink-0" })}
        {cell("lineTotal", {
          align: "right",
          placeholder: amount(calc.total),
          note: printedTotal === null ? "not printed" : undefined,
          why: totalDiffers ? <><span className="min-[720px]:hidden">Line total </span>calc {amount(calc.total)}</> : undefined,
          whyTitle: totalCheck?.message,
          className: "min-[720px]:mt-0.5",
          phone: { box: "max-[720px]:order-3 max-[720px]:w-[88px] max-[720px]:shrink-0", sub: "max-[720px]:order-[32] max-[720px]:basis-full max-[720px]:pl-6" },
        })}
        <span aria-hidden="true" className="hidden max-[720px]:order-5 max-[720px]:block max-[720px]:basis-full" />
        <span aria-hidden="true" className="hidden max-[720px]:order-[17] max-[720px]:block max-[720px]:flex-1" />
        <RowActions ui={ui} row={id} name={`line ${n}`} checks={checks} layout="line" onRemove={props.onRemove} removeDisabled={!props.removable} />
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
              <span aria-hidden="true" className="block text-[10.5px]">&nbsp;</span>
              <button type="button" tabIndex={-1} disabled={!props.removable} onClick={props.onRemove} className="inline-flex h-[22px] items-center rounded-md border bg-background px-2 text-[12px] font-medium hover:bg-accent disabled:opacity-40 max-[720px]:h-10">Remove line</button>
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
 * MUST name every differing total and the count of lines whose printed amounts differ.
 */
export function TotalsRows({ ui, detail }: { ui: RowUi; detail?: ReactNode }) {
  const totals = totalsView(ui.state);
  const byKey = new Map(totals.comparisons.map(entry => [entry.key, entry]));
  const differing = totals.comparisons.filter(entry => entry.state === "differs").map(entry => reportedHeaderAmounts[entry.key]);
  const agree = totals.agree && !totals.issues.length;
  const open = ui.detailOpen("totals");
  const cell = (field: TotalsCell) => {
    const comparison = field === "rounding" ? undefined : byKey.get(field as keyof typeof reportedHeaderAmounts);
    const props = cellProps(ui, { row: "totals", field }, totalsSpec(field), {
      caption: `${TOTALS_CAPTION[field]} · bill`,
      align: "right",
      className: "min-[720px]:m-0.5",
    });
    const view = props.view;
    props.hot = comparison?.state === "differs" || !!props.choices?.length;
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
      <div className="grid-cols-[22px_26px_112px_repeat(5,minmax(110px,1fr))_290px] items-stretch min-[720px]:grid max-[720px]:grid max-[720px]:grid-cols-2 max-[720px]:gap-x-1.5 max-[720px]:gap-y-0.5 max-[720px]:py-1 max-[720px]:pr-1 max-[720px]:pl-2">
        <button type="button" tabIndex={-1} aria-label="Totals details" aria-expanded={open} onClick={() => ui.setDetail("totals", !open)}
          className="mt-0.5 ml-0.5 h-[22px] w-5 rounded border-0 bg-transparent text-muted-foreground hover:bg-accent max-[720px]:hidden">
          {open ? <ChevronDown aria-hidden="true" className="size-3" /> : <ChevronRight aria-hidden="true" className="size-3" />}
        </button>
        <div aria-hidden="true" className="pt-[5px] pr-1 text-right text-muted-foreground max-[720px]:hidden">Σ</div>
        <div className="py-[3px] pl-1.5 text-[11.5px] leading-tight max-[720px]:order-1 max-[720px]:flex max-[720px]:h-10 max-[720px]:items-center max-[720px]:pl-6">
          <b className="block font-semibold max-[720px]:text-[12px]">Totals<span className="min-[720px]:hidden"> · computed</span></b>
          <span className="block text-muted-foreground max-[720px]:hidden">computed, no click</span>
        </div>
        {TOTALS_ROW.map(field => <div key={field} className="max-[720px]:order-3">{cell(field)}</div>)}
        <div className="flex items-start justify-end gap-1.5 pt-1 pr-2 max-[720px]:contents">
          <div role="status" className={cn("mr-auto py-0.5 pr-2 pl-1 text-[11.5px] leading-tight max-[720px]:order-2 max-[720px]:col-span-2 max-[720px]:pl-6", agree ? "text-success-text" : "text-destructive-text")}>
            <b className={cn("block font-semibold", agree ? "text-success-text" : "text-destructive")}>{agree ? "Totals agree with the bill" : "Totals differ"}</b>
            {agree ? <span className="block text-foreground">gross, taxable, GST and net</span> : <>
              {differing.length > 0 && <span className="block">{differing.join(", ")}</span>}
              {totals.lineDiffs.length > 0 && <span className="block">{totals.lineDiffs.length === 1 ? "1 line's printed amount differs" : `${new Set(totals.lineDiffs.map(diff => diff.localId)).size} lines' printed amounts differ`}</span>}
              {totals.issues.map(issue => <span key={issue} className="block">{issue}</span>)}
            </>}
          </div>
          {ui.canCrop && (
            <button type="button" tabIndex={-1} aria-label="View crop" aria-pressed={ui.crop === "totals"} onClick={() => ui.toggleCrop("totals")}
              className={cn(ROW_BUTTON, ui.crop === "totals" && "border-primary bg-primary text-primary-foreground", "max-[720px]:order-1 max-[720px]:justify-self-end")}>
              <span className="max-[720px]:hidden">View crop</span><span className="min-[720px]:hidden">Crop</span>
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
          <ul className="mt-1.5 text-[11.5px] text-destructive-text">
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

