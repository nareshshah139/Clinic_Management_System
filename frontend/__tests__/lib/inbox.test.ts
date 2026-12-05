import { authorName, groupByRole, participantsLabel, relativeTime } from '@/lib/inbox';

const person = (id: string, role: string, firstName = id) => ({ id, firstName, lastName: 'Rao', role });
const now = new Date('2026-11-30T10:00:00.000Z');
const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000).toISOString();

describe('inbox display helpers', () => {
  it('reads time as a short relative phrase, then falls back to the clinic date', () => {
    expect([0, 1, 59, 60, 1439, 1440, 10_079].map((minutes) => relativeTime(ago(minutes), now))).toEqual([
      'Just now', '1 min ago', '59 min ago', '1 h ago', '23 h ago', '1 d ago', '6 d ago',
    ]);
    expect(relativeTime(ago(10_080), now)).toBe('23 Nov 2026');
    expect(relativeTime('not a date', now)).toBe('');
  });

  it('names the other people in a conversation, its GitHub issue or Claude when the reader is alone', () => {
    const me = person('me', 'RECEPTION', 'Sunita');
    const label = (thread: { participants: ReturnType<typeof person>[]; githubIssueNumber?: number | null; announcement?: boolean }) =>
      participantsLabel({ githubIssueNumber: null, announcement: false, ...thread }, 'me');
    expect(label({ participants: [me, person('a', 'DOCTOR', 'Asha'), person('b', 'NURSE', 'Meera')] })).toBe('Asha Rao, Meera Rao');
    expect(label({ participants: [me], githubIssueNumber: 412 })).toBe('GitHub issue #412');
    expect(label({ participants: [me], announcement: true })).toBe('From Claude');
    expect(label({ participants: [me] })).toBe('Only you');
  });

  it('labels each kind of Claude message by what it is', () => {
    expect(authorName({ kind: 'claude', notice: 'fix-deployed' })).toBe('Claude · fix deployed');
    expect(authorName({ kind: 'claude', notice: 'announcement' })).toBe('Claude · announcement');
  });

  it('labels a developer by GitHub login and a colleague by name', () => {
    expect(authorName({ kind: 'developer', login: 'octocat' })).toBe('Developer (@octocat)');
    expect(authorName({ kind: 'staff', ...person('a', 'DOCTOR', 'Asha') })).toBe('Asha Rao');
  });

  it('groups people by role in a fixed order, with roles it does not know last', () => {
    const groups = groupByRole([person('1', 'NURSE'), person('2', 'DOCTOR'), person('3', 'MYSTERY'), person('4', 'DOCTOR'), person('5', 'RECEPTION')]);
    expect(groups.map((group) => [group.label, group.members.length])).toEqual([['Doctor', 2], ['Nurse', 1], ['Receptionist', 1], ['Mystery', 1]]);
  });
});
