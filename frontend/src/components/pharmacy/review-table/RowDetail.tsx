"use client";
import type { ReactNode } from "react";

export const DETAIL_GRID = "grid max-w-[1100px] grid-cols-[repeat(auto-fill,minmax(9.2em,1fr))] gap-x-2 gap-y-1 @max-[64em]:grid-cols-[repeat(auto-fill,minmax(6.8rem,1fr))]";
export const DETAIL_CELL = "border border-border bg-background";

/** A value the row computes and nobody types. */
export function ReadOnlyValue({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="px-[5px] py-0.5">
      <span className="block text-[calc(0.65625rem+var(--app-text-increase))] text-muted-foreground">{label}</span>
      <b className="block pt-[3px] font-medium tabular-nums">{children}</b>
    </div>
  );
}

/**
 * @cc [owner:nareshshah139,label:accessibility] review-row-detail-native
 * A row's detail MUST be a native disclosure, so opening it from anywhere (the row's toggle, the walk, or a correction
 * target inside it) shows the same cells, and its open state MUST follow whichever opened or closed it.
 */
export function RowDetail({ id, label, open, onToggle, children }: { id: string; label: string; open: boolean; onToggle: (open: boolean) => void; children: ReactNode }) {
  return (
    <details id={id} open={open} onToggle={event => { if (event.currentTarget.open !== open) onToggle(event.currentTarget.open); }}>
      <summary tabIndex={-1} className="sr-only">{label}</summary>
      <div className="border-t border-dashed border-border bg-muted/40 py-1.5 pr-2 pl-[52px] @max-[64em]:px-2">{children}</div>
    </details>
  );
}
