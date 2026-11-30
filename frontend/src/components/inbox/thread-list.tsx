'use client';

import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/empty-state';
import { cn } from '@/lib/utils';
import { authorName, participantsLabel, relativeTime, type InboxThreadSummary } from '@/lib/inbox';

type ThreadListProps = {
  threads: InboxThreadSummary[];
  selectedId: string | null;
  meId: string | undefined;
  onSelect: (id: string) => void;
};

export function ThreadList({ threads, selectedId, meId, onSelect }: ThreadListProps) {
  if (threads.length === 0) {
    return <EmptyState title="No messages yet" description="Start a conversation with a colleague using New message." />;
  }
  return (
    <ul aria-label="Conversations" className="min-h-0 flex-1 divide-y divide-border overflow-y-auto">
      {threads.map((thread) => {
        const unread = thread.unreadCount > 0;
        const last = thread.lastMessage;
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
                  {participantsLabel(thread, meId)}
                </span>
                <span className="shrink-0 text-xs text-muted-foreground">{relativeTime(thread.lastMessageAt)}</span>
              </span>
              {thread.subject && (
                <span className={cn('truncate text-sm text-foreground', unread && 'font-semibold')}>{thread.subject}</span>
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
    </ul>
  );
}
