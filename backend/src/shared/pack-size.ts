type Measure = 'ml' | 'g' | 'mg' | 'mcg' | 'iu';

// A volume or weight word says how much one container holds. mg, mcg and IU state a strength instead.
const MEASURES: Record<string, [measure: Measure, times: number]> = {
  ml: ['ml', 1], l: ['ml', 1000], ltr: ['ml', 1000], litre: ['ml', 1000], litres: ['ml', 1000],
  g: ['g', 1], gm: ['g', 1], gms: ['g', 1], gram: ['g', 1], grams: ['g', 1], kg: ['g', 1000],
};
const MEASURE_WORDS = new Set(Object.keys(MEASURES));
const NUMBER = String.raw`(?:\d*\.)?\d+`;
const TIMES = String.raw`\s*[x×*]\s*`;
const MEASURE = `(?:${[...MEASURE_WORDS].join('|')})\\b`;

const UNITS_PER_STOCK_UNIT: Partial<Record<string, (packs: number, units: number) => number | undefined>> = {
  STRIPS: (packs, units) => (units === 1 && packs > 1 ? undefined : units),
  BOXES: (packs, units) => packs * units,
  PACKS: (packs, units) => packs * units,
};

const MULTIPLIER = /(\d+)\s*[x×*]\s*(\d+)((?:\s*[x×*]\s*\d+)*)\s*([a-z]+)?/i;

/**
 * @cc [owner:nareshshah139,label:product] pack-multiplier-contents
 * A pack written "AxB" is A inner packs of B units. A strip stock unit MUST count B units, and a box or pack
 * stock unit MUST count A times B. A multiplier that holds a measure (ml, gm), has three parts, or reads two
 * ways for the stock unit MUST give no count, so the line bills 1 and is flagged instead of billed at a wrong count.
 * A stock unit that is not a pack MUST NOT be read here, and a label without a multiplier MUST NOT be read here.
 */
export function readPackMultiplier(label: string, stockUnit: string): { unitsPerStockUnit: number | undefined } | undefined {
  const unitsFor = UNITS_PER_STOCK_UNIT[stockUnit];
  const match = unitsFor && MULTIPLIER.exec(label);
  if (!match) return undefined;
  const [, packs, units, moreParts, word] = match;
  if (moreParts || (word && MEASURE_WORDS.has(word.toLowerCase()))) return { unitsPerStockUnit: undefined };
  return { unitsPerStockUnit: unitsFor(Number(packs), Number(units)) || undefined };
}

