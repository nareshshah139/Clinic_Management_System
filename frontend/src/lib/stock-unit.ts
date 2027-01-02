export const STOCK_UNITS = [
  { stored: 'STRIPS', label: 'Strip' },
  { stored: 'BOTTLES', label: 'Bottle' },
  { stored: 'TUBES', label: 'Tube' },
  { stored: 'VIALS', label: 'Vial' },
  { stored: 'AMPOULES', label: 'Ampoule' },
  { stored: 'SYRINGES', label: 'Syringe' },
  { stored: 'BOXES', label: 'Box' },
  { stored: 'PACKS', label: 'Pack' },
  { stored: 'KITS', label: 'Kit' },
  { stored: 'PIECES', label: 'Piece' },
] as const;

export type StockUnit = (typeof STOCK_UNITS)[number]['stored'];

const ALIASES = new Map<string, StockUnit>([
  ...STOCK_UNITS.flatMap(({ stored, label }): [string, StockUnit][] => [[label.toLowerCase(), stored], [stored.toLowerCase(), stored]]),
  ['amp', 'AMPOULES'], ['ampule', 'AMPOULES'], ['ampules', 'AMPOULES'],
  ['syrup', 'BOTTLES'], ['syrups', 'BOTTLES'], ['syp', 'BOTTLES'], ['btl', 'BOTTLES'], ['btls', 'BOTTLES'], ['bottle(s)', 'BOTTLES'],
  ['tablet', 'PIECES'], ['tablets', 'PIECES'], ['capsule', 'PIECES'], ['capsules', 'PIECES'],
  ['unit', 'PIECES'], ['units', 'PIECES'],
  ['bottle/tube', 'BOTTLES'],
]);

/** What staff pick from. The kinds above stay stored, because a dose is counted differently for some of them. */
export const STOCK_UNIT_CHOICES = [
  { value: 'Strip', label: 'Strip' },
  { value: 'Bottle', label: 'Bottle/Tube' },
] as const;

export function stockUnitFor(text?: string | null): StockUnit | undefined {
  return ALIASES.get(String(text ?? '').trim().toLowerCase());
}

export function stockUnitLabel(text?: string | null) {
  const stored = stockUnitFor(text);
  return STOCK_UNITS.find((unit) => unit.stored === stored)?.label;
}

export function stockUnitChoice(text?: string | null) {
  const stored = stockUnitFor(text);
  return stored && STOCK_UNIT_CHOICES[stored === 'STRIPS' ? 0 : 1];
}

/**
 * @cc [owner:nareshshah139,label:product;calculation] strip-or-single-stock-unit
 * A stock unit is a strip or one single unit. Where a line is checked against the batch it adds to or draws from,
 * every kind other than Strip (Bottle, Tube, Pack, Piece and the rest) MUST compare as the same unit and Strip MUST
 * NOT compare equal to any of them. Comparing MUST NOT rewrite a saved batch's kind. This alone MUST NOT add up
 * quantities of different batches, because a Box may hold many of what a Vial counts.
 */
export function sameStockUnit(a?: string | null, b?: string | null) {
  const choice = stockUnitChoice(a);
  return choice ? choice === stockUnitChoice(b) : a === b;
}
