"use client";
import { useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { money } from "@/lib/purchase-review/calc";
import type { CellView } from "@/lib/purchase-review/checks";
import type { SuggestedFix } from "@/lib/purchase-suggested-fixes";

export type InlineChoice = { fix: SuggestedFix; choice: number; label: string; title: string; /** Known differences shown beside the choice. */ note?: string };

const grouped = (value: number, decimals: number) =>
  (value < 0 ? "−" : "") + Math.abs(value).toLocaleString("en-IN", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });

/** A calculated amount, rounded to paise exactly as posting rounds it. */
export const amount = (value: number) => grouped(money(value), 2);

/**
 * A typed money value as the table shows it: an amount rounded to paise as it posts, a price with every decimal it holds
 * so a rate of 12.345 never reads as 12.35. Text that is not a plain number shows as typed, so a bad value stays visible.
 */
const shownMoney = (value: string, kind: "amount" | "price") => {
  const text = value.trim();
  if (text === "" || !Number.isFinite(Number(text))) return value;
  if (kind === "amount") return amount(Number(text));
  const decimals = /\.(\d+)$/.exec(text)?.[1].length ?? 0;
  return grouped(Number(text), Math.min(20, Math.max(2, decimals)));
};

export const FIX_BUTTON =
  "inline-flex min-h-[1.65em] h-auto max-w-full items-center rounded-[5px] text-left [overflow-wrap:anywhere] border border-dashed border-destructive bg-background px-1.5 text-[calc(0.71875rem+var(--app-text-increase))] font-semibold text-destructive-text hover:border-solid hover:bg-destructive-soft @max-[64em]:min-h-8 @max-[64em]:text-[calc(0.75rem+var(--app-text-increase))]";
export const LINK_BUTTON = "border-0 bg-transparent p-0 text-[calc(0.71875rem+var(--app-text-increase))] text-muted-foreground underline";
export const CHIP = "inline-flex min-h-[1.65em] h-auto items-center gap-1 whitespace-nowrap rounded-[5px] px-1.5 text-[calc(0.71875rem+var(--app-text-increase))] font-medium @max-[64em]:min-h-8 @max-[64em]:text-[calc(0.75rem+var(--app-text-increase))]";

/**
 * A text cell and its invisible copy share one grid area. The copy sets the size, so a long value wraps onto more lines
 * instead of being cut off; its extra 2px on the right makes it wrap no later than the field, which keeps room for the caret.
 * `data-field-mirror` gives the copy the field's phone font size from inventory-readability.css.
 */
const WRAP = "col-start-1 row-start-1 whitespace-pre-wrap [overflow-wrap:anywhere]";

type CellProps = {
  id: string;
  /** Older ids this cell also answers to, such as the year half of a composite expiry. */
  aliases?: readonly string[];
  label: string;
  caption?: ReactNode;
  view: CellView;
  row: string;
  field: string;
  kind?: "text" | "date" | "select";
  options?: readonly { value: string; label: string }[];
  align?: "right";
  placeholder?: string;
  note?: ReactNode;
  why?: ReactNode;
  whyTitle?: string;
  /** The row shows this cell's check message under its cells, because the cell is too narrow to hold it. */
  whyApart?: boolean;
  hot?: boolean;
  readOnly?: boolean;
  tabIndex?: number;
  choices?: readonly InlineChoice[];
  extra?: ReactNode;
  className?: string;
  /** On phones the value box and the line under it (why, fixes) become separate items of the row, placed by these. */
  phone?: { box: string; sub: string };
  /** On phones a text cell is as wide as its value, up to the row, and never narrower than this many characters. */
  fit?: number;
  /** A money value: shown in the amount or price format until the cell is edited, which starts from the stored value. */
  money?: "amount" | "price";
  inputClassName?: string;
  onEdit: (value: string) => void;
  onChoose?: (choice: InlineChoice) => void;
  onUndoLearned?: () => void;
  onEnter?: () => void;
};

