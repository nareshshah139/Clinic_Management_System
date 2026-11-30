import { readFileSync } from 'fs';
import { resolve } from 'path';
import {
  DEFAULT_STAFF_NOTE,
  STAFF_NOTE_MAX_CHARS,
  closingIssues,
  planNotices,
  prNumbersFromSubject,
  staffNote,
} from './deploy-notice.plan';

describe('prNumbersFromSubject', () => {
  it.each([
    ['feat(print): Linaé logo on every bill (#245)', [245]],
    ['fix(visits): merge a version-less save (#240)  ', [240]],
    ['squash (#7)', [7]],
    ['Merge branch main into feature', []],
    ['mentions (#12) in the middle', []],
    ['Revert "feat: thing (#12)"', []],
    ['not a number (#abc)', []],
    ['zero (#0)', []],
    ['(#12) (#13)', [13]],
    ['', []],
  ])('reads %j as %j', (subject, expected) => {
    expect(prNumbersFromSubject(subject)).toEqual(expected);
  });
});

describe('closingIssues', () => {
  it.each([
    'close',
    'closes',
    'closed',
    'fix',
    'fixes',
    'fixed',
    'resolve',
    'resolves',
    'resolved',
  ])('finds an issue closed with "%s", in any letter case', (keyword) => {
    expect(closingIssues(`${keyword} #12`)).toEqual([12]);
    expect(closingIssues(`${keyword.toUpperCase()} #12`)).toEqual([12]);
    expect(closingIssues(`${keyword}: #12`)).toEqual([12]);
  });

  it.each([
    ['Fixes #237', [237]],
    ['## Why\nGoal.\n\nFixes #237\n\nRoot cause.', [237]],
    ['Fixes #1 and fixes #2', [1, 2]],
    ['Fixes #1.\nCloses #2,\nresolved #3', [1, 2, 3]],
    ['Fixes #5\nFixes #5', [5]],
    ['Fixes #1, #2', [1]],
    ['Fixes\r\n#4', []],
    ['Fixes #9\r\nCloses #8\r\n', [9, 8]],
  ])('reads %j as %j', (body, expected) => {
    expect(closingIssues(body)).toEqual(expected);
  });

  it.each([
    ['no keyword', 'See #12 and related to #13'],
    [
      'a keyword glued to a longer word',
      'prefix #12, suffixes #13, closest #14',
    ],
    ['no space after the keyword', 'Fixes#12'],
    ['an issue in another repository', 'Fixes other/repo#12'],
    ['an issue given as a link', 'Fixes https://github.com/o/r/issues/12'],
    ['issue zero', 'Fixes #0'],
    ['a number too long to be an issue', 'Fixes #12345678901'],
    ['a number glued to letters', 'Fixes #12abc'],
    ['a placeholder', 'Fixes #<issue>'],
    ['a reference inside an HTML comment', '<!-- Fixes #12 -->'],
    ['an empty body', ''],
    ['a missing body', null],
  ])('finds nothing in %s', (_name, body) => {
    expect(closingIssues(body)).toEqual([]);
  });
});

