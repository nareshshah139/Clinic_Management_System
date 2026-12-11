"use client";
import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { fieldsCrop, rowCrop, type PurchaseSourceMap } from "@/lib/purchase-invoice-source";
import type { LineForm, MasterCandidate, MasterMatch } from "@/lib/purchase-invoice-types";
import { calculateLine } from "@/lib/purchase-review/calc";
import { canVerify, cellView, isBillWide, offeredChoices, openChecks, reviewRows, rowStatus, type NextStep, type ReviewContext } from "@/lib/purchase-review/checks";
import { HEADER_CELLS, LINE_CELLS, TOTALS_CELLS, cellDomId, type CellRef, type LocalId, type ReviewAction, type ReviewState, type RowId } from "@/lib/purchase-review/model";
import { cosmeticCreateGroups, type CosmeticCreateGroup } from "@/lib/purchase-product-kind";
import type { SuggestedFix } from "@/lib/purchase-suggested-fixes";
import type { SourcePageImage } from "../usePurchaseSource";
import { BillWideFixes } from "./BillWideFixes";
import { amount, type InlineChoice } from "./ReviewCell";
import { HeaderRow, LINE_GRID, LineRow, TotalsRows, type ReviewAccess, type RowShow, type RowUi, type Settled } from "./ReviewRow";
import { RowCrop } from "./RowCrop";

export type { ReviewAccess, Settled };
export type ReviewSource = { documentId: string; map: PurchaseSourceMap | null; pages: Readonly<Record<number, SourcePageImage>>; loadPage: (page: number) => void };
export type ReviewTableHandle = {
  /**
   * Carry out the bar's step: focus the first red cell of the next row needing verification after the focused one
   * (opening its detail and crop), or the first differing total.
   */
  goTo: (step: NextStep) => void;
  /** Previous and next row needing verification, as K and J. */
  walk: (direction: 1 | -1) => void;
};
export type ReviewTableProps = {
  state: ReviewState;
  dispatch: Dispatch<ReviewAction>;
  ctx: ReviewContext;
  access: ReviewAccess;
  /** A stale revision, an unknown stock outcome or another bill on view: nothing edits, verifies or walks. */
  locked?: boolean;
  /** The server reports this bill reviewed, posted or cancelled: locked, and every row shows that status. */
  settled?: Settled;
  /** The retained scan. Without it there is no View crop. */
  source?: ReviewSource;
  /** Catalogue answers by line position, as the Workbench holds them. */
  matches?: readonly (MasterMatch | undefined)[];
  /** Catalogue mismatch warnings by line. */
  mismatches?: Readonly<Record<LocalId, string>>;
  /** Saved products the reviewer created from this bill's lines since it was loaded. */
  createdProducts?: ReadonlySet<string>;
  title?: ReactNode;
  /** A fresh empty line for + Add line; the Workbench owns local ids. */
  newLine: () => LineForm;
  /** False once the product check has answered or cannot run; unchecked products then read as not checked. */
  productChecking?: boolean;
  /** The signed-in user, so each verified row names who verified it. */
  userId?: string;
  /** Opens the whole bill, centred on the source field given. */
  onWholeBill?: (focus?: string) => void;
  onSaveSupplier?: (supplier: { name: string; gstNumber: string }) => void;
  /** Fix choices the reducer cannot apply: a saved product or a new supplier. */
  onFixChoice?: (fix: SuggestedFix, choice: number) => void;
  onCreateCosmetic?: (group: CosmeticCreateGroup) => void;
  onCreateNew?: (id: LocalId) => void;
  onConfirmMatch?: (id: LocalId, candidate: MasterCandidate) => void;
  onCompleteDetails?: (id: LocalId) => void;
  lineDetail?: (id: LocalId) => ReactNode;
  headerDetail?: ReactNode;
  totalsDetail?: ReactNode;
};