/** The check message a cell shows: its own, or the view's unless a fix in the cell already says what is wrong. */
export const cellWhy = (props: Pick<CellProps, "why" | "choices" | "view">) => props.why ?? (props.choices?.length ? undefined : props.view.why);

/** Where a cell's check message is, inside the cell or under the row's cells; the field names it with aria-describedby. */
export const whyId = (cellId: string) => `${cellId}-why`;

/**
 * @cc [owner:nareshshah139,label:accessibility] review-cell-whole-value
 * A cell MUST show its whole value at every width and text size: a text value longer than its cell wraps onto more lines
 * and MUST NOT be cut off, ended with an ellipsis or scrolled out of view, and a date MUST show its whole date or its
 * whole blank "dd/mm/yyyy" pattern. A caption,
 * note or check message MUST wrap rather than end with an ellipsis. On phones a cell MUST NOT be wider than its row, and an
 * inline fix's label MUST wrap inside the table.
 */
/**
 * @cc [owner:nareshshah139,label:calculation] review-cell-amount-format
 * A money cell that is not being edited MUST show its value, and its struck-through verified value, as en-IN: an amount
 * with two decimals, rounded to paise as it posts ("1,120.00"), and a rate or MRP with at least two decimals and every
 * decimal it holds ("12.345"). Text that is not a plain number MUST show as typed. Editing MUST start from the stored
 * value, and showing or leaving the cell MUST NOT change the stored value.
 */
/**
 * @cc [owner:nareshshah139,label:product] review-fixes-inline
 * A fix MUST show its suggested value beside the value it replaces and the known differences. A fix that changes one
 * row MUST sit in the cell it changes. A fix that changes several lines MUST show once above the table, unpicked, with
 * undo, and MUST show no crop.
 */
