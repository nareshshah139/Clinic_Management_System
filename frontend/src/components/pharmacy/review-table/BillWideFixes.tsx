"use client";
import { cn } from "@/lib/utils";
import type { ReviewState } from "@/lib/purchase-review/model";
import type { SuggestedFix } from "@/lib/purchase-suggested-fixes";
import { LINK_BUTTON } from "./ReviewCell";

const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * @cc [owner:nareshshah139,label:product] review-fixes-inline
 * A fix MUST show its suggested value beside the value it replaces and the known differences. A fix that changes one
 * row MUST sit in the cell it changes. A fix that changes several lines MUST show once above the table, unpicked, with
 * undo, and MUST show no crop.
 */
export function BillWideFixes({ state, fixes, disabled, onPick }: { state: ReviewState; fixes: readonly SuggestedFix[]; disabled?: boolean; onPick: (fix: SuggestedFix, choice: number | null) => void }) {
  if (!fixes.length) return null;
  return <>
    {fixes.map(fix => {
      const picked = state.billWide[fix.id]?.choice;
      const name = `${fix.where} · ${fix.what}`;
      return (
        <div key={fix.id} role="radiogroup" aria-label={name} className={cn(
          "mb-2 flex flex-wrap items-center gap-x-3 gap-y-[3px] rounded-lg border px-3 py-[5px] text-[calc(0.8125rem+var(--app-text-increase))]",
          picked === undefined ? "border-destructive-border bg-destructive-soft text-destructive-text" : "border-border bg-background text-foreground",
          "@max-[64em]:px-[9px] @max-[64em]:py-[7px]",
        )}>
          <b className="font-semibold">{name}</b>
          {fix.choices.map((choice, index) => choice.patch && (
            <label key={index} className={cn(
              "inline-flex cursor-pointer items-center gap-1.5 rounded-md border bg-background px-2 py-px font-medium text-foreground @max-[64em]:basis-full @max-[64em]:px-2 @max-[64em]:py-1.5",
              picked === index && "border-primary shadow-[inset_0_0_0_1px_var(--primary)]",
            )}>
              <input type="radio" className="m-0" name={fix.id} checked={picked === index} disabled={disabled} onChange={() => onPick(fix, index)} />
              {sentence(choice.source)}: {choice.text}
            </label>
          ))}
          {picked !== undefined && !disabled && <button type="button" className={LINK_BUTTON} onClick={() => onPick(fix, null)}>undo</button>}
          <span className="text-[calc(0.75rem+var(--app-text-increase))] opacity-95">
            {fix.notes.join(" · ")}
            {picked !== undefined && ` · picked for ${fix.where.charAt(0).toLowerCase()}${fix.where.slice(1)}; each line still needs its own verify`}
          </span>
        </div>
      );
    })}
  </>;
}