type FocusRequest = { id: string; select: boolean };
const HEADER_FIELDS = HEADER_CELLS.filter(spec => spec.place === "row").map(spec => spec.field);
const TOTALS_FIELDS = ["grossAmount", "taxableAmount", "totalGst", "netPayable"];
const BAR_RESERVE = 96;
const typing = (target: EventTarget | null) => target instanceof HTMLElement && !!target.closest("input, textarea, select, [contenteditable='true']");
const modalOpen = () => !!document.querySelector("[aria-modal='true'], dialog[open]");
const placeOf = (ref: CellRef) => ref.row === "header" ? HEADER_CELLS.find(spec => spec.field === ref.field)?.place
  : ref.row === "totals" ? TOTALS_CELLS.find(spec => spec.field === ref.field)?.place : LINE_CELLS.find(spec => spec.field === ref.field)?.place;
const detailKey = (ref: CellRef) => ref.row;

/**
 * @cc [owner:nareshshah139,label:product] purchase-check-navigation-only
 * Next to verify, Previous, J and K MUST only move to rows that need verification and focus them, and MUST NEVER verify
 * a row or write invoice data. Next to verify MUST focus the row's first cell with an open check, or its first cell, and
 * open the row's detail when that cell is there. A removed row MUST NOT be focused. Saved ordinal-only line blockers
 * MUST NOT target reindexed rows. Stale or locked drafts MUST hide navigation.
 */
/**
 * @cc [owner:nareshshah139,label:accessibility] purchase-check-keys-never-type
 * J and K MUST walk rows only while the caret is not in a cell, a modifier is not held, and no dialog is open. They MUST
 * focus the row, not a cell, so a repeated J or K never types. Enter on a focused row MUST put the caret in its first red
 * cell. In a cell, Tab and Shift+Tab MUST move across cells, through the row's Verify while it can be pressed, and on to
 * the next or previous row. Enter MUST commit and move down the column. Esc MUST restore the value the cell had when it
 * was focused.
 */
/**
 * @cc [owner:nareshshah139,label:product] review-table-settled-view
 * A bill the server reports reviewed, posted or cancelled MUST render read-only, with no fix, Verify, undo, add, remove or
 * product action. Its rows MUST read Reviewed or Posted in green only from that server status, never from saved row
 * checks, and a cancelled bill's rows MUST read Cancelled, neither verified nor needing verification. Its cells MUST NOT
 * show open checks.
 */
/**
 * @cc [owner:nareshshah139,label:accessibility] review-row-focus-visible
 * The row the walk focuses MUST show a visible focus ring, and its crop MUST open beside it.
 */
