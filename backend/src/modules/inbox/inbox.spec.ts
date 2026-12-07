import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateThreadDto, MAX_BODY_LENGTH } from './dto/inbox.dto';
import { decodeCursor, encodeCursor } from './inbox.cursor';
import {
  CLAUDE_ANNOUNCEMENT_AUTHOR,
  CLAUDE_AUTHOR,
  PREVIEW_LENGTH,
  isAnnouncement,
  toAuthor,
  toPreview,
} from './inbox.view';

const staff = {
  id: 'u1',
  firstName: 'Asha',
  lastName: 'Rao',
  role: 'NURSE' as const,
};
const row = (overrides: object = {}) => ({
  id: 'm1',
  threadId: 't1',
  senderId: 'u1',
  externalAuthor: null,
  body: 'hello',
  createdAt: new Date('2026-11-30T10:00:00Z'),
  sender: staff,
  ...overrides,
});

describe('inbox message author', () => {
  it('names a staff sender in full', () => {
    expect(toAuthor(row())).toEqual({ kind: 'staff', ...staff });
  });

  it('names a developer by GitHub login when no staff user wrote the message', () => {
    expect(
      toAuthor(
        row({ senderId: null, sender: null, externalAuthor: 'octocat' }),
      ),
    ).toEqual({
      kind: 'developer',
      login: 'octocat',
    });
  });

  it('names a deploy notice as Claude, without exposing the stored author', () => {
    expect(
      toAuthor(
        row({ senderId: null, sender: null, externalAuthor: CLAUDE_AUTHOR }),
      ),
    ).toEqual({ kind: 'claude', notice: 'fix-deployed' });
  });

  it('names an announcement as Claude, apart from a deploy notice', () => {
    expect(
      toAuthor(
        row({
          senderId: null,
          sender: null,
          externalAuthor: CLAUDE_ANNOUNCEMENT_AUTHOR,
        }),
      ),
    ).toEqual({ kind: 'claude', notice: 'announcement' });
  });

  it.each([CLAUDE_AUTHOR, CLAUDE_ANNOUNCEMENT_AUTHOR])(
    'cannot mistake a developer for Claude, because no GitHub login looks like %s',
    (author) => {
      const githubLogin = /^[a-z\d](?:[a-z\d]|-(?=[a-z\d])){0,38}$/i;
      expect(author).not.toMatch(githubLogin);
    },
  );

  it.each(['constructor', 'toString'])(
    'keeps a developer whose login is %s a developer',
    (login) => {
      expect(
        toAuthor(row({ senderId: null, sender: null, externalAuthor: login })),
      ).toEqual({ kind: 'developer', login });
    },
  );

  it('cuts a long preview and leaves a short one whole', () => {
    expect(toPreview(row()).body).toBe('hello');
    const long = toPreview(row({ body: 'x'.repeat(PREVIEW_LENGTH + 40) })).body;
    expect(long).toBe(`${'x'.repeat(PREVIEW_LENGTH)}…`);
  });
});

describe('announcement threads', () => {
  it('is an announcement only with no staff creator and no GitHub issue', () => {
    expect(isAnnouncement({ createdById: null, githubIssueNumber: null })).toBe(
      true,
    );
    expect(isAnnouncement({ createdById: 'u1', githubIssueNumber: null })).toBe(
      false,
    );
    expect(isAnnouncement({ createdById: null, githubIssueNumber: 12 })).toBe(
      false,
    );
    expect(isAnnouncement({ createdById: 'u1', githubIssueNumber: 12 })).toBe(
      false,
    );
  });
});

describe('new inbox thread input', () => {
  const check = async (input: object) => {
    const dto = plainToInstance(CreateThreadDto, input);
    return { dto, errors: await validate(dto, { whitelist: true }) };
  };

  it('trims the text and accepts a normal message', async () => {
    const { dto, errors } = await check({
      recipientIds: ['a'],
      subject: ' Rota ',
      body: '  see you  ',
    });
    expect(errors).toEqual([]);
    expect(dto).toMatchObject({ subject: 'Rota', body: 'see you' });
  });

  it.each([
    ['no recipient', { recipientIds: [], body: 'x' }],
    ['a repeated recipient', { recipientIds: ['a', 'a'], body: 'x' }],
    [
      'more than 50 recipients',
      {
        recipientIds: Array.from({ length: 51 }, (_, i) => `u${i}`),
        body: 'x',
      },
    ],
    ['a blank body', { recipientIds: ['a'], body: '   ' }],
    [
      'a body over the limit',
      { recipientIds: ['a'], body: 'x'.repeat(MAX_BODY_LENGTH + 1) },
    ],
    [
      'a subject over 120 characters',
      { recipientIds: ['a'], body: 'x', subject: 'x'.repeat(121) },
    ],
  ])('rejects %s', async (_name, input) => {
    expect((await check(input)).errors).not.toEqual([]);
  });
});

describe('inbox cursor', () => {
  const encode = (text: string) => Buffer.from(text).toString('base64url');

  it('decodes to the timestamp and id it was made from', () => {
    const cursor = { at: new Date('2026-11-30T10:00:00.123Z'), id: 'c1-x' };
    const raw = encodeCursor(cursor);
    expect(raw).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeCursor(raw)).toEqual(cursor);
  });

  it.each([
    ['text that is not a cursor', 'garbage'],
    ['an empty string', ''],
    ['no separator', encode('2026-11-30T10:00:00.000Z')],
    ['no id', encode('2026-11-30T10:00:00.000Z|')],
    ['an unreadable timestamp', encode('yesterday|c1')],
    ['a timestamp written another way', encode('2026-11-30|c1')],
    ['a value that is not text', ['a', 'b']],
  ])('rejects %s', (_name, raw) => {
    expect(() => decodeCursor(raw)).toThrow('Invalid cursor');
  });
});
