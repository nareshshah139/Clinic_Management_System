'use client';

import { useContext, useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { AlertTriangle, Check, Loader2, ScanLine } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { rowControl } from '@/lib/purchase-invoice-review';
import { LINE_SOURCE_IDS } from '@/lib/purchase-invoice-source';
import { ROW_COPY, isAcceptable, reviewInputError, type ReviewRow } from '@/lib/purchase-review-rows';
import { PurchaseSourceCrop } from './PurchaseSourceCrop';
import { PurchaseSourceContext } from './PurchaseSourcePreview';

export const ACCEPT_SUGGESTED_ID = 'purchase-accept-suggested';

const WIDE = '(min-width: 1280px)';
const wideQuery = () => (typeof window === 'undefined' || typeof window.matchMedia !== 'function' ? undefined : window.matchMedia(WIDE) ?? undefined);
const subscribeWide = (notify: () => void) => {
  const query = wideQuery();
  query?.addEventListener?.('change', notify);
  return () => query?.removeEventListener?.('change', notify);
};
const wideNow = () => wideQuery()?.matches ?? true;
const useWideScreen = () => useSyncExternalStore(subscribeWide, wideNow, () => true);

const CELL_LABEL = 'w-16 shrink-0 text-xs text-muted-foreground @md:block @md:w-auto @xl:hidden';
const ACTION = 'min-h-11 @md:min-h-8';
const SKIPPED_FROM_DONE = new Set<ReviewRow['kind']>(['catalogue', 'compare', 'new-products']);

type Pending = { keys: string[]; order: string[]; index: number; rows: readonly ReviewRow[]; at: number; sawBusy: boolean };
type DoneEntry = { key: string; text: string };

const keepGstinsWhole = (text: string): ReactNode[] => text.split(/(\b\d{2}[A-Z]{5}\d{4}[A-Z][0-9A-Z]Z[0-9A-Z]\b)/).map((part, index) =>
  index % 2 ? <span key={index} className="whitespace-nowrap">{part}</span> : part);

const rowTitle = (row: ReviewRow) => [row.where, row.what].filter(Boolean).join(' · ');
const rowLabel = (row: ReviewRow) => [row.where, row.what].filter(Boolean).join(' ');
const acceptLabel = (row: ReviewRow) => row.kind === 'saved-product' ? 'Use saved product'
  : row.fix?.choices[0]?.source === 'zero gst' ? 'Confirm 0% GST'
    : row.fix?.id === 'header:new-supplier' ? 'Save supplier'
    : row.kind === 'supplier' ? 'Use saved supplier' : 'Accept';
const goLabel = (row: ReviewRow) => row.kind === 'upload' ? 'Upload pages' : row.kind === 'line-fields' ? `Go to line ${row.lines![0] + 1}`
  : row.kind === 'bill-total' ? 'Edit amounts' : row.kind === 'saved-product' ? 'Search saved products' : 'Edit';
const chipText = (row: ReviewRow, index: number) => {
  const choice = row.choices[index];
  return choice.source === 'bill' && !choice.patch ? `Keep ${choice.label}` : choice.label;
};
const evidenceTarget = (row: ReviewRow) => {
  if (row.kind === 'saved-product' && row.fix?.choices.some(({ patch }) => patch?.target === 'product')) {
    return `${row.key.slice(0, -':product'.length)}-${LINE_SOURCE_IDS.productName}`;
  }
  return row.cropField;
};
const appliedChoices = (row: ReviewRow) => row.choices.map((choice, index) => ({ choice, index })).filter(({ choice }) => choice.patch || row.fix?.check);

/**
 * @cc [owner:nareshshah139,label:product] purchase-fix-evidence-per-line
 * A row MUST show where the scan read its value, or the no-reliable-location line, only when it changes at most one
 * line. A row that changes several lines MUST list them as `Changes {lines}` and show no crop, because one crop
 * cannot stand for several rows. Under 1280 px the crop opens from See on the bill, inside its row.
 */
/**
 * @cc [owner:nareshshah139,label:product] purchase-bulk-match-shown-first
 * Accept suggested MUST apply only the rows that carry a preselected choice, and every such row MUST show its bill
 * value beside its suggested value and its known differences in the table before anything is applied. A saved product
 * that differs in anything but the spelling of its name MUST start unpicked. Applying rows MUST NOT save, review or
 * post the invoice or change stock. A row with no choice only advises: it shows its note and Edit, and no apply control.
 * A row that groups several lines' printed amounts offers one jump per line in place of Edit, and each jump MUST only
 * move to that line's reported amount.
 */
/**
 * @cc [owner:nareshshah139,label:product] ocr-check-color-evidence
 * Invalid or upload-only values MUST retain their correction route in their row. Valid uncertainty is confirmed
 * by the final whole-invoice action; a value checked with matching dependencies leaves the table.
 */
/**
 * @cc [owner:nareshshah139,label:accessibility] purchase-review-table-keyboard
 * Every control in the review table MUST be a native button or input reachable by Tab, with Enter on an inline
 * input saving it, Escape restoring it and blur never saving it. A chip MUST apply on click and nothing in the table
 * may need a letter shortcut. Resolving a row MUST move focus to the next open row, or to the final action when none is
 * left, and MUST announce how many remain without scrolling.
 */
export function PurchaseReviewTable({
  rows, lineIds, settled, busy, viewOnly, working, readOnly, totalLine, confirmId, newProducts,
  onChoose, onAccept, onSaveInput, onGo, onRetryCatalogue, onAddDetails, onFixThese,
}: {
  rows: readonly ReviewRow[];
  lineIds: readonly string[];
  settled: boolean;
  busy: boolean;
  viewOnly?: boolean;
  working?: string;
  readOnly?: boolean;
  totalLine?: string | null;
  confirmId: string;
  newProducts?: ReactNode;
  onChoose: (row: ReviewRow, choiceIndex: number) => void | Promise<unknown>;
  onAccept: (rows: readonly ReviewRow[]) => void | Promise<unknown>;
  onSaveInput: (row: ReviewRow, value: string) => string | null | void | Promise<string | null | void>;
  onGo: (row: ReviewRow, target?: string) => void;
  onRetryCatalogue: () => void;
  onAddDetails: (row: ReviewRow) => void;
  onFixThese?: () => void;
}) {
  const base = useId().replace(/[^\w-]/g, '');
  const wide = useWideScreen();
  const source = useContext(PurchaseSourceContext);
  const [done, setDone] = useState<DoneEntry[]>([]);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [enlarged, setEnlarged] = useState<Record<string, boolean>>({});
  const [announcement, setAnnouncement] = useState({ text: '', count: 0 });
  const seen = useRef(new Map<string, ReviewRow>());
  const applied = useRef(new Map<string, string>());
  const pending = useRef<Pending | null>(null);
  const awaiting = useRef<{ at: number; order: string[] } | null>(null);
  const openCount = useRef(0);
  const identity = lineIds.join('|');
  const identityRef = useRef(lineIds);
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const section = useRef<HTMLElement>(null);

  const blocking = rows.filter(row => row.blocking);
  const acceptable = rows.filter(isAcceptable);
  const frozen = busy || !!viewOnly;
  const disabled = frozen || readOnly;

  useEffect(() => {
    const previous = identityRef.current;
    identityRef.current = lineIds;
    if (!previous.length || !lineIds.length || lineIds.some(id => previous.includes(id))) return;
    seen.current.clear();
    applied.current.clear();
    pending.current = null;
    setDone([]);
    setDrafts({});
    setProblems({});
    setEnlarged({});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [identity]);

  useEffect(() => {
    if (!settled) return;
    const keys = new Set(rows.map(row => row.key));
    const finished = [...seen.current].filter(([key, row]) => !keys.has(key) && !SKIPPED_FROM_DONE.has(row.kind));
    for (const [key] of [...seen.current]) if (!keys.has(key)) seen.current.delete(key);
    for (const row of rows) seen.current.set(row.key, row);
    setDone(current => {
      const kept = current.filter(entry => !keys.has(entry.key));
      const added = finished.filter(([key]) => !kept.some(entry => entry.key === key)).map(([key, row]) => ({
        key, text: [rowTitle(row), applied.current.get(key) ?? 'Fixed'].join(' · '),
      }));
      return kept.length === current.length && !added.length ? current : [...kept, ...added];
    });
  }, [rows, settled]);

  useEffect(() => {
    const keys = new Set(rows.map(row => row.key));
    setDrafts(current => Object.keys(current).some(key => !keys.has(key)) ? Object.fromEntries(Object.entries(current).filter(([key]) => keys.has(key))) : current);
    setProblems(current => Object.keys(current).some(key => !keys.has(key)) ? Object.fromEntries(Object.entries(current).filter(([key]) => keys.has(key))) : current);
  }, [rows]);

  useEffect(() => {
    const place = (order: string[]) => {
      const open = rows.filter(row => row.blocking);
      const items = Array.from(section.current?.querySelectorAll('[data-row-key]') ?? []);
      const target = order
        .map(key => open.some(row => row.key === key) ? rowControl(items.find(element => element.getAttribute('data-row-key') === key)) : null)
        .find(Boolean);
      const confirm = document.getElementById(confirmId) as HTMLButtonElement | null;
      const next = target || (!open.length && confirm && !confirm.disabled ? confirm : null);
      next?.focus({ preventScroll: true });
      return !!next;
    };
    const stranded = () => {
      const active = document.activeElement as HTMLElement | null;
      return !active || active === document.body || !active.isConnected || (active as HTMLButtonElement).disabled === true;
    };
    const left = rows.filter(row => row.blocking).length;
    if (openCount.current > 0 && left === 0 && !awaiting.current && !pending.current) awaiting.current = { at: Date.now(), order: [] };
    openCount.current = left;
    const waiting = awaiting.current;
    if (waiting) {
      const lost = stranded();
      if (Date.now() - waiting.at > 8000 || !lost) awaiting.current = null;
      else if (!busy && place(waiting.order)) awaiting.current = null;
    }
    const current = pending.current;
    if (!current) return;
    if (Date.now() - current.at > 8000) { pending.current = null; return; }
    if (busy) { current.sawBusy = true; return; }
    if (rows === current.rows) {
      if (current.sawBusy) pending.current = null;
      return;
    }
    pending.current = null;
    const present = new Set(rows.map(row => row.key));
    const gone = current.keys.filter(key => !present.has(key));
    const stuck = current.keys.filter(key => present.has(key));
    if (stuck.length) {
      setProblems(entries => ({ ...entries, ...Object.fromEntries(stuck.map(key => [key, 'That did not clear this check. Check the value against the bill.'])) }));
    }
    if (!gone.length) return;
    const order = [...current.order.slice(current.index + 1), ...current.order.slice(0, current.index + 1)];
    if (!place(order)) awaiting.current = { at: Date.now(), order };
    setAnnouncement(entry => ({ text: `Done. ${rows.filter(row => row.blocking).length} left to fix.`, count: entry.count + 1 }));
  }, [rows, busy, confirmId]);

  const begin = (keys: string[], index: number) => {
    pending.current = { keys, order: rowsRef.current.map(row => row.key), index, rows: rowsRef.current, at: Date.now(), sawBusy: false };
  };
  const choose = (row: ReviewRow, choiceIndex: number) => {
    if (disabled) return;
    applied.current.set(row.key, row.choices[choiceIndex].label);
    begin([row.key], rows.indexOf(row));
    void onChoose(row, choiceIndex);
  };
  const accept = () => {
    if (disabled || !acceptable.length) return;
    acceptable.forEach(row => applied.current.set(row.key, row.choices[row.preselect!].label));
    begin(acceptable.map(row => row.key), -1);
    void onAccept(acceptable);
  };
  const save = async (row: ReviewRow) => {
    if (disabled || !row.input) return;
    const text = drafts[row.key] ?? row.input.value;
    const message = reviewInputError(row.input, text);
    if (message) {
      setProblems(entries => ({ ...entries, [row.key]: message }));
      return;
    }
    setProblems(entries => Object.fromEntries(Object.entries(entries).filter(([key]) => key !== row.key)));
    setDrafts(entries => Object.fromEntries(Object.entries(entries).filter(([key]) => key !== row.key)));
    applied.current.set(row.key, text.trim());
    begin([row.key], rows.indexOf(row));
    const refused = await onSaveInput(row, text.trim());
    if (typeof refused === 'string') {
      pending.current = null;
      setDrafts(entries => ({ ...entries, [row.key]: text }));
      setProblems(entries => ({ ...entries, [row.key]: refused }));
    }
  };
  const revert = (row: ReviewRow) => {
    setDrafts(entries => Object.fromEntries(Object.entries(entries).filter(([key]) => key !== row.key)));
    setProblems(entries => Object.fromEntries(Object.entries(entries).filter(([key]) => key !== row.key)));
  };

  const hostAt = (() => {
    const found = rows.findIndex(row => row.kind === 'new-products' || row.kind === 'compare' || (row.kind === 'catalogue' && !row.lines));
    return found < 0 ? rows.length : found;
  })();
  const listed = rows.filter(row => row.kind !== 'new-products');
  const newProductsOpen = rows.some(row => row.kind === 'new-products' && row.blocking);

  const evidence = (row: ReviewRow) => {
    const target = evidenceTarget(row);
    if (!target || (row.lines?.length ?? 0) > 1) return { toggle: null, panel: null };
    const label = rowLabel(row);
    if (wide) return { toggle: null, panel: <PurchaseSourceCrop compact targetId={target} label={label} /> };
    if (!source.enabled || !source.documentId || !source.targets?.some(item => item.id === target)) return { toggle: null, panel: null };
    return {
      toggle: <Button type="button" size="icon" variant="outline" aria-label="See on the bill" aria-expanded={!!enlarged[row.key]} disabled={frozen}
        className="-my-2.5 min-h-11 min-w-11 shrink-0 @md:-my-1.5 @md:min-h-8 @md:min-w-8"
        onClick={() => setEnlarged(entries => ({ ...entries, [row.key]: !entries[row.key] }))}><ScanLine aria-hidden="true" /></Button>,
      panel: enlarged[row.key] ? <PurchaseSourceCrop targetId={target} label={label} /> : null,
    };
  };

  const cells = (row: ReviewRow, id: string) => {
    const chips = appliedChoices(row);
    const single = chips.length === 1;
    const describedBy = `${id}-what`;
    const inputId = `${id}-input`;
    const problemId = `${id}-problem`;
    const problem = problems[row.key];
    let change: ReactNode = null;
    let action: ReactNode = null;
    if (readOnly) {
      change = null;
    } else if (row.input) {
      change = <>
        <label htmlFor={inputId} className="sr-only">{row.input.label}</label>
        <input
          id={inputId} type={row.input.type} value={drafts[row.key] ?? row.input.value} disabled={frozen}
          aria-invalid={problem ? true : undefined} aria-describedby={problem ? problemId : undefined}
          className="block min-h-11 w-full min-w-0 rounded-md border bg-background px-2 text-sm @md:min-h-8"
          onChange={event => setDrafts(entries => ({ ...entries, [row.key]: event.target.value }))}
          onKeyDown={event => {
            if (event.key === 'Enter') { event.preventDefault(); void save(row); }
            else if (event.key === 'Escape') { event.preventDefault(); revert(row); }
          }}
        />
        {problem && <p id={problemId} className="mt-1 text-xs text-destructive-text">{problem}</p>}
      </>;
      action = <Button type="button" variant="outline" size="sm" className={ACTION} disabled={frozen} aria-label={`Save ${row.input.label}`} onClick={() => void save(row)}>Save</Button>;
    } else if (row.jumps) {
      change = <span className="flex flex-wrap gap-2">
        {row.jumps.map(jump => <Button key={jump.lineIndex} type="button" variant="outline" size="sm" disabled={frozen} aria-describedby={describedBy}
          className={`${ACTION} @md:w-auto`} onClick={() => onGo(row, jump.target)}>{jump.label}</Button>)}
      </span>;
    } else if (single) {
      change = <span className="break-words font-medium">{chipText(row, chips[0].index)}</span>;
      const accept = <Button type="button" variant="outline" size="sm" className={ACTION} disabled={frozen} aria-describedby={describedBy}
        aria-label={`${acceptLabel(row)} ${rowLabel(row)}`} onClick={() => choose(row, chips[0].index)}>{acceptLabel(row)}</Button>;
      action = (row.kind === 'check' || row.kind === 'saved-product') && row.target && row.blocking
        ? <span className="flex flex-wrap gap-2 @md:justify-end">{accept}
          <Button type="button" variant="outline" size="sm" className={ACTION} disabled={frozen} aria-label={`${goLabel(row)} ${rowLabel(row)}`} onClick={() => onGo(row)}>{goLabel(row)}</Button>
        </span>
        : accept;
    } else if (chips.length > 1) {
      change = <span className="flex flex-wrap gap-2">
        {chips.map(({ index }) => <Button key={index} type="button" variant="outline" size="sm" disabled={frozen} aria-describedby={describedBy}
          data-suggested={row.preselect === index ? 'true' : undefined} className={`${ACTION} @md:w-auto`} onClick={() => choose(row, index)}>
          {row.preselect === index && <Check aria-hidden="true" />}{chipText(row, index)}
        </Button>)}
      </span>;
    } else if (row.kind === 'catalogue' && (row.reason === 'failed' || row.reason === 'unchecked')) {
      action = <Button type="button" variant="outline" size="sm" className={ACTION} disabled={busy} onClick={onRetryCatalogue}>Retry product check</Button>;
    } else if (row.kind === 'catalogue' && row.reason === 'incomplete') {
      action = row.canAct ? <Button type="button" variant="outline" size="sm" className={ACTION} disabled={frozen} aria-label={`Add details for ${row.where}`} onClick={() => onAddDetails(row)}>Add details</Button> : null;
    } else if (row.kind === 'catalogue') {
      action = null;
    } else if (row.target && row.blocking) {
      action = <Button type="button" variant="outline" size="sm" className={ACTION} disabled={frozen} aria-label={`${goLabel(row)} ${rowLabel(row)}`} onClick={() => onGo(row)}>{goLabel(row)}</Button>;
    }
    return { change, action };
  };

  const empty = !readOnly && blocking.length === 0;

  return <section
    ref={section} id="purchase-review-checklist" tabIndex={-1} data-purchase-local-controls aria-labelledby="purchase-review-checklist-title"
    aria-busy={busy || undefined} className="@container space-y-2 rounded-md border bg-background p-3"
  >
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-0.5">
        <h5 id="purchase-review-checklist-title" className="font-semibold">Check before adding stock</h5>
        {!readOnly && <p className="text-sm text-muted-foreground">{blocking.length} left to fix</p>}
        {totalLine && <p className="text-sm text-muted-foreground">{totalLine}</p>}
      </div>
      {busy && <span className="inline-flex items-center gap-2 text-sm text-muted-foreground"><Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />{working || 'Working…'}</span>}
      {!readOnly && acceptable.length > 0 && <Button id={ACCEPT_SUGGESTED_ID} type="button" variant="outline" size="sm" className="min-h-11 @md:min-h-8" disabled={frozen} onClick={accept}>Accept {acceptable.length} suggested</Button>}
    </div>
    {empty && <p className="text-sm">{ROW_COPY.nothingToFix}</p>}
    {readOnly && onFixThese && <p className="text-sm text-muted-foreground">These stay as they are until you choose Fix these.</p>}
    {(listed.length > 0 || newProducts !== undefined) && <>
      <div className="hidden grid-cols-[minmax(0,0.85fr)_minmax(0,1.2fr)_minmax(0,1.55fr)_8.5rem] gap-x-3 px-[13px] text-xs font-medium text-muted-foreground @xl:grid">
        <span>What</span><span>On the bill</span><span>Change to</span><span className="sr-only">Action</span>
      </div>
      <ol aria-label="Things to check" className="space-y-1.5">
        {[...listed.slice(0, hostAt).map(row => ({ row })), { host: true as const }, ...listed.slice(hostAt).map(row => ({ row }))].map(entry => {
          if ('host' in entry) return <li key="new-products-host" data-row-key="new-products" data-review-state={newProductsOpen ? 'warning' : undefined} className="empty:hidden">{newProducts}</li>;
          const { row } = entry;
          const id = `${base}-${row.key.replace(/[^\w-]/g, '_')}`;
          const { change, action } = cells(row, id);
          const crop = readOnly ? { toggle: null, panel: null } : evidence(row);
          const hasNotes = row.kind === 'compare' || row.notes.length > 0 || ((row.lines?.length ?? 0) > 1 && !!row.fix) || !!crop.panel;
          return <li
            key={row.key} data-row-key={row.key} data-row-kind={row.kind} data-review-state={row.blocking ? 'warning' : 'neutral'}
            className={`grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1.5 rounded-md border p-3 text-sm @xl:py-2 @md:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)_auto] @xl:grid-cols-[minmax(0,0.85fr)_minmax(0,1.2fr)_minmax(0,1.55fr)_8.5rem] @xl:items-start`}
          >
            <div className={`col-span-2 col-start-1 row-start-1 flex min-w-0 items-start justify-between gap-2 @md:col-span-2 @xl:col-span-1 @xl:col-start-1 @xl:row-start-1`}>
              <div id={`${id}-what`} className="min-w-0 break-words font-medium">
                {row.blocking && <AlertTriangle aria-hidden="true" className="mr-1.5 inline h-4 w-4 align-text-bottom text-warning-text" />}
                {rowTitle(row)}
              </div>
              {crop.toggle}
            </div>
            <div className="contents">
              <div className={`col-span-2 col-start-1 row-start-2 min-w-0 space-y-1 @md:col-start-1 ${change === null ? '@md:col-span-3' : '@md:col-span-1'} @md:row-start-2 ${change === null ? '@xl:col-span-2' : '@xl:col-span-1'} @xl:col-start-2 @xl:row-start-1`}>
                <div className="flex items-baseline gap-2 @md:block">
                  <span className={CELL_LABEL}>On the bill</span>
                  {row.billValue && <p className="min-w-0 break-words">{row.reason === 'pending' && <Loader2 aria-hidden="true" className="mr-1 inline h-4 w-4 animate-spin" />}{keepGstinsWhole(row.billValue)}</p>}
                </div>
              </div>
              {hasNotes && <div className={`col-span-2 col-start-1 row-start-4 min-w-0 space-y-1 @md:col-span-3 @md:row-start-3 @xl:col-span-4 @xl:col-start-1 @xl:row-start-2 ${row.kind === 'compare' ? '' : '@xl:flex @xl:flex-wrap @xl:items-center @xl:gap-x-4 @xl:gap-y-1 @xl:space-y-0'}`}>
                {row.kind !== 'compare' && row.notes.map(note => <p key={note} className="break-words text-xs text-muted-foreground">{note}</p>)}
                {row.kind === 'compare' && <>
                  {row.notes.map(note => <p key={note} className="break-words text-muted-foreground">{note}</p>)}
                  <details className="text-sm">
                    <summary className="cursor-pointer py-1">Show the {row.items?.length ?? 0} {row.items?.length === 1 ? 'value' : 'values'}</summary>
                    <ul className="space-y-1">
                      {row.items?.map(item => <li key={`${item.where}-${item.what}`} className="break-words">
                        {item.where} · {item.what}{item.billValue ? `: ${item.billValue}` : ''}{item.note ? `. ${item.note}` : ''}
                      </li>)}
                    </ul>
                  </details>
                </>}
                {(row.lines?.length ?? 0) > 1 && row.fix && <p className="text-xs text-muted-foreground">Changes {row.where}</p>}
                {crop.panel}
              </div>}
            </div>
            {change !== null
              ? <div className={`col-start-1 row-start-3 min-w-0 ${action ? '' : 'col-span-2'} @md:col-start-2 @md:row-start-2 ${action ? '@md:col-span-1' : '@md:col-span-2'} @xl:col-span-1 @xl:col-start-3 @xl:row-start-1`}>
                <div className="flex items-center gap-2 @md:block @md:space-y-1">
                  <span className={CELL_LABEL}>{row.jumps ? 'Go to' : 'Change to'}</span>
                  <div className="min-w-0 flex-1 @md:flex-none">{change}</div>
                </div>
              </div>
              : null}
            {!readOnly && <div className={`min-w-0 ${change === null ? 'col-span-2 col-start-1 row-start-3 justify-self-start' : 'col-start-2 row-start-3 justify-self-end self-center'} @md:col-span-1 @md:col-start-3 ${change === null ? '@md:row-start-1' : '@md:row-start-2'} @md:justify-self-end @xl:col-span-1 @xl:col-start-4 @xl:row-start-1 @xl:self-start`}>{action}</div>}
          </li>;
        })}
      </ol>
    </>}
    {done.length > 0 && <details className="text-sm">
      <summary className="cursor-pointer py-1 font-medium">Done ({done.length})</summary>
      <ul className="space-y-1 pt-1">
        {done.map(entry => <li key={entry.key} className="break-words text-muted-foreground">{entry.text}</li>)}
      </ul>
    </details>}
    {readOnly && onFixThese && <Button type="button" variant="outline" className="min-h-11 @md:min-h-9" onClick={onFixThese}>Fix these</Button>}
    <p role="status" aria-live="polite" className="sr-only">{announcement.text}{announcement.count % 2 ? '\u00a0' : ''}</p>
  </section>;
}
