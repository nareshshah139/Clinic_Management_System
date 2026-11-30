export const DEFAULT_STAFF_NOTE =
  'The fix for your report is now live. Reload the app to get it.';
export const STAFF_NOTE_MAX_CHARS = 1000;

export interface ShippedPull {
  number: number;
  body: string | null;
  merged: boolean;
}

export interface Notice {
  issue: number;
  pr: number;
  text: string;
}

const HTML_COMMENT = /<!--[\s\S]*?-->/g;
const TRAILING_PR = /\(#([1-9]\d{0,8})\)\s*$/;
const CLOSING_REF =
  /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?[ \t]+#([1-9]\d{0,8})\b/gi;
const STAFF_HEADING = /^##[ \t]+for staff[ \t]*$/i;
const ANY_SECTION_HEADING = /^##[ \t]/;

const visibleLines = (body: string | null) =>
  (body ?? '').replace(/\r\n?/g, '\n').replace(HTML_COMMENT, '').split('\n');

export function prNumbersFromSubject(subject: string): number[] {
  const match = TRAILING_PR.exec(subject);
  return match ? [Number(match[1])] : [];
}

export function closingIssues(body: string | null): number[] {
  const issues = new Set<number>();
  for (const match of visibleLines(body).join('\n').matchAll(CLOSING_REF)) {
    issues.add(Number(match[1]));
  }
  return [...issues];
}

export function staffNote(body: string | null): string {
  const lines = visibleLines(body);
  const start = lines.findIndex((line) => STAFF_HEADING.test(line));
  if (start === -1) return DEFAULT_STAFF_NOTE;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => ANY_SECTION_HEADING.test(line));
  const section = (end === -1 ? rest : rest.slice(0, end)).join('\n');
  return (
    section.trim().slice(0, STAFF_NOTE_MAX_CHARS).trimEnd() ||
    DEFAULT_STAFF_NOTE
  );
}

export function planNotices(pulls: readonly ShippedPull[]): Notice[] {
  const byNumber = new Map(pulls.map((pull) => [pull.number, pull]));
  return [...byNumber.values()]
    .filter((pull) => pull.merged)
    .flatMap((pull) => {
      const text = staffNote(pull.body);
      return closingIssues(pull.body).map((issue) => ({
        issue,
        pr: pull.number,
        text,
      }));
    });
}
