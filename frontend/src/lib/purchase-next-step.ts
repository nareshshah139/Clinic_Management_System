export type NextStepKind = 'apply-fixes' | 'next-check' | 'final';

export type NextStep = { kind: NextStepKind; label: string };

/**
 * @cc [owner:nareshshah139,label:product] purchase-next-step-order
 * The step MUST name where the review table's own flow stands, and MUST NOT add a press to it. While any row is
 * open: apply the picked rows when some are picked, otherwise go to the first open row. With no row open it MUST be the
 * final action under its own label, even while optional picked rows wait, so declining a suggestion never leaves the
 * final action out of reach. The label MUST name the picked or open count, taken from the table's rows alone, so nothing
 * is remembered between renders.
 */
export function nextStep({ picked, open, finalLabel }: {
  picked: number;
  open: number;
  finalLabel: string;
}): NextStep {
  if (open > 0 && picked > 0) return { kind: 'apply-fixes', label: `Apply ${picked} ${picked === 1 ? 'fix' : 'fixes'}` };
  if (open > 0) return { kind: 'next-check', label: `Next check · ${open} left` };
  return { kind: 'final', label: finalLabel };
}
