import { appendThreadPage, inboxEntryUrl, inboxKindOf, inboxUrl, mergeFirstThreadPage, mergeMessages, type InboxMessage, type InboxThreadSummary } from './inbox';

const thread = (id: string, lastMessageAt: string) => ({ id, lastMessageAt }) as InboxThreadSummary;
const message = (id: string, createdAt: string) => ({ id, createdAt }) as InboxMessage;
const ids = (items: { id: string }[]) => items.map((item) => item.id);

describe('inbox paging merges', () => {
  it('puts a fresh first page above the older pages already loaded and drops the repeats', () => {
    const loaded = [thread('a', '2026-01-03'), thread('b', '2026-01-02'), thread('c', '2026-01-01')];
    const first = [thread('b', '2026-01-05'), thread('d', '2026-01-04'), thread('a', '2026-01-03')];
    const merged = mergeFirstThreadPage(loaded, first);
    expect(ids(merged)).toEqual(['b', 'd', 'a', 'c']);
    expect(merged[0].lastMessageAt).toBe('2026-01-05');
  });

  it('adds a later page below the loaded ones and skips a conversation already shown', () => {
    const loaded = [thread('a', '2026-01-03'), thread('b', '2026-01-02')];
    expect(ids(appendThreadPage(loaded, [thread('b', '2026-01-02'), thread('c', '2026-01-01')]))).toEqual(['a', 'b', 'c']);
  });

  it('keeps messages in the order they were written when an earlier one arrives after a later one', () => {
    const shown = [message('m1', '2026-01-01T10:00:00.000Z'), message('mine', '2026-01-01T10:05:00.000Z')];
    const merged = mergeMessages(shown, [message('colleague', '2026-01-01T10:03:00.000Z'), message('mine', '2026-01-01T10:05:00.000Z')]);
    expect(ids(merged)).toEqual(['m1', 'colleague', 'mine']);
  });

  it('orders messages written in the same millisecond by id, as the server does, whichever arrived first', () => {
    const at = '2026-01-01T10:00:00.000Z';
    expect(ids(mergeMessages([message('m2', at)], [message('m1', at), message('m3', at)]))).toEqual(['m1', 'm2', 'm3']);
    expect(ids(mergeMessages([message('m1', at), message('m3', at)], [message('m2', at)]))).toEqual(['m1', 'm2', 'm3']);
  });

  it('places older messages before the ones shown', () => {
    const merged = mergeMessages([message('m3', '2026-01-01T10:03:00.000Z')], [message('m1', '2026-01-01T10:01:00.000Z'), message('m2', '2026-01-01T10:02:00.000Z')]);
    expect(ids(merged)).toEqual(['m1', 'm2', 'm3']);
  });

  it('keeps the GitHub confirmation when a stale poll arrives after it', () => {
    const unconfirmed = { ...message('mine', '2026-01-01T10:05:00.000Z'), forwardedToGithub: false };
    const confirmed = { ...unconfirmed, forwardedToGithub: true };
    expect(mergeMessages([unconfirmed], [confirmed])).toEqual([confirmed]);
    expect(mergeMessages([confirmed], [unconfirmed])).toEqual([confirmed]);
  });
});

describe('inbox tabs', () => {
  it('puts a thread tied to a GitHub issue under reports and every other thread under messages', () => {
    expect(inboxKindOf({ githubIssueNumber: 93 })).toBe('reports');
    expect(inboxKindOf({ githubIssueNumber: null })).toBe('messages');
  });

  it('writes the tab and thread into the address, leaving out the default tab', () => {
    expect(inboxUrl('messages', null)).toBe('/dashboard/inbox');
    expect(inboxUrl('messages', 't1')).toBe('/dashboard/inbox?thread=t1');
    expect(inboxUrl('reports', null)).toBe('/dashboard/inbox?tab=reports');
    expect(inboxUrl('reports', 'r1')).toBe('/dashboard/inbox?tab=reports&thread=r1');
  });

  it('sends the header link to reports only when everything unread is a report', () => {
    expect(inboxEntryUrl({ unread: 2, messages: 0, reports: 2 })).toBe('/dashboard/inbox?tab=reports');
    expect(inboxEntryUrl({ unread: 3, messages: 1, reports: 2 })).toBe('/dashboard/inbox');
    expect(inboxEntryUrl({ unread: 0, messages: 0, reports: 0 })).toBe('/dashboard/inbox');
  });
});
