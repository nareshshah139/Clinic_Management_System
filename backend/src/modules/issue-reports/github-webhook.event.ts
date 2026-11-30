import { INBOX_COMMENT_MARKER } from '../../shared/github/inbox-comment';

export type GithubEventOutcome =
  | {
      kind: 'append';
      issueNumber: number;
      login: string;
      body: string;
      externalId: string;
    }
  | { kind: 'ignore'; reason: string };

type Json = Record<string, unknown>;
type IssueStateAction = 'closed' | 'reopened';

const TRUSTED_ASSOCIATIONS = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);

const ignore = (reason: string): GithubEventOutcome => ({
  kind: 'ignore',
  reason,
});
const record = (value: unknown): Json =>
  typeof value === 'object' && value !== null ? (value as Json) : {};
const text = (value: unknown) =>
  typeof value === 'string' && value.trim() ? value : undefined;
const count = (value: unknown) =>
  typeof value === 'number' && Number.isInteger(value) ? value : undefined;

export const repositoryFullName = (payload: unknown) =>
  text(record(record(payload).repository).full_name);

function fromComment(payload: Json): GithubEventOutcome {
  const comment = record(payload.comment);
  const user = record(comment.user);
  const issueNumber = count(record(payload.issue).number);
  const commentId = count(comment.id);
  const body = text(comment.body);
  const login = text(user.login);
  if (
    issueNumber === undefined ||
    commentId === undefined ||
    body === undefined ||
    login === undefined
  ) {
    return ignore('the comment is incomplete');
  }
  if (user.type === 'Bot') return ignore('the comment is from a bot');
  if (!TRUSTED_ASSOCIATIONS.has(String(comment.author_association))) {
    return ignore('the commenter is not on the repository team');
  }
  if (body.includes(INBOX_COMMENT_MARKER)) {
    return ignore('the comment was sent from the app');
  }
  return {
    kind: 'append',
    issueNumber,
    login,
    body,
    externalId: `comment:${commentId}`,
  };
}

function fromIssueState(
  payload: Json,
  action: IssueStateAction,
): GithubEventOutcome {
  const issue = record(payload.issue);
  const sender = record(payload.sender);
  const issueNumber = count(issue.number);
  const issueId = count(issue.id);
  const login = text(sender.login);
  const happenedAt = text(
    action === 'closed' ? issue.closed_at : issue.updated_at,
  );
  if (
    issueNumber === undefined ||
    issueId === undefined ||
    login === undefined ||
    happenedAt === undefined
  ) {
    return ignore('the issue event is incomplete');
  }
  if (sender.type === 'Bot') return ignore('the change was made by a bot');
  const body =
    action === 'reopened'
      ? 'Reopened on GitHub.'
      : issue.state_reason === 'not_planned'
        ? 'Closed on GitHub as not planned.'
        : 'Marked as resolved on GitHub.';
  return {
    kind: 'append',
    issueNumber,
    login,
    body,
    externalId: `issue-${action}:${issueId}:${happenedAt}`,
  };
}

export function mapGithubEvent(
  eventName: string | undefined,
  payload: unknown,
): GithubEventOutcome {
  const { action } = record(payload);
  if (eventName === 'issue_comment' && action === 'created') {
    return fromComment(record(payload));
  }
  if (
    eventName === 'issues' &&
    (action === 'closed' || action === 'reopened')
  ) {
    return fromIssueState(record(payload), action);
  }
  return ignore(`${eventName ?? 'unknown'} events are not forwarded`);
}
