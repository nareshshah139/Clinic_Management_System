'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronUp } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { NativeSelect } from '@/components/ui/native-select';
import {
  bulkProductPlan,
  describeBulkResult,
  runBulkCreate,
  type BulkLine,
  type BulkMatch,
  type BulkResult,
  type BulkRunContext,
  type BulkStatuses,
  type ProductKind,
} from '@/lib/purchase-bulk-products';
import type { CatalogueRow } from '@/lib/purchase-invoice-catalogue';
import { PurchaseManualMatchSearch, type PurchaseSearchProduct } from './PurchaseManualMatchSearch';
import { PurchaseProductDetails, type PurchaseProductCatalog } from './PurchaseProductDetails';

const KINDS: ReadonlyArray<{ kind: ProductKind; label: string }> = [
  { kind: 'COSMETIC', label: 'Cosmetic / skin care' },
  { kind: 'CONSUMABLE', label: 'Other consumable' },
  { kind: 'MEDICINE', label: 'Medicine' },
];

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
const joined = (numbers: readonly number[]) => numbers.length < 2 ? `${numbers[0]}` : `${numbers.slice(0, -1).join(', ')} and ${numbers[numbers.length - 1]}`;

export function PurchaseNewProductsRow({ lines, catalogueRows, masterMatches, masterStatuses, access, disabled, beginRun, onCreateOne, onMatchSaved }: {
  lines: readonly BulkLine[];
  catalogueRows: readonly CatalogueRow[];
  masterMatches: readonly BulkMatch[];
  masterStatuses: BulkStatuses;
  access: { create: boolean; catalogDetails: boolean };
  disabled: boolean;
  beginRun: () => BulkRunContext;
  onCreateOne: (lineIndex: number, catalog: PurchaseProductCatalog) => Promise<string | null | undefined>;
  onMatchSaved: (lineIndex: number, product: PurchaseSearchProduct) => void;
}) {
  const [kind, setKind] = useState<ProductKind | ''>('');
  const [overrides, setOverrides] = useState<Record<string, ProductKind>>({});
  const [showLines, setShowLines] = useState(false);
  const [searching, setSearching] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ current: number; total: number } | null>(null);
  const [result, setResult] = useState<BulkResult | null>(null);
  const locked = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const plan = useMemo(() => bulkProductPlan(lines, catalogueRows, masterMatches, masterStatuses), [lines, catalogueRows, masterMatches, masterStatuses]);
  const kindOf = (leader: number): ProductKind | '' => overrides[lines[leader]?.localId] || kind;
  const groups = plan.groups;
  const forms = [
    ...groups.filter(group => !group.drugId && kindOf(group.lineIndexes[0]) === 'MEDICINE').map(group => ({ ...group, lineIndex: group.lineIndexes[0] })),
    ...plan.excluded.filter(item => item.reason === 'medicine').map(item => ({ lineIndex: item.lineIndex, lineIndexes: [item.lineIndex], name: lines[item.lineIndex].productName.trim(), pack: '' })),
  ];
  const creatable = groups.filter(group => group.drugId || kindOf(group.lineIndexes[0]) !== 'MEDICINE');
  const newGroups = groups.filter(group => !group.drugId);
  const linkLines = groups.filter(group => group.drugId).reduce((total, group) => total + group.lineIndexes.length, 0);
  const countLines = (list: typeof groups) => list.reduce((total, group) => total + group.lineIndexes.length, 0);
  const lineCount = countLines(groups);
  const toCreate = creatable.filter(group => !group.drugId).length;
  const needsKind = toCreate > 0;
  const canCreate = access.create && access.catalogDetails;
  const running = progress !== null;
  const stillFailed = (result?.failed ?? []).filter(item => !masterStatuses[item.lineIndex]);
  const notice = result && describeBulkResult(result);

  if (!groups.length && !forms.length && !result) return null;

  const create = async () => {
    if ((needsKind && !kind) || locked.current || disabled || !canCreate) return;
    locked.current = true;
    setResult(null);
    const context = beginRun();
    const leaderOverrides = Object.fromEntries(groups.flatMap(group => {
      const chosen = overrides[lines[group.lineIndexes[0]]?.localId];
      return chosen ? [[group.lineIndexes[0], chosen] as const] : [];
    }));
    let outcome: BulkResult | null = null;
    try {
      outcome = await runBulkCreate(plan, kind, context.api, context.isCurrent, {
        overrides: leaderOverrides,
        onProgress: current => { if (mounted.current) setProgress(current); },
      });
    } finally {
      try { if (outcome) await context.finish?.(outcome); }
      finally {
        locked.current = false;
        if (mounted.current) { setProgress(null); if (outcome && !outcome.stopped) setResult(outcome); }
      }
    }
  };

  const chooseKind = (next: ProductKind) => { setResult(null); setKind(current => current === next ? '' : next); };
  const repeats = newGroups.filter(group => group.lineIndexes.length > 1);
  const products = newGroups.length;

  return <section data-purchase-local-controls aria-labelledby="purchase-new-products-title" className="space-y-2 rounded-md border bg-background p-3 text-sm">
    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
    <h6 id="purchase-new-products-title" className="font-semibold">New products</h6>
    {!!groups.length && <>
      {products > 0 && <p>{plural(products, 'product', 'products')} on {plural(countLines(newGroups), 'line', 'lines')} {products === 1 ? 'is' : 'are'} not in your inventory.</p>}
      {repeats.map(group => <p key={group.lineIndexes[0]} className="text-muted-foreground">Lines {joined(group.lineIndexes.map(index => index + 1))} are the same product.</p>)}
    </>}
    </div>
    {(!!groups.length || !!forms.length) && !canCreate && <p>A colleague with product permission must add these products.</p>}
    {!!groups.length && canCreate && <>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <div role="group" aria-labelledby="purchase-new-products-kind" className="flex flex-wrap items-center gap-2">
        <span id="purchase-new-products-kind" className="text-muted-foreground">They are:</span>
        {KINDS.map(option => <Button key={option.kind} type="button" size="sm" variant="outline" aria-pressed={kind === option.kind}
          className={kind === option.kind ? 'border-foreground bg-accent font-semibold' : undefined}
          disabled={disabled || running} onClick={() => chooseKind(option.kind)}>{kind === option.kind && <Check aria-hidden="true" />}{option.label}</Button>)}
      </div>
      {!!creatable.length && <Button type="button" variant="outline" disabled={(needsKind && !kind) || disabled || running} aria-busy={running} onClick={create}>
        {running ? `Creating ${progress.current} of ${progress.total}…` : toCreate > 0 ? `Create ${plural(toCreate, 'product', 'products')}` : `Link ${plural(linkLines, 'line', 'lines')}`}
      </Button>}
      <Button type="button" variant="ghost" size="sm" aria-expanded={showLines} aria-controls="purchase-new-products-lines" onClick={() => setShowLines(open => !open)}>
        {showLines ? <ChevronUp aria-hidden="true" /> : <ChevronDown aria-hidden="true" />}
        {showLines ? 'Hide the lines' : lineCount === 1 ? 'Show the line' : `Show the ${lineCount} lines`}
      </Button>
      </div>
      {showLines && <ul id="purchase-new-products-lines" className="space-y-2">
        {groups.flatMap(group => group.lineIndexes.map((lineIndex, position) => ({ group, lineIndex, first: position === 0 }))).sort((a, b) => a.lineIndex - b.lineIndex).map(({ group, lineIndex, first }) => {
          const line = lines[lineIndex];
          const open = searching === line.localId;
          return <li key={line.localId} className="space-y-2 rounded-md border p-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="min-w-0 break-words">{first ? `Line ${lineIndex + 1} · ${[group.name, group.pack].filter(Boolean).join(' · ')}` : `Line ${lineIndex + 1} · same product as line ${group.lineIndexes[0] + 1}`}</span>
              <span className="flex flex-wrap items-center gap-2">
                {first && !group.drugId && <>
                  <label htmlFor={`purchase-new-kind-${line.localId}`} className="sr-only">Kind for line {lineIndex + 1}</label>
                  <NativeSelect id={`purchase-new-kind-${line.localId}`} value={overrides[line.localId] || ''} disabled={disabled || running}
                    onChange={event => { setResult(null); setOverrides(current => ({ ...current, [line.localId]: event.target.value as ProductKind })); }}>
                    <option value="">Same as above</option>
                    {KINDS.map(option => <option key={option.kind} value={option.kind}>{option.label}</option>)}
                  </NativeSelect>
                </>}
                <Button type="button" size="sm" variant="ghost" disabled={disabled || running} aria-expanded={open}
                  aria-label={`Search saved products for line ${lineIndex + 1}`} onClick={() => setSearching(open ? null : line.localId)}>Search saved products</Button>
              </span>
            </div>
            {open && <PurchaseManualMatchSearch lineNumber={lineIndex + 1} disabled={disabled || running} onSelect={product => onMatchSaved(lineIndex, product)} />}
          </li>;
        })}
      </ul>}
    </>}
    {canCreate && !!forms.length && <>
      <p>Medicines need composition, form, strength and prescription status. Add them one at a time.</p>
      {forms.map((form, position) => {
        const line = lines[form.lineIndex];
        const numbers = form.lineIndexes.map(index => index + 1);
        return <details key={line.localId} open={position === 0} className="rounded-md border p-2">
          <summary className="cursor-pointer font-medium">{numbers.length > 1 ? `Lines ${joined(numbers)}` : `Line ${numbers[0]}`} · {[form.name, form.pack].filter(Boolean).join(' · ')}</summary>
          <div role="group" aria-label={`New product details for line ${form.lineIndex + 1}`}>
            <PurchaseProductDetails id={`purchase-new-${line.localId}`} invoiceKind="MEDICINE" createLabel="Create product" disabled={disabled || running} saveDisabled={disabled || running}
              onSave={catalog => onCreateOne(form.lineIndex, catalog)} />
          </div>
        </details>;
      })}
    </>}
    {notice && <p role="status">{notice}</p>}
    {!!stillFailed.length && <div role="alert" className="space-y-1 text-destructive">
      {stillFailed.map(item => <p key={item.lineIndex}>Line {item.lineIndex + 1}: {item.message}{item.mismatches?.length ? ` ${item.mismatches.join('; ')}.` : ''}</p>)}
    </div>}
  </section>;
}
