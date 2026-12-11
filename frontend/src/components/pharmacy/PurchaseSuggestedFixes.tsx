'use client';

import { Button } from '@/components/ui/button';
import { LINE_SOURCE_IDS } from '@/lib/purchase-invoice-source';
import { appliedFixes, pickedIndex, type FixPicks, type FixSource, type SuggestedFix } from '@/lib/purchase-suggested-fixes';
import { PurchaseSourceCrop } from './PurchaseSourceCrop';

const SOURCE_LABEL: Record<FixSource, string> = {
  bill: 'Bill', 'second read': 'Second read', learned: 'Learned', 'first read': 'First read', 'saved supplier': 'Saved supplier',
  'saved product': 'Saved product', calculated: 'Calculated', 'invoice date': 'Invoice date', today: 'Today', 'new supplier': 'New supplier',
  'check digit': 'Check digit', pack: 'Pack', scan: 'Scan', credit: 'Credit', cash: 'Cash', 'same state': 'Same state', 'other state': 'Other state',
};

const spansLines = (fix: SuggestedFix) => fix.choices.some(({ patch }) => patch?.target === 'lines' && Object.keys(patch.values).length > 1);
const evidenceTarget = (fix: SuggestedFix) => fix.id.endsWith(':product') && fix.choices.some(({ patch }) => patch?.target === 'product')
  ? `${fix.id.slice(0, -':product'.length)}-${LINE_SOURCE_IDS.productName}`
  : fix.target;

/**
 * @cc [owner:nareshshah139,label:product] purchase-fix-evidence-per-line
 * A fix MUST show where the scan read its value, or the no-reliable-location line, only when it changes at most one
 * line. A fix that changes several lines MUST list them as `Changes {lines}` and show no crop, because one crop
 * cannot stand for several rows.
 */
/**
 * @cc [owner:nareshshah139,label:product] purchase-bulk-match-shown-first
 * Applying several suggested fixes at once MUST show each bill value beside its suggested value and the known
 * differences before the single confirmation, and MUST apply only the rows left picked. A saved product that differs
 * in anything but the spelling of its name MUST start unpicked. It MUST NOT save, review or post the invoice or change stock.
 * A fix with no choice only advises: it shows its note and Edit, and when no shown fix offers a choice the panel MUST
 * show no apply control.
 */
export function PurchaseSuggestedFixes({ fixes, picks, disabled, onPick, onApply, onEdit }: {
  fixes: readonly SuggestedFix[];
  picks: FixPicks;
  disabled: boolean;
  onPick: (fix: SuggestedFix, index: number | null) => void;
  onApply: () => void;
  onEdit: (target: string) => void;
}) {
  if (!fixes.length) return null;
  const count = appliedFixes(fixes, picks).length;
  return <section data-purchase-local-controls aria-label="Suggested fixes" className="space-y-3 rounded-md border bg-background p-3">
    <h6 id="purchase-suggested-fixes-heading" className="font-semibold">Suggested fixes</h6>
    <ul className="space-y-3">
      {fixes.map(fix => {
        const picked = pickedIndex(fix, picks);
        const single = fix.choices.length === 1;
        return <li key={fix.id} className="space-y-2">
          <div className="flex items-start justify-between gap-2">
            <fieldset className="min-w-0 flex-1 space-y-1" disabled={disabled}>
              <legend className="break-words text-sm text-muted-foreground">{fix.where} · {fix.what}</legend>
              {fix.choices.map((choice, index) => <label key={choice.source} className="flex min-w-0 items-start gap-2">
                <input type={single ? 'checkbox' : 'radio'} name={fix.id} className="mt-1 shrink-0" checked={picked === index}
                  onChange={() => undefined} onClick={() => onPick(fix, picked === index ? null : index)} />
                <span className="min-w-0 break-words font-medium">{single ? choice.text : `${SOURCE_LABEL[choice.source]}: ${choice.text}`}</span>
              </label>)}
              {fix.notes.length > 0 && <span className="block text-warning-text">{fix.notes.join(' · ')}</span>}
            </fieldset>
            {fix.target && <Button type="button" size="sm" variant="ghost" disabled={disabled} onClick={() => onEdit(fix.target!)}
              aria-label={`Edit ${fix.where} ${fix.what}`}>Edit</Button>}
          </div>
          {spansLines(fix)
            ? <p className="text-xs text-muted-foreground">Changes {fix.where}</p>
            : <PurchaseSourceCrop targetId={evidenceTarget(fix)} label={`${fix.where} ${fix.what}`} />}
        </li>;
      })}
    </ul>
    {fixes.some(fix => fix.choices.length > 0) && <Button type="button" disabled={disabled || !count} onClick={onApply}>
      {count ? `Apply ${count} ${count === 1 ? 'fix' : 'fixes'}` : 'Pick the fixes to apply'}
    </Button>}
  </section>;
}
