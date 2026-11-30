import { appendThreadPage, mergeFirstThreadPage, mergeMessages, type InboxMessage, type InboxThreadSummary } from './inbox';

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

  it('places older messages before the ones shown', () => {
    const merged = mergeMessages([message('m3', '2026-01-01T10:03:00.000Z')], [message('m1', '2026-01-01T10:01:00.000Z'), message('m2', '2026-01-01T10:02:00.000Z')]);
    expect(ids(merged)).toEqual(['m1', 'm2', 'm3']);
  });
});
