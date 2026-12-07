/**
 * @cc [owner:nareshshah139,label:security] csv-cell-formula-neutral
 * Every CSV cell the app writes MUST be built by csvCell. Text starting with =, +, -, @, a tab or
 * a carriage return, after any leading whitespace, MUST get a leading single quote so a
 * spreadsheet reads it as text; a real number MUST stay unprefixed so negative amounts stay
 * numeric. A cell holding a comma, quote or line break, or that was prefixed, MUST be quoted with
 * its quotes doubled.
 */
export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  const text = String(value);
  const numeric = typeof value === 'number' || typeof value === 'bigint';
  const neutral = !numeric && /^[\t\r]|^\s*[=+\-@]/.test(text) ? `'${text}` : text;
  return neutral !== text || /[",\r\n]/.test(neutral) ? `"${neutral.replace(/"/g, '""')}"` : neutral;
}
