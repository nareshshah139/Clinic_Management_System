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
]);

export function stockUnitFor(text?: string | null): StockUnit | undefined {
  return ALIASES.get(String(text ?? '').trim().toLowerCase());
}

export function stockUnitLabel(text?: string | null) {
  const stored = stockUnitFor(text);
  return STOCK_UNITS.find((unit) => unit.stored === stored)?.label;
}