// "1x60ml" is one 60 ml. A "1x" that follows another number is part of a longer multiplier and stays.
const ONE_MEASURED = new RegExp(String.raw`(?<![\d.]\s*(?:[x×*]\s*)?)\b1${TIMES}(?=${NUMBER}\s*${MEASURE}(?!${TIMES}\d))`, 'gi');
const MEASURED_EACH = new RegExp(String.raw`(\d+)${TIMES}(${NUMBER})\s*(${MEASURE})`, 'i');
const STRENGTH = /(?<!\d\s*[x×*]\s*|[\d.])(?:\d*\.)?\d+\s*(?:mg|mcg|iu)\b(?!\s*[x×*/])/gi;
const STATED_COUNT = /\d\s*(?:['’]?s|tab(?:let)?s?|cap(?:sule)?s?|vials?|amp(?:oule)?s?|pcs|pieces?|nos?|sachets?)\b|\d\s*[x×*]\s*\d/i;

/** The label without what does not change its size: a "1x" before a measured amount, and a strength beside a stated count. */
function plainPack(label: string): string {
  const single = label.replace(ONE_MEASURED, '');
  const counted = single.replace(STRENGTH, ' ');
  return STATED_COUNT.test(counted) ? counted : single;
}

/** What one stock unit holds: how many things, and how much each measures. A part the label does not give is absent. */
export type PackSize = { count?: number; amount?: number; measure?: Measure };

const measured = (amount: string, word: string): PackSize => {
  const [measure, times] = MEASURES[word.toLowerCase()];
  return { amount: Number(amount) * times, measure };
};

/**
 * @cc [owner:nareshshah139,label:product;calculation] pack-size-comparable-reading
 * Spellings of one pack MUST read the same: "60ML", "1X60ML", "1*60ML" and "1 x 60 ml" are one 60 ml item, and "30GM"
 * is "30 g". "2X60ML" and "1X100ML" MUST differ from them. A strength beside a stated count MUST NOT be read as the
 * count, so "500MG 10TAB" is ten, and a bare strength gives no count. A label that cannot be read one way MUST give
 * no size. The batch pack check, restock joining and the one-item tests MUST use this reading.
 */
export function readPackSize(label: string, stockUnit = 'PACKS'): PackSize | undefined {
  const text = plainPack(label);
  const multiplier = MULTIPLIER.exec(text);
  if (multiplier?.[3]) return undefined;
  const each = MEASURED_EACH.exec(text);
  if (each) return { count: Number(each[1]), ...measured(each[2], each[3]) };
  if (multiplier) {
    const count = readPackMultiplier(text, stockUnit === 'STRIPS' ? 'STRIPS' : 'PACKS')?.unitsPerStockUnit;
    return count ? { count } : undefined;
  }
  const [first, ...more] = [...text.matchAll(/((?:\d*\.)?\d+)\s*([a-z]*)/gi)];
  if (!first || more.length) return undefined;
  const [, number, word] = first;
  const unit = word.toLowerCase();
  if (MEASURE_WORDS.has(unit)) return { count: 1, ...measured(number, unit) };
  if (unit === 'mg' || unit === 'mcg' || unit === 'iu') return { amount: Number(number), measure: unit };
  return { count: Number(number) };
}

/** The number a new batch records for its pack: a multiplier's count, else the first number written. */
export function recordedPackSize(label: string, stockUnit: string): number | undefined {
  const multiplier = readPackMultiplier(label, stockUnit);
  if (multiplier) return multiplier.unitsPerStockUnit;
  return Number(label.match(/\d+/)?.[0]) || undefined;
}

/** Whether one stock unit of this pack is one thing to dispense: a count of one, one measured amount, or no number at all. */
export function holdsOneItem(label: string): boolean {
  return !/\d/.test(label) || readPackSize(label)?.count === 1;
}

/** Whether this pack names no more than one piece: one thing to dispense, or a bare strength such as "40 mg". */
export function namesOnePiece(label: string): boolean {
  const size = readPackSize(label);
  return holdsOneItem(label) || (size !== undefined && size.count === undefined);
}

// A batch keeps one number for this pack: as recorded from the label, a count of several, or the amount of one measured thing.
function savedSizesFor(label: string, stockUnit: string): (number | undefined)[] {
  const { count, amount, measure } = readPackSize(label, stockUnit) ?? {};
  const oneAmount = count === 1 && (measure === 'ml' || measure === 'g') ? amount : undefined;
  return [recordedPackSize(label, stockUnit), count === 1 ? undefined : count, oneAmount];
}

/** Whether a batch that records `saved` for its pack records the size this label names. */
export function recordsPackSize(label: string, saved: number, stockUnit: string): boolean {
  return savedSizesFor(label, stockUnit).includes(saved);
}

/**
 * Whether a batch that records `saved` for its pack agrees with this label, or undefined where the label gives no size.
 * A batch recording 1 says one thing per stock unit, so only a label that names several disagrees with it.
 */
export function fitsSavedPack(label: string, saved: number, stockUnit: string): boolean | undefined {
  if (recordsPackSize(label, saved, stockUnit) || (saved === 1 && namesOnePiece(label))) return true;
  return savedSizesFor(label, stockUnit).some((size) => size !== undefined) ? false : undefined;
}
