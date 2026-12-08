'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';

export type SuggestedMatch = {
  lineIndex: number;
  billName: string;
  product: { name: string; packSizeLabel?: string | null; manufacturerName?: string | null };
  differences: string[];
};

/**
 * @cc [owner:nareshshah139,label:product] purchase-bulk-match-shown-first
 * Matching several lines at once MUST show each bill name beside its suggested saved product and the known
 * differences before the single confirmation, and MUST confirm only the rows left ticked. It MUST NOT save,
 * review or post the invoice or change stock.
 */
export function PurchaseSuggestedMatches({ rows, disabled, onConfirm, onChooseOther }: {
  rows: SuggestedMatch[];
  disabled: boolean;
  onConfirm: (lineIndexes: number[]) => void;
  onChooseOther: (lineIndex: number) => void;
}) {
  const [skipped, setSkipped] = useState<ReadonlySet<number>>(new Set());
  if (!rows.length) return null;
  const chosen = rows.filter(row => !skipped.has(row.lineIndex)).map(row => row.lineIndex);
  const toggle = (lineIndex: number) => setSkipped(current => {
    const next = new Set(current);
    if (!next.delete(lineIndex)) next.add(lineIndex);
    return next;
  });
  return <section data-purchase-local-controls aria-label="Suggested products" className="space-y-3 rounded-md border bg-background p-3">
    <div>
      <h6 className="font-semibold">Closest saved products</h6>
      <p className="text-muted-foreground">Compare each bill line with its suggested product and what differs. Untick any that are wrong, then use the rest in one step. Stock does not change until you add it.</p>
    </div>
    <ul className="space-y-2">
      {rows.map(row => <li key={row.lineIndex} className="flex flex-wrap items-start justify-between gap-2">
        <label className="flex min-w-0 items-start gap-2">
          <input type="checkbox" className="mt-1" checked={!skipped.has(row.lineIndex)} disabled={disabled} onChange={() => toggle(row.lineIndex)}
            aria-label={`Use ${row.product.name} for line ${row.lineIndex + 1}`} />
          <span className="min-w-0">
            <span className="block break-words">Line {row.lineIndex + 1} · {row.billName}</span>
            <span className="block break-words font-medium">→ {[row.product.name, row.product.packSizeLabel, row.product.manufacturerName].filter(Boolean).join(' · ')}</span>
            {row.differences.length > 0 && <span className="block text-warning-text">{row.differences.join(' · ')}</span>}
          </span>
        </label>
        <Button type="button" size="sm" variant="ghost" disabled={disabled} onClick={() => onChooseOther(row.lineIndex)}
          aria-label={`Choose another product for line ${row.lineIndex + 1}`}>Choose another</Button>
      </li>)}
    </ul>
    <Button type="button" disabled={disabled || !chosen.length} onClick={() => onConfirm(chosen)}>
      Use {chosen.length === rows.length && rows.length > 1 ? `all ${chosen.length}` : chosen.length} suggested {chosen.length === 1 ? 'product' : 'products'}
    </Button>
  </section>;
}