export const ReviewTable = forwardRef<ReviewTableHandle, ReviewTableProps>(function ReviewTable(props, handle) {
  const { state, dispatch, ctx, source, settled } = props;
  const locked = props.locked || !!settled;
  const access: ReviewAccess = locked ? { edit: false, verify: false, catalogDetails: false, sourceHighlights: props.access.sourceHighlights } : props.access;
  const root = useRef<HTMLDivElement>(null);
  const [crop, setCrop] = useState<string | null>(null);
  const [details, setDetails] = useState<ReadonlySet<string>>(() => new Set());
  const [cropSeen, setCropSeen] = useState<ReadonlySet<string>>(() => new Set());
  const [focus, setFocus] = useState<FocusRequest | null>(null);

  const rows = reviewRows(state);
  const status: Record<string, RowShow> = Object.fromEntries(rows.map(row => [row, settled ?? rowStatus(state, row, ctx)]));
  const canCrop = !!source && access.sourceHighlights;
  const fixes = ctx.fixes ?? [];
  const billWide = settled ? [] : fixes.filter(fix => isBillWide(state, fix) && (state.billWide[fix.id] || offeredChoices(state, fix).length));

  const groups = useMemo(() => {
    const kindLines = state.lines.flatMap((line, index) => state.products[line.localId]?.state !== "missing" ? [] : [{
      localId: line.localId, lineNumber: index + 1, productName: line.productName, packSize: line.packSize, packUnitType: line.packUnitType,
      manufacturer: line.manufacturer, hsnCode: line.hsnCode, recommendedAction: props.matches?.[index]?.recommendedAction,
      candidates: (props.matches?.[index]?.candidates ?? []).map(candidate => ({ drugId: candidate.drug.id, namesDiffer: !!candidate.mismatches?.includes("Product names differ") })),
    }]);
    return new Map(cosmeticCreateGroups(kindLines, props.createdProducts).flatMap(group => group.localIds.map(id => [id, group] as const)));
  }, [state.lines, state.products, props.matches, props.createdProducts]);

  useLayoutEffect(() => {
    if (!focus) return;
    const target = document.getElementById(focus.id);
    setFocus(null);
    if (!target) return;
    target.focus({ preventScroll: true });
    if (focus.select && (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) target.select();
    target.scrollIntoView?.({ block: "nearest" });
  }, [focus]);

  /** Desktop crops float over the rows below; one that would meet the sticky bar opens above its row when it fits there. */
  const [cropAbove, setCropAbove] = useState(false);
  useLayoutEffect(() => {
    const panel = crop ? document.getElementById(`review-crop-${crop}`) : null;
    const row = panel?.parentElement;
    if (!panel || !row) return;
    const floating = getComputedStyle(panel).position === "absolute";
    const { top, bottom } = row.getBoundingClientRect();
    const above = floating && innerHeight - BAR_RESERVE - bottom < panel.offsetHeight && top >= panel.offsetHeight;
    setCropAbove(above);
    if (!above) panel.scrollIntoView?.({ block: "nearest" });
  }, [crop]);

  const openCrop = (row: string | null) => {
    setCrop(row);
    if (!row) return;
    setCropSeen(seen => new Set(seen).add(row));
    const page = cropFor(row)?.page;
    if (page) source?.loadPage(page);
  };
  const setDetail = (row: string, open: boolean) => setDetails(current => {
    if (current.has(row) === open) return current;
    const next = new Set(current);
    if (open) next.add(row); else next.delete(row);
    return next;
  });

  const lineIndex = (id: string) => state.lines.findIndex(line => line.localId === id);
  function cropFor(row: string) {
    if (!source?.map) return undefined;
    if (row === "header") return fieldsCrop(source.map, HEADER_FIELDS);
    if (row === "totals") return fieldsCrop(source.map, TOTALS_FIELDS);
    const line = state.lines.find(entry => entry.localId === row);
    return line ? rowCrop(source.map, { sourceRef: line.ocrSourceRef, row: { batchNumber: line.batchNumber, productName: line.productName, packSize: line.packSize } }, source.documentId) : undefined;
  }

  const open = (row: RowId) => status[row] !== "verified";
  const nextOpen = (from: string | null, direction: 1 | -1, skip?: RowId) => {
    const start = from && rows.includes(from) ? rows.indexOf(from) : direction > 0 ? -1 : rows.length;
    for (let step = 1; step <= rows.length; step++) {
      const row = rows[(start + direction * step + rows.length * 2) % rows.length];
      if (row !== skip && open(row)) return row;
    }
    return undefined;
  };
  const rowOfFocus = () => (document.activeElement?.closest("[data-review-row]") as HTMLElement | null)?.dataset.reviewRow ?? null;

  const walk = (direction: 1 | -1) => {
    const row = nextOpen(rowOfFocus() ?? crop, direction);
    if (!row) return;
    if (canCrop) openCrop(row);
    setFocus({ id: `review-row-${row}`, select: false });
  };
  const focusCell = (ref: CellRef) => {
    if (placeOf(ref) === "detail") setDetail(detailKey(ref), true);
    setFocus({ id: cellDomId(ref), select: true });
  };
  const firstRedCell = (row: RowId): CellRef => {
    const check = openChecks(state, row, ctx).find(entry => entry.cell && entry.cell.row !== "totals");
    if (check?.cell) return check.cell;
    const hot = root.current?.querySelector<HTMLElement>(`#review-row-${CSS.escape(row)} [data-hot] [data-review-cell]`);
    if (hot?.dataset.reviewCell) return { row, field: hot.dataset.reviewCell } as CellRef;
    return row === "header" ? { row, field: HEADER_CELLS[0].field } : { row, field: LINE_CELLS[0].field };
  };

  const verify = (row: RowId, { viaCrop = false, fromKeys = false } = {}) => {
    if (!access.verify || !canVerify(state, row, ctx)) return;
    dispatch({ type: "verify", row, crop: viaCrop || crop === row || cropSeen.has(row), at: new Date().toISOString() });
    if (!viaCrop) {
      if (crop === row) setCrop(null);
      if (fromKeys) setFocus({ id: `review-row-${row}`, select: false });
      return;
    }
    const next = nextOpen(row, 1, row);
    openCrop(next ?? null);
    if (next) setFocus({ id: `review-row-${next}`, select: false });
  };

  const keys = useRef<(event: KeyboardEvent) => void>(() => {});
  keys.current = event => {
    if (locked || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || typing(event.target) || modalOpen()) return;
    const key = event.key.toLowerCase();
    if (key === "j" || key === "k") {
      event.preventDefault();
      walk(key === "j" ? 1 : -1);
    } else if (event.key === "Enter" && event.target instanceof HTMLElement && event.target.dataset.reviewRow && root.current?.contains(event.target)) {
      const row = event.target.dataset.reviewRow;
      if (row === "totals") return;
      event.preventDefault();
      focusCell(firstRedCell(row));
    } else if (event.key === "Escape" && crop) {
      setCrop(null);
    }
  };
  useEffect(() => {
    const listener = (event: KeyboardEvent) => keys.current(event);
    document.addEventListener("keydown", listener);
    return () => document.removeEventListener("keydown", listener);
  }, []);

  useImperativeHandle(handle, () => ({
    goTo(step) {
      if (locked) return;
      if (step.kind === "next-row") {
        const from = rowOfFocus();
        const row = from && from !== "totals" ? nextOpen(from, 1) ?? step.row : step.row;
        if (canCrop) openCrop(row);
        focusCell(row === step.row ? step.cell : firstRedCell(row));
      } else if (step.kind === "check-totals") {
        const differing = root.current?.querySelector<HTMLElement>("#review-row-totals [data-hot] [data-review-cell]");
        setFocus({ id: differing?.id ?? cellDomId({ row: "totals", field: "grossAmount" }), select: true });
      }
    },
    walk(direction) {
      if (!locked) walk(direction);
    },
  }));

  const ui: RowUi = {
    state, ctx, access, status, settled, canCrop, crop, productChecking: props.productChecking ?? true, userId: props.userId,
    view: ref => {
      const view = cellView(state, ref, ctx);
      return settled && ref.row !== "totals" ? { ...view, hot: false, why: undefined, fixes: [] } : view;
    },
    choices: view => view.fixes.flatMap(fix => offeredChoices(state, fix).map((choice): InlineChoice => ({
      fix, choice, label: `→ ${fix.choices[choice].text}`, title: fix.notes.join(" · "),
      note: fix.choices[choice].patch?.target === "product" && fix.notes.length ? fix.notes.join(" · ") : undefined,
    }))),
    edit: (ref, value) => dispatch({ type: "edit", ref, value }),
    choose: ({ fix, choice }) => {
      const target = fix.choices[choice]?.patch?.target;
      if (target === "product" || target === "new-supplier") props.onFixChoice?.(fix, choice);
      else dispatch({ type: "applyChoice", fix, choice });
    },
    undoLearned: (ref, view) => { if (view.learned && ref.row !== "totals") dispatch({ type: "undoLearning", scope: ref.row, correction: view.learned }); },
    enter: ref => {
      const cells = [...(root.current?.querySelectorAll<HTMLElement>(`[data-review-cell="${CSS.escape(ref.field)}"]`) ?? [])];
      const index = cells.findIndex(entry => entry.id === cellDomId(ref));
      const below = cells[index + 1];
      if (below) setFocus({ id: below.id, select: true });
      else (document.activeElement as HTMLElement | null)?.blur();
    },
    toggleCrop: row => openCrop(crop === row ? null : row),
    cropPanel: row => {
      if (crop !== row || !canCrop) return null;
      const found = cropFor(row);
      const index = lineIndex(row);
      const line = state.lines[index];
      const name = row === "header" ? "Bill header" : row === "totals" ? "Totals" : `Line ${index + 1}`;
      const calc = line && calculateLine(line);
      return (
        <RowCrop
          id={`review-crop-${row}`}
          className={cn("scroll-mb-32 @max-[64em]:my-1 @max-[64em]:mr-1 @max-[64em]:ml-2 @min-[64em]:absolute @min-[64em]:right-2", cropAbove ? "@min-[64em]:bottom-[calc(100%-2px)]" : "@min-[64em]:top-[calc(100%-2px)]", "@min-[64em]:left-11 @min-[64em]:z-30 @min-[64em]:shadow-[0_18px_40px_rgba(2,6,24,.22)]")}
          name={name}
          crop={found}
          image={found ? source?.pages[found.page] : undefined}
          addedByHand={!!line && !line.ocrSourceRef}
          compare={line && calc ? <>Compare: {line.productName} · batch {line.batchNumber} · exp {line.expiryMonth}/{line.expiryYear} · qty {line.quantityPurchased} + {line.freeQuantity} free · rate {line.purchaseRate} · qty × rate <b className="text-foreground">{amount(calc.gross)}</b></> : undefined}
          blockers={row === "totals" ? [] : openChecks(state, row, ctx).map(check => check.message)}
          verified={row !== "totals" && status[row] === "verified"}
          next={row !== "totals" && !!nextOpen(row, 1, row)}
          onVerify={row === "totals" || !access.verify ? undefined : () => verify(row, { viaCrop: true })}
          onClose={() => setCrop(null)}
          onShowWhole={props.onWholeBill && (() => props.onWholeBill?.(row === "header" ? "invoice-number" : row === "totals" ? "invoice-reported-netPayable" : `${row}-product`))}
        />
      );
    },
    detailOpen: row => details.has(row),
    setDetail,
    verify: (row, fromKeys) => verify(row, { fromKeys }),
    unverify: row => dispatch({ type: "unverify", row }),
    confirmZeroGst: (row, confirmed) => dispatch({ type: "confirmZeroGst", row, confirmed }),
  };

  const addLine = () => {
    const line = props.newLine();
    dispatch({ type: "addLine", line });
    setFocus({ id: cellDomId({ row: line.localId, field: "productName" }), select: false });
  };
  const removeLine = (id: LocalId) => {
    dispatch({ type: "removeLine", id });
    if (crop === id) setCrop(null);
  };

  return (
    <div ref={root} className="@container text-[calc(0.8125rem+var(--app-text-increase))] leading-[1.35]">
      <div className="mt-0.5 mb-2 flex items-center gap-3 @max-[64em]:flex-wrap @max-[64em]:gap-x-2.5 @max-[64em]:gap-y-1">
        <h2 className="m-0 text-[calc(1.125rem+var(--app-text-increase))] font-semibold tracking-[-0.01em] @max-[64em]:text-[calc(1rem+var(--app-text-increase))]">Review bill</h2>
        {props.title && <span className="text-muted-foreground @max-[64em]:order-3 @max-[64em]:basis-full @max-[64em]:text-[calc(0.75rem+var(--app-text-increase))]">{props.title}</span>}
        <span className="flex-1" />
        {!settled && <span aria-label="Row colours" className="flex items-center gap-2.5 text-[calc(0.75rem+var(--app-text-increase))] text-muted-foreground @max-[64em]:text-[calc(0.6875rem+var(--app-text-increase))]">
          <span><i className="mr-1 inline-block size-2.5 rounded-[2px] bg-destructive align-[-1px]" />Needs verification</span>
          <span><i className="mr-1 inline-block size-2.5 rounded-[2px] bg-success align-[-1px]" />Verified</span>
        </span>}
        {canCrop && props.onWholeBill && (
          <button type="button" className="inline-flex h-7 items-center rounded-md border bg-background px-2.5 text-[calc(0.78125rem+var(--app-text-increase))] font-medium hover:bg-accent @max-[64em]:hidden" onClick={() => props.onWholeBill?.()}>Whole bill</button>
        )}
      </div>
      <BillWideFixes state={state} fixes={billWide} disabled={!access.edit} onPick={(fix, choice) => dispatch({ type: "pickBillWide", fix, choice })} />
      <div className="rounded-[10px] border border-border bg-card">
        <div aria-hidden="true" className="px-2.5 pt-1.5 pb-0.5 pl-[52px] text-[calc(0.6875rem+var(--app-text-increase))] tracking-[0.04em] text-muted-foreground uppercase @max-[64em]:hidden">Bill header</div>
        <HeaderRow ui={ui} detail={props.headerDetail} onSaveSupplier={props.onSaveSupplier} />
        <div aria-hidden="true" className={cn(LINE_GRID, "grid border-b border-border text-[calc(0.6875rem+var(--app-text-increase))] tracking-[0.04em] text-muted-foreground uppercase [overflow-wrap:normal] @max-[64em]:hidden [&>div]:px-1 [&>div]:py-[5px]")}>
          <div /><div className="text-right">#</div><div>Product</div><div>Batch</div><div>Expiry</div><div className="text-right">Qty</div><div className="text-right">Free</div>
          <div className="text-right">Rate</div><div>GST %</div><div className="text-right">Line total</div><div className="pl-0.5">Status</div>
        </div>
        {state.lines.map((line, index) => (
          <LineRow
            key={line.localId} ui={ui} line={line} n={index + 1}
            resolution={state.products[line.localId]} match={props.matches?.[index]} group={groups.get(line.localId)} mismatch={props.mismatches?.[line.localId]}
            removable={access.edit && state.lines.length > 1} detail={props.lineDetail?.(line.localId)}
            onRemove={() => removeLine(line.localId)}
            onCreateCosmetic={props.onCreateCosmetic}
            onCreateNew={props.onCreateNew && (() => props.onCreateNew?.(line.localId))}
            onConfirmMatch={props.onConfirmMatch && (candidate => props.onConfirmMatch?.(line.localId, candidate))}
            onCompleteDetails={props.onCompleteDetails && (() => props.onCompleteDetails?.(line.localId))}
          />
        ))}
        <div className="flex items-center gap-2 border-t border-border py-[3px] pr-2.5 pl-[52px] @max-[64em]:px-2 @max-[64em]:py-1.5">
          {access.edit && (
            <button type="button" className="inline-flex min-h-[1.7em] h-auto items-center rounded-md border bg-background px-2 text-[calc(0.75rem+var(--app-text-increase))] font-medium hover:bg-accent @max-[64em]:min-h-10 @max-[64em]:px-3 @max-[64em]:text-[calc(0.78125rem+var(--app-text-increase))]" onClick={addLine}>+ Add line</button>
          )}
          {!locked && <span className={cn("text-[calc(0.71875rem+var(--app-text-increase))] text-muted-foreground @max-[64em]:hidden")}>Tab moves across a row, to its Verify when the row is ready, and on to the next row. Enter goes down. Esc undoes the cell. J and K walk the rows that need verification.</span>}
        </div>
        <TotalsRows ui={ui} detail={props.totalsDetail} />
      </div>
    </div>
  );
});
