import { INBOX_COMMENT_MARKER } from '../../shared/github/inbox-comment';
import { mapGithubEvent, repositoryFullName } from './github-webhook.event';

const comment = (overrides: Record<string, unknown> = {}) => ({
  action: 'created',
  issue: { number: 42 },
  comment: {
    id: 9001,
    body: 'Fixed in the next release',
    author_association: 'OWNER',
    user: { login: 'octocat', type: 'User' },
    ...overrides,
  },
});

const issueEvent = (
  action: string,
  issue: Record<string, unknown> = {},
  sender: Record<string, unknown> = { login: 'octocat', type: 'User' },
) => ({
  action,
  issue: {
    number: 42,
    id: 555,
    state_reason: 'completed',
    closed_at: '2026-11-30T09:00:00Z',
    updated_at: '2026-11-30T09:05:00Z',
    ...issue,
  },
  sender,
});

const appended = (body: string, externalId: string, login = 'octocat') => ({
  kind: 'append',
  issueNumber: 42,
  login,
  body,
  externalId,
});

describe('mapping a GitHub event to an inbox message', () => {
  it.each(['OWNER', 'MEMBER', 'COLLABORATOR'])(
    'delivers a comment from a %s who is a person',
    (association) => {
      expect(
        mapGithubEvent(
          'issue_comment',
          comment({ author_association: association }),
        ),
      ).toEqual(appended('Fixed in the next release', 'comment:9001'));
    },
  );

  it.each([
    ['a contributor', { author_association: 'CONTRIBUTOR' }],
    [
      'a first-time contributor',
      { author_association: 'FIRST_TIME_CONTRIBUTOR' },
    ],
    ['someone with no association', { author_association: 'NONE' }],
    ['a comment with no association', { author_association: undefined }],
    [
      'a bot with owner rights',
      { user: { login: 'dependabot[bot]', type: 'Bot' } },
    ],
    [
      'a comment the app posted itself',
      {
        body: `${INBOX_COMMENT_MARKER}\n**Asha Rao** (NURSE) replied in the app:\n\nThanks`,
      },
    ],
    [
      'a comment quoting an app reply',
      { body: `Re this\n> ${INBOX_COMMENT_MARKER}\n> Thanks` },
    ],
    ['a comment with no text', { body: '   ' }],
    ['a comment with no author', { user: {} }],
    ['a comment with no id', { id: undefined }],
  ])('ignores %s', (_name, overrides) => {
    expect(mapGithubEvent('issue_comment', comment(overrides))).toEqual({
      kind: 'ignore',
      reason: expect.any(String),
    });
  });

  it.each(['edited', 'deleted'])('ignores a comment that was %s', (action) => {
    expect(
      mapGithubEvent('issue_comment', { ...comment(), action }),
    ).toMatchObject({ kind: 'ignore' });
  });

  it('ignores a comment on no issue', () => {
    expect(
      mapGithubEvent('issue_comment', { ...comment(), issue: {} }),
    ).toMatchObject({ kind: 'ignore' });
  });

  it('tells the reporter an issue was resolved, naming who closed it', () => {
    expect(
      mapGithubEvent(
        'issues',
        issueEvent('closed', {}, { login: 'dev', type: 'User' }),
      ),
    ).toEqual(
      appended(
        'Marked as resolved on GitHub.',
        'issue-closed:555:2026-11-30T09:00:00Z',
        'dev',
      ),
    );
  });

  it.each([
    ['not planned', 'not_planned', 'Closed on GitHub as not planned.'],
    ['completed', 'completed', 'Marked as resolved on GitHub.'],
    ['closed with no reason', null, 'Marked as resolved on GitHub.'],
    ['a duplicate', 'duplicate', 'Marked as resolved on GitHub.'],
  ])('words an issue closed as %s', (_name, stateReason, body) => {
    expect(
      mapGithubEvent(
        'issues',
        issueEvent('closed', { state_reason: stateReason }),
      ),
    ).toMatchObject({ kind: 'append', body });
  });

  it('tells the reporter an issue was reopened', () => {
    expect(mapGithubEvent('issues', issueEvent('reopened'))).toEqual(
      appended(
        'Reopened on GitHub.',
        'issue-reopened:555:2026-11-30T09:05:00Z',
      ),
    );
  });

  it('keys a second close of the same issue apart from the first', () => {
    const first = mapGithubEvent('issues', issueEvent('closed'));
    const second = mapGithubEvent(
      'issues',
      issueEvent('closed', { closed_at: '2026-12-01T09:00:00Z' }),
    );
    expect(first).toMatchObject({ kind: 'append' });
    expect(second).toMatchObject({ kind: 'append' });
    expect(second).not.toEqual(first);
    expect((second as { externalId: string }).externalId).not.toBe(
      (first as { externalId: string }).externalId,
    );
  });

  it.each([
    ['closed', { closed_at: undefined }],
    ['reopened', { updated_at: undefined }],
    ['closed', { id: undefined }],
    ['closed', { number: undefined }],
  ])('ignores an issue %s event with missing details', (action, issue) => {
    expect(mapGithubEvent('issues', issueEvent(action, issue))).toMatchObject({
      kind: 'ignore',
    });
  });

  it.each(['closed', 'reopened'])('ignores an issue %s by a bot', (action) => {
    expect(
      mapGithubEvent(
        'issues',
        issueEvent(action, {}, { login: 'stale[bot]', type: 'Bot' }),
      ),
    ).toMatchObject({ kind: 'ignore' });
  });

  it.each([
    ['ping', { zen: 'Keep it logically awesome.' }],
    ['issues', issueEvent('opened')],
    ['issues', issueEvent('labeled')],
    ['issues', issueEvent('edited')],
    ['pull_request', { action: 'closed' }],
    ['issue_comment', 'not an object'],
    ['issue_comment', null],
    [undefined, comment()],
  ])('ignores a %s event that is not forwarded', (eventName, payload) => {
    expect(mapGithubEvent(eventName, payload)).toEqual({
      kind: 'ignore',
      reason: expect.any(String),
    });
  });
});

describe('the repository an event came from', () => {
  it('reads the full name when there is one', () => {
    expect(
      repositoryFullName({ repository: { full_name: 'acme/clinic' } }),
    ).toBe('acme/clinic');
  });

  it.each([
    [{}],
    [{ repository: {} }],
    [{ repository: { full_name: 7 } }],
    [null],
  ])('is unknown for %j', (payload) => {
    expect(repositoryFullName(payload)).toBeUndefined();
  });
});
