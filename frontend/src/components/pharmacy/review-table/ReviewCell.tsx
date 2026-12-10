"use client";
import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import type { CellView } from "@/lib/purchase-review/checks";
import type { SuggestedFix } from "@/lib/purchase-suggested-fixes";

export type InlineChoice = { fix: SuggestedFix; choice: number; label: string; title: string };

export const amount = (value: number) =>
  (value < -0.004 ? "−" : "") + Math.abs(value).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export const FIX_BUTTON =
  "inline-flex h-[19px] items-center whitespace-nowrap rounded-[5px] border border-dashed border-destructive bg-background px-1.5 text-[11.5px] font-semibold text-destructive-text hover:border-solid hover:bg-destructive-soft max-[720px]:h-8 max-[720px]:text-[12px]";
export const LINK_BUTTON = "border-0 bg-transparent p-0 text-[11.5px] text-muted-foreground underline";
export const CHIP = "inline-flex h-[19px] items-center gap-1 whitespace-nowrap rounded-[5px] px-1.5 text-[11.5px] font-medium max-[720px]:h-8 max-[720px]:text-[12px]";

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
  hot?: boolean;
  readOnly?: boolean;
  tabIndex?: number;
  choices?: readonly InlineChoice[];
  extra?: ReactNode;
  className?: string;
  /** On phones the value box and the line under it (why, fixes) become separate items of the row, placed by these. */
  phone?: { box: string; sub: string };
  inputClassName?: string;
  onEdit: (value: string) => void;
  onChoose?: (choice: InlineChoice) => void;
  onUndoLearned?: () => void;
  onEnter?: () => void;
};

/**
 * @cc [owner:nareshshah139,label:product] review-fixes-inline
 * A fix MUST show its suggested value beside the value it replaces and the known differences. A fix that changes one
 * row MUST sit in the cell it changes. A fix that changes several lines MUST show once above the table, unpicked, with
 * undo, and MUST show no crop.
 */
export function ReviewCell(props: CellProps) {
  const { view, readOnly, onEdit } = props;
  const input = useRef<HTMLInputElement & HTMLSelectElement>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const origin = useRef("");
  const hot = props.hot ?? view.hot;
  const shown = draft ?? view.value;
  const why = props.why ?? (props.choices?.length ? undefined : view.why);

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
    "data-review-cell": props.field,
    "data-review-cell-row": props.row,
    tabIndex: props.tabIndex,
    onFocus: () => { origin.current = view.value; setDraft(view.value); },
    onBlur: () => setDraft(null),
    onKeyDown: keyDown,
    className: cn(
      "relative block h-[22px] w-full min-w-0 rounded border-0 bg-transparent px-[5px] py-0.5 text-ellipsis tabular-nums outline-none",
      "hover:shadow-[inset_0_0_0_1px_var(--input)] focus:z-[2] focus:bg-background focus:shadow-[0_0_0_2px_var(--ring)]",
      "placeholder:italic placeholder:text-muted-foreground max-[720px]:h-[26px] max-[720px]:px-[3px]",
      props.align === "right" && "text-right",
      props.kind === "date" && "[&::-webkit-calendar-picker-indicator]:hidden",
      hot && "font-medium text-destructive-text",
      props.inputClassName,
    ),
  };
  const was = view.was !== undefined ? (view.was === "" ? "blank" : view.was) : undefined;
  const phone = props.phone;
  return (
    <div data-hot={hot || undefined} className={cn(
      "relative min-w-0 rounded-[5px]",
      hot && (phone ? "min-[720px]:bg-destructive-soft min-[720px]:shadow-[inset_0_0_0_1px_var(--destructive-border)]" : "bg-destructive-soft shadow-[inset_0_0_0_1px_var(--destructive-border)]"),
      phone && "max-[720px]:contents",
      props.className,
    )}>
      <div className={cn(phone && "min-w-0 rounded-[5px]", phone?.box, phone && hot && "max-[720px]:bg-destructive-soft max-[720px]:shadow-[inset_0_0_0_1px_var(--destructive-border)]")}>
      {props.caption && <span aria-hidden="true" className="block truncate px-[5px] text-[10.5px] text-muted-foreground">{props.caption}</span>}
      {props.kind === "select" ? (
        <select {...common} value={shown} disabled={readOnly} onChange={event => { setDraft(event.target.value); onEdit(event.target.value); }}>
          {!props.options?.some(option => option.value === shown) && <option value={shown}>{shown || "—"}</option>}
          {props.options?.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
      ) : (
        <input
          {...common}
          type={props.kind === "date" ? "date" : "text"}
          value={shown}
          readOnly={readOnly}
          placeholder={props.placeholder}
          spellCheck={false}
          autoComplete="off"
          onChange={event => { setDraft(event.target.value); onEdit(event.target.value); }}
        />
      )}
      {props.aliases?.map(alias => <span key={alias} id={alias} tabIndex={-1} className="sr-only" onFocus={() => input.current?.focus()} />)}
      {(was !== undefined || props.note) && (
        <span className={cn("block truncate px-[5px] text-[10.5px] text-muted-foreground", props.align === "right" && "text-right")} title={was !== undefined ? `Was ${was}` : undefined}>
          {was !== undefined && <s className="decoration-1">{was}</s>}
          {was !== undefined && props.note ? " · " : null}
          {props.note}
        </span>
      )}
      </div>
      {(why || props.choices?.length || view.learned || props.extra) && (
        <div className={cn("flex flex-wrap items-center gap-x-1.5 gap-y-[3px] px-[5px] pb-px text-[11.5px]", phone?.sub)}>
          {why && <span className="text-destructive-text" title={props.whyTitle}>{why}</span>}
          {props.choices?.map(choice => (
            <button key={`${choice.fix.id}:${choice.choice}`} type="button" tabIndex={-1} className={FIX_BUTTON} title={choice.title} onClick={() => props.onChoose?.(choice)}>
              {choice.label}
            </button>
          ))}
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
