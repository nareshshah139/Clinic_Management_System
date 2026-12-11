import { getErrorMessage } from '@/lib/utils';
import type { CatalogueProduct, CatalogueRow } from './purchase-invoice-catalogue';
import type { LineForm, MasterCandidate } from './purchase-invoice-types';

export type ProductKind = NonNullable<CatalogueProduct['productKind']>;
export type BulkKind = Exclude<ProductKind, 'MEDICINE'>;

export type BulkCatalog = {
  productKind: ProductKind;
  composition1: string;
  category: string;
  dosageForm: string;
  strength: string;
  requiresPrescription: boolean;
};

export type BulkLine = Pick<LineForm, 'localId' | 'productName' | 'manufacturer' | 'packSize' | 'packUnitType'> & { productKind?: ProductKind };
export type BulkMatch = { lineIndex: number; candidates: readonly Pick<MasterCandidate, 'drug'>[] };
export type BulkStatuses = Readonly<Record<number, { action?: string; drug: { id: string } }>>;

export type BulkGroup = {
  lineIndexes: number[];
  name: string;
  pack: string;
  drugId?: string;
};
export type BulkExclusionReason = 'unchecked' | 'saved-product' | 'incomplete-product' | 'ambiguous-product' | 'medicine';
export type BulkExclusion = { lineIndex: number; reason: BulkExclusionReason };
export type BulkPlan = { groups: BulkGroup[]; excluded: BulkExclusion[] };

const identity = (line: BulkLine) => [line.productName, line.packSize, line.packUnitType, line.manufacturer].map(part => (part || '').trim().toUpperCase()).join('\u0000');

export function bulkProductPlan(
  lines: readonly BulkLine[],
  catalogueRows: readonly CatalogueRow[],
  masterMatches: readonly BulkMatch[],
  masterStatuses: BulkStatuses,
): BulkPlan {
  const excluded: BulkExclusion[] = [];
  const groups = new Map<string, BulkGroup>();
  const linked = new Map<string, string>();
  lines.forEach((line, lineIndex) => {
    if (!line.productName.trim()) return;
    const key = identity(line);
    const status = masterStatuses[lineIndex];
    if (status) { if (!linked.has(key)) linked.set(key, status.drug.id); return; }
    const row = catalogueRows.find(candidate => candidate.lineIndex === lineIndex);
    const state = row && row.localId === line.localId ? row.resolution.state : 'unchecked';
    if (state === 'ready') return;
    const out = (reason: BulkExclusionReason) => { excluded.push({ lineIndex, reason }); };
    if (state === 'unchecked') return out('unchecked');
    if (state === 'incomplete') return out('incomplete-product');
    if (state === 'ambiguous') return out('ambiguous-product');
    if (masterMatches.some(match => match.lineIndex === lineIndex && match.candidates.length > 0)) return out('saved-product');
    if (line.productKind === 'MEDICINE') return out('medicine');
    const group = groups.get(key);
    if (group) group.lineIndexes.push(lineIndex);
    else groups.set(key, { lineIndexes: [lineIndex], name: line.productName.trim(), pack: [line.packSize, line.packUnitType].map(part => (part || '').trim()).filter(Boolean).join(' ') });
  });
  for (const [key, group] of groups) if (linked.has(key)) group.drugId = linked.get(key);
  return { groups: [...groups.values()], excluded };
}

const KIND_CATEGORY: Record<ProductKind, string> = { COSMETIC: 'Cosmetic', CONSUMABLE: 'Consumable', MEDICINE: '' };

export function bulkCatalog(kind: BulkKind): BulkCatalog {
  return { productKind: kind, category: KIND_CATEGORY[kind], composition1: '', dosageForm: '', strength: '', requiresPrescription: false };
}

export type BulkApi = {
  create(lineIndex: number, catalog: BulkCatalog): Promise<{ drugId: string }>;
  match(lineIndex: number, drugId: string): Promise<unknown>;
};
export type BulkFailure = { lineIndex: number; message: string; mismatches?: string[] };
export type BulkResult = {
  created: { lineIndex: number; drugId: string }[];
  linked: { lineIndex: number; drugId: string }[];
  failed: BulkFailure[];
  skipped: number[];
  stopped: boolean;
  total: number;
  ready: number;
};
export type BulkOptions = {
  overrides?: Readonly<Record<number, ProductKind>>;
  onProgress?: (progress: { current: number; total: number }) => void;
};
export type BulkRunContext = {
  api: BulkApi;
  isCurrent: () => boolean;
  finish?: (result: BulkResult) => void | Promise<void>;
};

const mismatchesOf = (error: unknown): string[] | undefined => {
  const body = (error as { status?: number; body?: { code?: string; mismatches?: unknown } } | null);
  if (body?.status !== 409 || body.body?.code !== 'PURCHASE_PRODUCT_MISMATCH' || !Array.isArray(body.body.mismatches)) return undefined;
  const reasons = body.body.mismatches.filter((reason): reason is string => typeof reason === 'string');
  return reasons.length ? reasons : undefined;
};
const failure = (lineIndex: number, error: unknown): BulkFailure => {
  const mismatches = mismatchesOf(error);
  return { lineIndex, message: getErrorMessage(error), ...(mismatches ? { mismatches } : {}) };
};

export async function runBulkCreate(plan: BulkPlan, kind: ProductKind | '', api: BulkApi, isCurrent: () => boolean, options: BulkOptions = {}): Promise<BulkResult> {
  const result: BulkResult = { created: [], linked: [], failed: [], skipped: [], stopped: false, total: 0, ready: 0 };
  const queue = plan.groups.filter(group => {
    const chosen = options.overrides?.[group.lineIndexes[0]] ?? kind;
    if (group.drugId || (chosen && chosen !== 'MEDICINE')) return true;
    result.skipped.push(...group.lineIndexes);
    return false;
  });
  result.skipped.sort((a, b) => a - b);
  result.total = queue.length;
  const proceed = () => { if (!isCurrent()) result.stopped = true; return !result.stopped; };

  for (const [position, group] of queue.entries()) {
    if (!proceed()) break;
    options.onProgress?.({ current: position + 1, total: queue.length });
    const [leader, ...repeats] = group.lineIndexes;
    let drugId = group.drugId;
    const toLink = group.drugId ? group.lineIndexes : repeats;
    if (!drugId) {
      const chosen = (options.overrides?.[leader] ?? kind) as BulkKind;
      try {
        drugId = (await api.create(leader, bulkCatalog(chosen))).drugId;
        result.created.push({ lineIndex: leader, drugId });
      } catch (error) {
        result.failed.push(failure(leader, error));
        for (const lineIndex of repeats) result.failed.push({ lineIndex, message: `Not linked, because line ${leader + 1} could not be created.` });
        continue;
      }
    }
    result.ready += 1;
    for (const lineIndex of toLink) {
      if (!proceed()) break;
      try {
        await api.match(lineIndex, drugId);
        result.linked.push({ lineIndex, drugId });
      } catch (error) {
        result.failed.push(failure(lineIndex, error));
      }
    }
    if (result.stopped) break;
  }
  return result;
}

export function describeBulkResult(result: BulkResult): string | null {
  if (result.stopped) return null;
  const { total, ready } = result;
  const products = `${total === 1 ? '1 product' : `${total} products`}`;
  const made = ready === total && !result.failed.length ? `${products} created.` : `${ready} of ${total} products created.`;
  const left = result.failed.length;
  return `${made}${left ? ` ${left} ${left === 1 ? 'needs' : 'need'} you below.` : ''} Stock has not changed.`;
}
