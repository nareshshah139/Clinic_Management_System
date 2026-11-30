import type { PullRequestRecord } from '../../shared/github/github-issues.client';

export const DEFAULT_STAFF_NOTE =
  'The fix for your report is now live. Reload the app to get it.';
export const STAFF_NOTE_MAX_CHARS = 1000;

export interface IssueRepos {
  issuesRepo: string;
  codeRepo: string;
}

export interface Notice {
  issue: number;
  pr: number;
  text: string;
}

const HTML_COMMENT = /<!--[\s\S]*?-->/g;
const TRAILING_PR = /\(#([1-9]\d{0,8})\)\s*$/;
const REPO_PATH = '[\\w.-]+/[\\w.-]+';
const CLOSING_REF = new RegExp(
  `\\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?[ \\t]+(?:(?<named>${REPO_PATH})#|https://github\\.com/(?<linked>${REPO_PATH})/issues/|#)(?<number>[1-9]\\d{0,8})\\b`,
  'gi',
);
const STAFF_HEADING = /^##[ \t]+for staff[ \t]*$/i;
const ANY_SECTION_HEADING = /^##[ \t]/;

const visibleLines = (body: string | null) =>
  (body ?? '').replace(/\r\n?/g, '\n').replace(HTML_COMMENT, '').split('\n');

export function prNumbersFromSubject(subject: string): number[] {
  const match = TRAILING_PR.exec(subject);
  return match ? [Number(match[1])] : [];
}

const sameRepo = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export function closingIssues(
  body: string | null,
  { issuesRepo, codeRepo }: IssueRepos,
): number[] {
  const bareIsIssue = sameRepo(issuesRepo, codeRepo);
  const issues = new Set<number>();
  for (const match of visibleLines(body).join('\n').matchAll(CLOSING_REF)) {
    const { named, linked, number } = match.groups ?? {};
    const repo = named ?? linked;
    if (repo ? sameRepo(repo, issuesRepo) : bareIsIssue) {
      issues.add(Number(number));
    }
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

export function planNotices(
  pulls: readonly PullRequestRecord[],
  repos: IssueRepos,
): Notice[] {
  const byNumber = new Map(pulls.map((pull) => [pull.number, pull]));
  return [...byNumber.values()]
    .filter((pull) => pull.merged)
    .flatMap((pull) => {
      const text = staffNote(pull.body);
      return closingIssues(pull.body, repos).map((issue) => ({
        issue,
        pr: pull.number,
        text,
      }));
    });
}
