'use client';

import { useRef } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { cn } from '@/lib/utils';
import { authorName, issueLabel, participantsLabel, relativeTime, type InboxKind, type InboxThreadSummary } from '@/lib/inbox';
import { useWhenVisible } from './use-when-visible';

const EMPTY: Record<InboxKind, { title: string; description: string }> = {
  messages: { title: 'No messages yet', description: 'Start a conversation with a colleague using New message.' },
  reports: { title: 'No reports yet', description: 'Problems you report with Report a problem appear here, with replies from the developer.' },
};

type ThreadListProps = {
  kind: InboxKind;
  threads: InboxThreadSummary[];
  selectedId: string | null;
  meId: string | undefined;
  onSelect: (id: string) => void;
  hasMore: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;
};

export function ThreadList({ kind, threads, selectedId, meId, onSelect, hasMore, loadingMore, onLoadMore }: ThreadListProps) {
  const list = useRef<HTMLUListElement>(null);
  const more = useRef<HTMLLIElement>(null);
  useWhenVisible(more, list, hasMore && !loadingMore, onLoadMore, threads.length);
  if (threads.length === 0) {
    return <EmptyState {...EMPTY[kind]} />;
  }
  return (
    <ul ref={list} aria-label="Conversations" className="min-h-0 flex-1 divide-y divide-border overflow-y-auto">
      {threads.map((thread) => {
        const unread = thread.unreadCount > 0;
        const last = thread.lastMessage;
        const issue = thread.githubIssueNumber === null ? null : issueLabel(thread.githubIssueNumber);
        const title = issue ? thread.subject || issue : participantsLabel(thread, meId);
        const meta = issue ? (thread.subject ? issue : null) : thread.subject;
        const sender = last ? (last.author.kind === 'staff' && last.author.id === meId ? 'You' : authorName(last.author)) : '';
        return (
          <li key={thread.id}>
            <button
              type="button"
              onClick={() => onSelect(thread.id)}
              aria-current={thread.id === selectedId ? 'true' : undefined}
              className={cn(
                'flex min-h-14 w-full min-w-0 flex-col gap-0.5 px-4 py-3 text-left transition-colors hover:bg-accent-soft focus-visible:bg-accent-soft focus-visible:outline-none',
                thread.id === selectedId && 'bg-accent',
              )}
            >
              <span className="flex items-baseline justify-between gap-2">
                <span className={cn('truncate text-sm', unread ? 'font-semibold text-foreground' : 'font-medium text-foreground')}>
                  {title}
                </span>
                <span className="shrink-0 text-xs text-muted-foreground">{relativeTime(thread.lastMessageAt)}</span>
              </span>
              {meta && (
                <span className={cn('truncate', issue ? 'text-xs text-muted-foreground' : cn('text-sm text-foreground', unread && 'font-semibold'))}>
                  {meta}
                </span>
              )}
              <span className="flex items-center justify-between gap-2">
                <span className="truncate text-xs text-muted-foreground">{last ? `${sender}: ${last.body}` : ''}</span>
                {unread && (
                  <Badge aria-label={`${thread.unreadCount} unread`} className="h-5 min-w-5 justify-center px-1.5">
                    {thread.unreadCount}
                  </Badge>
                )}
              </span>
            </button>
          </li>
        );
      })}
      {hasMore && (
        <li ref={more} className="p-2">
          <Button type="button" variant="ghost" size="sm" className="w-full" disabled={loadingMore} onClick={onLoadMore}>
            Load more conversations
          </Button>
        </li>
      )}
    </ul>
  );
}
