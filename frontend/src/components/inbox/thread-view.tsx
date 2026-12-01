'use client';

import { useCallback, useId, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { ArrowDown, ArrowLeft, Lock, Send } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { displayClinicDateTime } from '@/lib/date-display';
import { INBOX_LIMITS, authorName, issueLabel, participantsLabel, type InboxAuthor, type InboxMessage, type InboxThreadDetail } from '@/lib/inbox';
import { cn } from '@/lib/utils';
import { useWhenVisible } from './use-when-visible';

const NEAR_BOTTOM_PX = 80;
const NO_READER_NOTE = 'No one else in this conversation can read new messages.';
const ANNOUNCEMENT_NOTE = 'Announcement from Claude. Replies are off for announcements.';

const OTHERS_BUBBLE: Record<InboxAuthor['kind'], string> = {
  staff: 'bg-muted text-foreground',
  developer: 'border border-info-border bg-info-soft text-info-text',
  claude: 'border border-success-border bg-success-soft text-success-text',
};

function MessageBubble({ message, meId, undelivered }: { message: InboxMessage; meId: string | undefined; undelivered: boolean }) {
  const own = message.author.kind === 'staff' && message.author.id === meId;
  return (
    <li className={cn('flex min-w-0 flex-col gap-1', own ? 'items-end' : 'items-start')}>
      <span className="max-w-full truncate text-xs text-muted-foreground">
        {own ? 'You' : authorName(message.author)} · {displayClinicDateTime(message.createdAt)}
      </span>
      <p
        className={cn(
          'max-w-[85%] whitespace-pre-wrap break-words rounded-lg px-3 py-2 text-sm',
          own ? 'bg-primary text-primary-foreground' : OTHERS_BUBBLE[message.author.kind],
        )}
      >
        {message.body}
      </p>
      {undelivered && (
        <span role="alert" className="max-w-[85%] text-xs text-warning-text">
          Saved here, but not delivered to the developer on GitHub.
        </span>
      )}
    </li>
  );
}

type ThreadViewProps = {
  thread: InboxThreadDetail;
  meId: string | undefined;
  sending: boolean;
  undeliveredIds: ReadonlySet<string>;
  loadingOlder: boolean;
  onBack: () => void;
  onSend: (body: string) => Promise<boolean>;
  onLoadOlder: () => Promise<boolean>;
};

export function ThreadView({ thread, meId, sending, undeliveredIds, loadingOlder, onBack, onSend, onLoadOlder }: ThreadViewProps) {
  const [draft, setDraft] = useState('');
  const [unseen, setUnseen] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const earlier = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const anchor = useRef<{ top: number; height: number } | null>(null);
  const seenLastId = useRef<string | undefined>(undefined);
  const opened = useRef(false);
  const publicNoteId = useId();
  const newest = thread.messages[thread.messages.length - 1];
  const oldestId = thread.messages[0]?.id;
  const newestId = newest?.id;
  const newestIsMine = newest?.author.kind === 'staff' && newest.author.id === meId;
  const body = draft.trim();

  const scrollToBottom = useCallback(() => {
    const node = scroller.current;
    if (node) node.scrollTop = node.scrollHeight;
    pinned.current = true;
    setUnseen(false);
  }, []);

  useLayoutEffect(() => {
    const node = scroller.current;
    if (!node) return;
    const appended = newestId !== seenLastId.current;
    seenLastId.current = newestId;
    if (anchor.current) {
      if (pinned.current) node.scrollTop = node.scrollHeight;
      else node.scrollTop = anchor.current.top + node.scrollHeight - anchor.current.height;
      anchor.current = null;
    } else if (!opened.current || (appended && (pinned.current || newestIsMine))) {
      scrollToBottom();
    } else if (appended) {
      setUnseen(true);
    }
    opened.current = true;
  }, [oldestId, newestId, newestIsMine, scrollToBottom]);

  const onScroll = () => {
    const node = scroller.current;
    if (!node) return;
    pinned.current = node.scrollHeight - node.scrollTop - node.clientHeight <= NEAR_BOTTOM_PX;
    if (pinned.current) setUnseen(false);
  };

  const loadEarlier = async () => {
    const node = scroller.current;
    if (!node || loadingOlder) return;
    anchor.current = { top: node.scrollTop, height: node.scrollHeight };
    if (!(await onLoadOlder())) anchor.current = null;
  };
  useWhenVisible(earlier, scroller, !!thread.olderCursor && !loadingOlder, () => void loadEarlier(), thread.messages.length);

  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    if (!body || sending) return;
    if (await onSend(body)) setDraft('');
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void submit();
    }
  };

  return (
    <section aria-label="Conversation" className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex items-center gap-2 border-b border-border px-3 py-2 md:px-4">
        <Button variant="ghost" size="icon" className="md:hidden" aria-label="Back to inbox" onClick={onBack}>
          <ArrowLeft className="h-5 w-5" />
        </Button>
        <div className="min-w-0 flex-1">
          <h2 className="line-clamp-2 break-words text-sm font-semibold text-foreground">{thread.subject || participantsLabel(thread, meId)}</h2>
          {thread.githubIssueNumber ? (
            <Badge variant="info" className="mt-1">
              {issueLabel(thread.githubIssueNumber)}
            </Badge>
          ) : (
            thread.subject && <p className="truncate text-xs text-muted-foreground">{participantsLabel(thread, meId)}</p>
          )}
        </div>
      </div>
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div ref={scroller} onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto px-3 py-4 md:px-4">
          {thread.olderCursor && (
            <div ref={earlier} className="flex justify-center pb-4">
              <Button type="button" variant="ghost" size="sm" disabled={loadingOlder} onClick={() => void loadEarlier()}>
                Load earlier messages
              </Button>
            </div>
          )}
          <ul aria-label="Messages" className="space-y-4">
            {thread.messages.map((message) => (
              <MessageBubble key={message.id} message={message} meId={meId} undelivered={undeliveredIds.has(message.id)} />
            ))}
          </ul>
        </div>
        {unseen && (
          <Button type="button" size="sm" className="absolute bottom-3 left-1/2 -translate-x-1/2 shadow-md" onClick={scrollToBottom}>
            <ArrowDown />
            New messages
          </Button>
        )}
      </div>
      {!thread.canReply ? (
        <p className="border-t border-border p-3 text-sm text-muted-foreground">{thread.announcement ? ANNOUNCEMENT_NOTE : NO_READER_NOTE}</p>
      ) : (
        <div className="border-t border-border">
          {thread.githubIssueNumber && (
            <p id={publicNoteId} className="flex gap-2 px-3 pt-3 text-xs text-muted-foreground">
              <Lock className="mt-px size-3.5 shrink-0" aria-hidden="true" />
              <span>Replies here are posted on GitHub, where anyone can read them. Your role is shown, not your name. Leave out patient names and details.</span>
            </p>
          )}
          <form onSubmit={submit} className="flex items-end gap-2 p-3">
            <Textarea
              aria-label="Reply"
              aria-describedby={thread.githubIssueNumber ? publicNoteId : undefined}
              placeholder="Write a reply. Press Ctrl+Enter to send."
              value={draft}
              maxLength={INBOX_LIMITS.body}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={onKeyDown}
              className="max-h-40 min-w-0 flex-1"
            />
            <Button type="submit" disabled={!body || sending}>
              <Send />
              Send
            </Button>
          </form>
        </div>
      )}
    </section>
  );
}
