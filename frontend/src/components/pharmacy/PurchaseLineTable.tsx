"use client";

import { useContext, useEffect, useState, type ComponentProps } from "react";
import { LayoutGrid, Rows3 } from "lucide-react";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { ReviewStatus, reviewColors, type ReviewTone } from "@/components/ui/ReviewStatus";
import { CHECK_STOP_RING } from "@/lib/purchase-invoice-review";
import { STOCK_UNITS, stockUnitFor, stockUnitLabel } from "@/lib/stock-unit";
import { usePurchaseFieldTone } from "./PurchaseFieldReview";
import { PurchaseSourceContext, SourceFieldLink } from "./PurchaseSourcePreview";

export type PurchaseLineView = "cards" | "table";

const VIEW_KEY = "purchase-line-view";

/** Remembers, per browser, whether staff review bill lines as cards or as one table. */
export function usePurchaseLineView(): [PurchaseLineView, (view: PurchaseLineView) => void] {
  const [view, setView] = useState<PurchaseLineView>("cards");
  useEffect(() => {
    try {
      if (window.localStorage.getItem(VIEW_KEY) === "table") setView("table");
    } catch { /* storage blocked: keep cards */ }
  }, []);
  const choose = (next: PurchaseLineView) => {
    setView(next);
    try { window.localStorage.setItem(VIEW_KEY, next); } catch { /* storage blocked: choice lasts this visit */ }
  };
  return [view, choose];
}

export function PurchaseLineViewToggle({ view, onChange }: { view: PurchaseLineView; onChange: (view: PurchaseLineView) => void }) {
  const option = (value: PurchaseLineView, label: string, Icon: typeof Rows3) => (
    <button
      type="button"
      aria-pressed={view === value}
      onClick={() => onChange(value)}
      className={`inline-flex min-h-8 items-center gap-1.5 rounded px-2.5 text-sm font-medium focus-visible:outline-2 focus-visible:outline-info ${view === value ? "bg-background shadow-sm" : "text-muted-foreground hover:text-foreground"}`}
    >
      <Icon aria-hidden="true" className="h-4 w-4" />
      {label}
    </button>
  );
  return (
    <div role="group" aria-label="Show products as" className="inline-flex rounded-md border bg-muted p-0.5">
      {option("cards", "Cards", LayoutGrid)}
      {option("table", "Table", Rows3)}
    </div>
  );
}

const SHORT_STATUS: Record<ReviewTone, string> = { error: "Correct", warning: "Check", success: "Checked", neutral: "Not checked" };
const FULL_STATUS: Record<ReviewTone, string> = { error: "Needs correction", warning: "Needs checking", success: "Verified", neutral: "Not checked" };

/**
 * A table cell's review state. It keeps the `${id}-review-state` id the card view uses, so the
 * field's aria-describedby resolves, and pairs colour and icon with a short visible word.
 */
function CellStatus({ id }: { id: string }) {
  const tone = usePurchaseFieldTone(id);
  if (!tone) return null;
  return (
    <span className="mt-1 block">
      <ReviewStatus id={`${id}-review-state`} tone={tone}>
        <span aria-hidden="true">{SHORT_STATUS[tone]}</span>
        <span className="sr-only">{FULL_STATUS[tone]}</span>
      </ReviewStatus>
    </span>
  );
}

function useCellClass(id: string) {
  const source = useContext(PurchaseSourceContext);
  const tone = usePurchaseFieldTone(id);
  return {
    tone,
    // Spinner arrows would take half of a narrow number cell; staff type or use the arrow keys instead.
    className: `h-8 px-2 [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none ${tone ? reviewColors[tone] : ""} ${source.enabled && source.selectedId === id ? "outline-2 outline-info" : ""}`,
  };
}

type LineCellProps = Omit<ComponentProps<typeof Input>, "id"> & { id: string; label: string; cellClassName?: string };

/**
 * One editable value in the bill-line table. The label is visually hidden but stays the field's
 * check stop, so jumping to a check rings the cell exactly as it rings a card field.
 */
export function LineCell({ id, label, cellClassName, className, ...props }: LineCellProps) {
  const { tone, className: inputClass } = useCellClass(id);
  return (
    <div className={`relative ${CHECK_STOP_RING} ${cellClassName ?? ""}`}>
      <label htmlFor={id} className="sr-only">{label}</label>
      <div className="flex items-center">
        <Input
          id={id}
          {...props}
          aria-invalid={tone === "error" || undefined}
          aria-describedby={tone ? `${id}-review-state` : undefined}
          className={`${inputClass} ${className ?? ""}`}
        />
        <SourceFieldLink id={id} label={label} />
      </div>
      <CellStatus id={id} />
    </div>
  );
}

export function LineUnitCell({ id, label, value, locked, onChange }: { id: string; label: string; value: string; locked: boolean; onChange: (unit: string) => void }) {
  const { tone, className } = useCellClass(id);
  const storedText = locked && value.trim() && !stockUnitFor(value) ? value.trim() : undefined;
  return (
    <div className={`relative ${CHECK_STOP_RING}`}>
      <label htmlFor={id} className="sr-only">{label}</label>
      <div className="flex items-center">
        {storedText ? (
          <Input id={id} value={storedText} readOnly aria-describedby={tone ? `${id}-review-state` : undefined} className={className} />
        ) : (
          <NativeSelect
            id={id}
            value={stockUnitLabel(value) ?? ""}
            onChange={event => onChange(event.target.value)}
            aria-invalid={tone === "error" || undefined}
            aria-describedby={tone ? `${id}-review-state` : undefined}
            className={`w-full rounded-md ${className}`}
          >
            <option value="">Choose</option>
            {STOCK_UNITS.map(unit => <option key={unit.stored} value={unit.label}>{unit.label}</option>)}
          </NativeSelect>
        )}
        <SourceFieldLink id={id} label={label} />
      </div>
      <CellStatus id={id} />
    </div>
  );
}