describe('staffNote', () => {
  const developerSpeak =
    '## Why\nRace in `VisitsService.update`.\n\nFixes #237';

  it.each([
    ['a body without the section', developerSpeak],
    ['a missing body', null],
    ['an empty body', ''],
    [
      'an empty section',
      `${developerSpeak}\n\n## For staff\n\n## Verification`,
    ],
    [
      'a section holding only the template instruction',
      '## For staff\n<!-- Plain-language note for clinic staff. -->\n',
    ],
  ])('falls back to the default for %s', (_name, body) => {
    expect(staffNote(body)).toBe(DEFAULT_STAFF_NOTE);
  });

  it('uses the section text, trimmed, up to the next section', () => {
    const body = `${developerSpeak}\n\n## For staff\n\n  Printing bills no longer cuts off the clinic name.  \n\n## Verification\nRan the suite.`;
    expect(staffNote(body)).toBe(
      'Printing bills no longer cuts off the clinic name.',
    );
  });

  it('reads the heading in any letter case and the section to the end of the body', () => {
    expect(staffNote('## why\nx\n\n##  FOR STAFF  \nSaving works now.\n')).toBe(
      'Saving works now.',
    );
  });

  it('keeps sub-headings, paragraphs and lists inside the section', () => {
    const body =
      '## For staff\nTwo changes:\n\n### Printing\n- Logo shows\n- Footer shows\n\n## What changed\nCode.';
    expect(staffNote(body)).toBe(
      'Two changes:\n\n### Printing\n- Logo shows\n- Footer shows',
    );
  });

  it('handles Windows line endings', () => {
    expect(
      staffNote(
        '## For staff\r\nFirst line.\r\nSecond line.\r\n\r\n## Why\r\nx',
      ),
    ).toBe('First line.\nSecond line.');
  });

  it('drops HTML comments, including one that hides a heading', () => {
    const body =
      '## For staff\n<!-- Plain-language note.\n## Why -->\nBills print again.\n';
    expect(staffNote(body)).toBe('Bills print again.');
  });

  it('cuts a long note at the cap', () => {
    const note = staffNote(`## For staff\n${'a'.repeat(5000)}`);
    expect(note).toBe('a'.repeat(STAFF_NOTE_MAX_CHARS));
  });

  it('never carries developer-facing text into the note', () => {
    const note = staffNote(
      `${developerSpeak}\n\n## For staff\nBills print again.\n\n## What changed\nRewrote the printer module.`,
    );
    expect(note).toBe('Bills print again.');
  });
});

describe('planNotices', () => {
  const pull = (number: number, body: string | null, merged = true) => ({
    number,
    body,
    merged,
  });

  it('plans one notice per issue a merged pull request closes, with its staff note', () => {
    expect(
      planNotices([
        pull(
          240,
          '## Why\nx\n\nFixes #237\nFixes #238\n\n## For staff\nSaving works.',
        ),
      ]),
    ).toEqual([
      { issue: 237, pr: 240, text: 'Saving works.' },
      { issue: 238, pr: 240, text: 'Saving works.' },
    ]);
  });

  it('uses the default text when the pull request has no staff section', () => {
    expect(planNotices([pull(240, 'Fixes #237')])).toEqual([
      { issue: 237, pr: 240, text: DEFAULT_STAFF_NOTE },
    ]);
  });

  it('plans a notice for each pull request that fixes the same issue', () => {
    expect(
      planNotices([pull(10, 'Fixes #5'), pull(11, 'Closes #5')]).map(
        ({ issue, pr }) => [issue, pr],
      ),
    ).toEqual([
      [5, 10],
      [5, 11],
    ]);
  });

  it('plans nothing for a pull request that closes no issue or was never merged', () => {
    expect(
      planNotices([
        pull(1, 'Refactor only'),
        pull(2, null),
        pull(3, 'Fixes #9', false),
      ]),
    ).toEqual([]);
  });

  it('plans a pull request once even when it shipped in several commits', () => {
    expect(
      planNotices([pull(4, 'Fixes #8'), pull(4, 'Fixes #8')]),
    ).toHaveLength(1);
  });

  it('keeps the order the pull requests shipped in', () => {
    expect(
      planNotices([pull(30, 'Fixes #1'), pull(20, 'Fixes #2')]).map(
        (notice) => notice.pr,
      ),
    ).toEqual([30, 20]);
  });
});

describe('the pull request template', () => {
  const template = readFileSync(
    resolve('..', '.github', 'pull_request_template.md'),
    'utf8',
  );

  it('notifies nobody and carries no staff text until someone fills it in', () => {
    expect(closingIssues(template)).toEqual([]);
    expect(staffNote(template)).toBe(DEFAULT_STAFF_NOTE);
  });

  it('is read as intended once the issue and the staff note are filled in', () => {
    const filled = template
      .replace('## Why\n', '## Why\n\nFixes #237\n')
      .replace('## For staff\n', '## For staff\nSaving a visit works again.\n');

    expect(planNotices([{ number: 7, body: filled, merged: true }])).toEqual([
      { issue: 237, pr: 7, text: 'Saving a visit works again.' },
    ]);
  });
});
