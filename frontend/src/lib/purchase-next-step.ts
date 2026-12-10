export type NextStepKind = 'apply-fixes' | 'go-to-fixes' | 'next-check' | 'final';

export type NextStep = { kind: NextStepKind; label: string };

/**
 * @cc [owner:nareshshah139,label:product] purchase-next-step-order
 * The step MUST be the first that applies: apply the picked fixes; go to the suggested fixes once
 * per reading while some are shown; go to the next check while one has not been offered; then the final action
 * under its own label. Declining a fix or walking past a check MUST never leave the final action
 * out of reach. The label MUST name the picked or open count. A check counts only while its issue is
 * current: one the values to be saved already satisfy MUST NOT count, offer or require a press.
 */
export function nextStep({ fixes, picked, fixesSeen, checks, checksAhead, finalLabel }: {
  fixes: number;
  picked: number;
  fixesSeen: boolean;
  checks: number;
  checksAhead: boolean;
  finalLabel: string;
}): NextStep {
  if (picked > 0) return { kind: 'apply-fixes', label: `Apply ${picked} ${picked === 1 ? 'fix' : 'fixes'}` };
  if (fixes > 0 && !fixesSeen) return { kind: 'go-to-fixes', label: 'Go to suggested fixes' };
  if (checks > 0 && checksAhead) return { kind: 'next-check', label: `Next check · ${checks} left` };
  return { kind: 'final', label: finalLabel };
}
