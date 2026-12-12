"use client";

import type { ReactNode } from "react";
import { CheckCircle2, Circle, FileSearch } from "lucide-react";
import { ReviewStatus, reviewColors } from "@/components/ui/ReviewStatus";

// Keep aligned with PharmacyPurchaseInvoiceService's reconciliation tolerance.
const reconciliationTolerance = 1;

const money = (value: number) =>
  new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" }).format(
    value,
  );

export function invoiceTotalState(calculated: number, printed: unknown) {
  const hasPrinted =
    printed !== null &&
    printed !== undefined &&
    printed !== "" &&
    Number.isFinite(Number(printed));
  const difference = hasPrinted && Number.isFinite(calculated)
    ? (Math.round(calculated * 100) - Math.round(Number(printed) * 100)) / 100
    : null;
  const withinTolerance = difference !== null && Math.abs(difference) <= reconciliationTolerance;
  const tone = difference === null ? "warning" : difference === 0 ? "success" : withinTolerance ? "neutral" : "error";
  const label = difference === null
    ? "Enter bill total to compare"
    : difference === 0
      ? "Totals match"
      : withinTolerance
        ? `${money(difference)} — within ${money(reconciliationTolerance)} tolerance`
        : `${money(difference)} — check amounts`;
  return { hasPrinted, difference, withinTolerance, tone, label } as const;
}

export function billTotalLine(calculated: number, printed: unknown) {
  const { hasPrinted, difference, withinTolerance } = invoiceTotalState(calculated, printed);
  if (!hasPrinted || difference === null || !withinTolerance) return null;
  const apart = difference === 0 ? "" : ` (${money(Math.abs(difference))} apart)`;
  return `Bill total ${money(Number(printed))} · matches within ${money(reconciliationTolerance).replace(/\.00$/, "")}${apart}`;
}

/**
 * @cc [owner:nareshshah139,label:product] invoice-verification-summary
 * Only a server-confirmed stock commit may show the final step as complete. Zero OCR flags MUST
 * NOT imply human verification. Missing printed totals MUST stay unknown; a difference exceeding
 * one paise MUST be shown with its amount. Linked receipts MUST name the final action Post bill
 * rather than Add stock. The stepper carries no links; the review table holds the one count.
 */
/**
 * @cc [owner:nareshshah139,label:product] invoice-total-tolerance
 * Nonzero differences up to and including INR 1 MUST show their amount and tolerance as
 * informational, not as an error or human verification. Larger differences MUST request correction.
 * Other invoice checks and final approval remain required whatever the difference. The Check bill
 * total section MUST use this same comparison: it may start collapsed only while the difference is
 * within the tolerance, and MUST start open when no printed total was entered.
 */
export function PurchaseReviewSummary({
  hasContent,
  saved,
  committed,
  cancelled,
  unknown,
  stockReceivedEarlier = false,
  tableShown = false,
  hasTotalRow = false,
  compact = false,
  legend,
  calculated,
  printed,
}: {
  hasContent: boolean;
  saved: boolean;
  committed: boolean;
  cancelled: boolean;
  unknown: boolean;
  stockReceivedEarlier?: boolean;
  tableShown?: boolean;
  hasTotalRow?: boolean;
  compact?: boolean;
  legend?: ReactNode;
  calculated: number;
  printed: unknown;
}) {
  const { hasPrinted, difference, withinTolerance, tone: differenceTone, label: differenceLabel } = invoiceTotalState(calculated, printed);
  const compare = difference === null || !tableShown || (!withinTolerance && !hasTotalRow);
  const current = committed && !unknown ? 3 : saved ? 2 : hasContent ? 1 : 0;
  const paused = unknown || cancelled;
  return (
    <section aria-label="Invoice progress" className={compact ? "space-y-2 py-1" : "space-y-3 border-y py-4"}>
      <div className={compact ? "flex flex-wrap items-center gap-x-6 gap-y-1" : undefined}>
      <ol className={compact ? "flex flex-wrap items-center gap-x-5 gap-y-1 text-sm" : "grid grid-cols-3 gap-3 text-sm"}>
        {["Scan or type", "Check details", stockReceivedEarlier ? "Post bill" : "Add stock"].map((label, index) => {
          const complete = !paused && current > index;
          const Icon = complete
            ? CheckCircle2
            : current === index
              ? FileSearch
              : Circle;
          const active = !paused && current === index;
          return (
            <li
              key={label}
              aria-current={active ? "step" : undefined}
              className={compact
                ? `flex items-center gap-1.5 ${active ? "font-semibold" : "text-muted-foreground"}`
                : `flex items-center gap-2 rounded-md border p-2 ${complete ? reviewColors.success : active ? reviewColors.warning : reviewColors.neutral}`}
            >
              <Icon aria-hidden="true" className="h-4 w-4 shrink-0" />
              <span>
                {index + 1}. {label}
                <span className="sr-only">{complete ? " complete" : ""}</span>
              </span>
            </li>
          );
        })}
      </ol>
      {compact && legend}
      </div>
      {hasContent && (committed || cancelled || compare) && (
        <dl
          aria-label="Compare bill total"
          className="flex flex-wrap gap-x-8 gap-y-2 text-sm"
        >
          <div>
            <dt className="text-muted-foreground">Bill total</dt>
            <dd className="font-semibold">
              {hasPrinted ? money(Number(printed)) : "Not entered"}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Calculated total</dt>
            <dd className="font-semibold">{money(calculated)}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Difference</dt>
            <dd className="mt-1">
              <ReviewStatus tone={differenceTone}>{differenceLabel}</ReviewStatus>
            </dd>
          </div>
        </dl>
      )}
    </section>
  );
}
