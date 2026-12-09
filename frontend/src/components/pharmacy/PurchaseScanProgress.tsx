"use client";

import { useEffect, useState } from "react";

const STEPS = [
  { stage: "uploading", label: "Uploading" },
  { stage: "reading", label: "Reading the bill" },
  { stage: "checking", label: "Checking with a second read" },
  { stage: "matching", label: "Matching products" },
] as const;

const stepOf = (stage: unknown) => STEPS.findIndex(step => step.stage === stage);

function minutes(ms: number) {
  const seconds = Math.floor(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export function PurchaseScanProgress({ scanId }: { scanId: string }) {
  const [step, setStep] = useState(0);
  const [startedAt] = useState(() => Date.now());
  const [now, setNow] = useState(startedAt);

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const response = await fetch(`/api/pharmacy/purchase-invoices/ocr/progress/${scanId}`, { credentials: "include" });
        const reached = response.ok ? stepOf((await response.json())?.stage) : -1;
        if (!stopped && reached > 0) setStep(current => Math.max(current, reached));
      } catch {}
      if (!stopped) timer = setTimeout(poll, 1000);
    };
    timer = setTimeout(poll, 1000);
    const clock = setInterval(() => setNow(Date.now()), 1000);
    return () => { stopped = true; clearTimeout(timer); clearInterval(clock); };
  }, [scanId]);

  const current = STEPS[step];
  return (
    <div className="rounded-lg border bg-muted/30 p-4 text-sm" aria-live="polite">
      <div className="flex items-baseline justify-between gap-3">
        <p className="font-medium">{current.label}…</p>
        <p className="tabular-nums text-muted-foreground">{minutes(now - startedAt)}</p>
      </div>
      <div role="progressbar" aria-label="Bill scan" aria-valuemin={1} aria-valuemax={STEPS.length}
        aria-valuenow={step + 1} aria-valuetext={`Step ${step + 1} of ${STEPS.length}: ${current.label}`}
        className="mt-3 grid grid-cols-4 gap-1">
        {STEPS.map((item, index) => (
          <span key={item.stage} className={`h-1.5 rounded-full ${index < step ? "bg-primary" : index === step ? "animate-pulse bg-primary/60" : "bg-muted"}`} />
        ))}
      </div>
      <ol className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1 text-xs text-muted-foreground md:grid-cols-4">
        {STEPS.map((item, index) => (
          <li key={item.stage} className={index === step ? "font-medium text-foreground" : undefined}
            aria-current={index === step ? "step" : undefined}>
            {index < step ? "✓ " : ""}{item.label}
          </li>
        ))}
      </ol>
      <p className="mt-3 text-xs text-muted-foreground">Keep this page open until the scan finishes.</p>
    </div>
  );
}
