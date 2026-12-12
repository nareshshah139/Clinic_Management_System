'use client';

import { ChevronRight } from 'lucide-react';
import { useState, type ReactNode, type SyntheticEvent } from 'react';

export function useReviewDisclosure(needsReview: boolean) {
  const [open, setOpen] = useState(needsReview);
  const [previousNeed, setPreviousNeed] = useState(needsReview);
  if (needsReview !== previousNeed) {
    setPreviousNeed(needsReview);
    if (needsReview) setOpen(true);
  }
  return { open, onToggle: (event: SyntheticEvent<HTMLDetailsElement>) => setOpen(event.currentTarget.open) };
}

/**
 * @cc [owner:nareshshah139,label:product] purchase-review-sections-collapse-when-clean
 * A review section MUST render its fields in full only while it needs the reviewer. Otherwise it MUST
 * show one summary line that names its current state and expands on demand. A section that needs
 * the reviewer MUST start expanded and, once expanded, MUST stay expanded until the reviewer
 * collapses it. Every field that a check, fix or validation error can focus MUST sit inside the
 * native `details`, so that focusing it opens the section first. A summary line MUST NOT state a
 * match while any field the section holds carries an open error or warning. Every field that
 * needs the reviewer MUST also be reachable from its row in the review table, and jumping from a
 * row MUST open the field.
 */
export function PurchaseReviewSection({ id, summary, needsReview, className = '', children }: {
  id?: string;
  summary: ReactNode;
  needsReview: boolean;
  className?: string;
  children: ReactNode;
}) {
  const disclosure = useReviewDisclosure(needsReview);
  return <details id={id} className={`group ${className}`} {...disclosure}>
    <summary className="flex min-h-9 cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-1 text-sm [&::-webkit-details-marker]:hidden">
      <ChevronRight aria-hidden="true" className="h-4 w-4 shrink-0 transition-transform group-open:rotate-90" />
      {summary}
    </summary>
    {children}
  </details>;
}