export function ReviewCell(props: CellProps) {
  const { view, readOnly, onEdit } = props;
  const input = useRef<HTMLInputElement & HTMLSelectElement & HTMLTextAreaElement>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const origin = useRef("");
  const hot = props.hot ?? view.hot;
  const shown = draft ?? (props.money ? shownMoney(view.value, props.money) : view.value);
  const why = cellWhy(props);

  const keyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (!readOnly && origin.current !== view.value) onEdit(origin.current);
      setDraft(origin.current);
      input.current?.select?.();
    } else if (event.key === "Enter") {
      event.preventDefault();
      setDraft(null);
      origin.current = view.value;
      props.onEnter?.();
    }
  };
  const common = {
    ref: input,
    id: props.id,
    "aria-label": props.label,
    "aria-invalid": hot || undefined,
    "aria-describedby": why ? whyId(props.id) : undefined,
    "data-review-cell": props.field,
    "data-review-cell-row": props.row,
    tabIndex: props.tabIndex,
    onFocus: () => { origin.current = view.value; setDraft(view.value); },
    onBlur: () => setDraft(null),
    onKeyDown: keyDown,
    className: cn(
      "relative block h-auto w-full min-w-0 rounded border-0 bg-transparent px-[5px] py-0.5 tabular-nums outline-none",
      "hover:shadow-[inset_0_0_0_1px_var(--input)] focus:z-[2] focus:bg-background focus:shadow-[0_0_0_2px_var(--ring)]",
      "placeholder:italic placeholder:text-muted-foreground @max-[64em]:min-h-[1.75em] @max-[64em]:px-[3px]",
      props.align === "right" && "text-right",
      props.kind === "date" && "[&::-webkit-calendar-picker-indicator]:hidden",
      hot && "font-medium text-destructive-text",
      props.inputClassName,
    ),
  };
  const was = view.was !== undefined ? (view.was === "" ? "blank" : props.money ? shownMoney(view.was, props.money) : view.was) : undefined;
  const phone = props.phone;
  return (
    <div data-review-cell-box="" data-hot={hot || undefined} className={cn(
      "relative min-w-0 max-w-full rounded-[5px]",
      hot && (phone ? "@min-[64em]:bg-destructive-soft @min-[64em]:shadow-[inset_0_0_0_1px_var(--destructive-border)]" : "bg-destructive-soft shadow-[inset_0_0_0_1px_var(--destructive-border)]"),
      phone && "@max-[64em]:contents",
      props.className,
    )}>
      <div className={cn(phone && "min-w-0 rounded-[5px]", phone?.box, phone && hot && "@max-[64em]:bg-destructive-soft @max-[64em]:shadow-[inset_0_0_0_1px_var(--destructive-border)]")}>
      {props.caption && <span aria-hidden="true" className="block px-[5px] text-[calc(0.65625rem+var(--app-text-increase))] text-muted-foreground">{props.caption}</span>}
      {props.kind === "select" ? (
        <select {...common} value={shown} disabled={readOnly} onChange={event => { setDraft(event.target.value); onEdit(event.target.value); }}>
          {!props.options?.some(option => option.value === shown) && <option value={shown}>{shown || "—"}</option>}
          {props.options?.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
      ) : props.kind === "date" ? (
        <input {...common} type="date" value={shown} readOnly={readOnly} onChange={event => { setDraft(event.target.value); onEdit(event.target.value); }} />
      ) : (
        <div style={props.fit ? { "--cell-min": props.fit } as CSSProperties : undefined} className={cn("grid max-w-full", props.fit && "@max-[64em]:w-max @max-[64em]:min-w-[calc(var(--cell-min)*1.1ch+0.7em)]")}>
          <span aria-hidden="true" data-field-mirror className={cn(common.className, WRAP, "invisible pr-[7px] @max-[64em]:pr-[5px]")}>{`${shown || props.placeholder || ""}\u200b`}</span>
          <textarea
            {...common}
            className={cn(common.className, WRAP, "resize-none overflow-hidden")}
            rows={1}
            cols={1}
            value={shown}
            readOnly={readOnly}
            placeholder={props.placeholder}
            spellCheck={false}
            autoComplete="off"
            onChange={event => { const value = event.target.value.replace(/\s*[\r\n]+\s*/g, " "); setDraft(value); onEdit(value); }}
          />
        </div>
      )}
      {props.aliases?.map(alias => <span key={alias} id={alias} tabIndex={-1} className="sr-only" onFocus={() => input.current?.focus()} />)}
      {(was !== undefined || props.note) && (
        <span className={cn("block px-[5px] text-[calc(0.65625rem+var(--app-text-increase))] text-muted-foreground", props.align === "right" && "text-right")}>
          {was !== undefined && <s className="decoration-1">{was}</s>}
          {was !== undefined && props.note ? " · " : null}
          {props.note}
        </span>
      )}
      </div>
      {((why && !props.whyApart) || props.choices?.length || view.learned || props.extra) && (
        <div className={cn("flex flex-wrap items-center gap-x-1.5 gap-y-[3px] px-[5px] pb-px text-[calc(0.71875rem+var(--app-text-increase))]", phone?.sub)}>
          {why && !props.whyApart && <span id={whyId(props.id)} data-review-why="" className="text-destructive-text" title={props.whyTitle}>{why}</span>}
          {props.choices?.map(choice => (
            <button key={`${choice.fix.id}:${choice.choice}`} type="button" tabIndex={-1} className={FIX_BUTTON} title={choice.title} onClick={() => props.onChoose?.(choice)}>
              {choice.label}
            </button>
          ))}
          {props.choices?.map(choice => choice.note && <span key={`${choice.fix.id}:${choice.choice}:note`} className="text-muted-foreground">{choice.note}</span>)}
          {view.learned && <>
            <span className="text-muted-foreground">learned</span>
            {props.onUndoLearned && <button type="button" tabIndex={-1} className={LINK_BUTTON} onClick={props.onUndoLearned}>undo</button>}
          </>}
          {props.extra}
        </div>
      )}
    </div>
  );
}
