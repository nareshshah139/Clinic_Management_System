'use client';

import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { SquarePen } from 'lucide-react';
import { ComposeForm } from '@/components/inbox/compose-form';
import { ThreadList } from '@/components/inbox/thread-list';
import { ThreadView } from '@/components/inbox/thread-view';
import { announceInboxChanged } from '@/components/inbox/use-inbox-unread';
import { useDashboardUser } from '@/components/layout/dashboard-user-context';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { PageHeader } from '@/components/ui/page-header';
import { LoadingSkeleton } from '@/components/ui/skeleton';
import { useToast } from '@/hooks/use-toast';
import { apiClient } from '@/lib/api';
import {
  INBOX_PATH,
  appendThreadPage,
  mergeFirstThreadPage,
  mergeMessages,
  type InboxStaff,
  type InboxThreadDetail,
  type InboxThreadPage,
} from '@/lib/inbox';
import { getErrorMessage } from '@/lib/utils';

const REFRESH_MS = 15_000;

type Load = 'loading' | 'ready' | 'failed';
type OpenThread = { state: 'loading' | 'missing' | 'failed' } | { state: 'ready'; thread: InboxThreadDetail };

function InboxContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { user } = useDashboardUser();
  const { toast } = useToast();
  const meId = user?.id;
  const selectedId = searchParams.get('thread');
  const selectedRef = useRef(selectedId);
  selectedRef.current = selectedId;

  const [list, setList] = useState<InboxThreadPage>({ threads: [], nextCursor: null });
  const [listState, setListState] = useState<Load>('loading');
  const [loadingMore, setLoadingMore] = useState(false);
  const loadingMoreRef = useRef(false);
  const [open, setOpen] = useState<OpenThread | null>(null);
  const openRef = useRef(open);
  openRef.current = open;
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [composing, setComposing] = useState(false);
  const [recipients, setRecipients] = useState<InboxStaff[] | null>(null);
  const [sending, setSending] = useState(false);
  const [undeliveredIds, setUndeliveredIds] = useState<ReadonlySet<string>>(() => new Set());

  const markRead = useCallback(async (id: string) => {
    await apiClient.markInboxThreadRead(id);
    setList((current) => ({
      ...current,
      threads: current.threads.map((thread) => (thread.id === id ? { ...thread, unreadCount: 0 } : thread)),
    }));
    announceInboxChanged();
  }, []);

  const loadThreads = useCallback(async () => {
    try {
      const page = await apiClient.getInboxThreads();
      setList((current) =>
        current.threads.length === 0
          ? page
          : { threads: mergeFirstThreadPage(current.threads, page.threads), nextCursor: current.nextCursor },
      );
      setListState('ready');
      return page.threads;
    } catch {
      setListState((current) => (current === 'ready' ? 'ready' : 'failed'));
      return null;
    }
  }, []);

  const appendToOpen = useCallback((id: string, messages: InboxThreadDetail['messages'], newerCursor?: string) => {
    setOpen((current) =>
      current?.state === 'ready' && current.thread.id === id
        ? {
            state: 'ready',
            thread: {
              ...current.thread,
              messages: mergeMessages(current.thread.messages, messages),
              newerCursor: newerCursor ?? current.thread.newerCursor,
            },
          }
        : current,
    );
  }, []);

  const syncOpen = useCallback(
    async (id: string) => {
      const current = openRef.current;
      if (current?.state === 'failed') {
        const thread = await apiClient.getInboxThread(id);
        if (selectedRef.current === id) setOpen({ state: 'ready', thread });
        return;
      }
      let cursor = current?.state === 'ready' && current.thread.id === id ? current.thread.newerCursor : null;
      while (cursor) {
        const page = await apiClient.getInboxMessagesAfter(id, cursor);
        if (selectedRef.current !== id) return;
        appendToOpen(id, page.messages, page.newerCursor);
        cursor = page.hasMore ? page.newerCursor : null;
      }
    },
    [appendToOpen],
  );

  const refresh = useCallback(async () => {
    const first = await loadThreads();
    const id = selectedRef.current;
    if (!id) return;
    try {
      await syncOpen(id);
      if (first?.find((item) => item.id === id)?.unreadCount) await markRead(id);
    } catch {}
  }, [loadThreads, syncOpen, markRead]);

  const loadMore = async () => {
    if (!list.nextCursor || loadingMoreRef.current) return;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    try {
      const page = await apiClient.getInboxThreads({ cursor: list.nextCursor });
      setList((current) => ({ threads: appendThreadPage(current.threads, page.threads), nextCursor: page.nextCursor }));
    } catch (error) {
      toast({ title: 'Could not load more conversations', description: getErrorMessage(error), variant: 'destructive' });
    } finally {
      loadingMoreRef.current = false;
      setLoadingMore(false);
    }
  };

  const loadOlder = async () => {
    const current = openRef.current;
    if (current?.state !== 'ready' || !current.thread.olderCursor) return false;
    const { id, olderCursor } = current.thread;
    setLoadingOlder(true);
    try {
      const page = await apiClient.getInboxMessagesBefore(id, olderCursor);
      if (selectedRef.current !== id) return false;
      setOpen((latest) =>
        latest?.state === 'ready' && latest.thread.id === id
          ? {
              state: 'ready',
              thread: { ...latest.thread, messages: mergeMessages(latest.thread.messages, page.messages), olderCursor: page.olderCursor },
            }
          : latest,
      );
      return true;
    } catch (error) {
      toast({ title: 'Could not load earlier messages', description: getErrorMessage(error), variant: 'destructive' });
      return false;
    } finally {
      setLoadingOlder(false);
    }
  };

  useEffect(() => {
    void loadThreads();
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'hidden') void refresh();
    }, REFRESH_MS);
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') void refresh();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [loadThreads, refresh]);

  useEffect(() => {
    if (!selectedId) {
      setOpen(null);
      return;
    }
    let cancelled = false;
    setOpen({ state: 'loading' });
    void (async () => {
      try {
        const thread = await apiClient.getInboxThread(selectedId);
        if (cancelled) return;
        setOpen({ state: 'ready', thread });
        await markRead(selectedId).catch(() => {});
      } catch (error) {
        if (!cancelled) setOpen({ state: (error as { status?: number })?.status === 404 ? 'missing' : 'failed' });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selectedId, markRead]);

  const go = (id: string | null) => router.replace(id ? `${INBOX_PATH}?thread=${id}` : INBOX_PATH, { scroll: false });

  const select = (id: string) => {
    setComposing(false);
    go(id);
  };

  const startCompose = () => {
    setComposing(true);
    go(null);
    if (recipients === null) {
      apiClient.getInboxRecipients().then(setRecipients, (error) => {
        setComposing(false);
        toast({ title: 'Could not load staff', description: getErrorMessage(error), variant: 'destructive' });
      });
    }
  };

  const back = () => {
    setComposing(false);
    go(null);
  };

  const send = async (body: string) => {
    const id = selectedRef.current;
    if (!id) return false;
    setSending(true);
    try {
      const { forwardedToGithub, ...message } = await apiClient.sendInboxMessage(id, body);
      if (forwardedToGithub === false) setUndeliveredIds((current) => new Set(current).add(message.id));
      appendToOpen(id, [message]);
      void loadThreads();
      return true;
    } catch (error) {
      toast({ title: 'Message not sent', description: getErrorMessage(error), variant: 'destructive' });
      return false;
    } finally {
      setSending(false);
    }
  };

  const create = async (input: { recipientIds: string[]; subject?: string; body: string }) => {
    setSending(true);
    try {
      const thread = await apiClient.createInboxThread(input);
      setComposing(false);
      go(thread.id);
      await loadThreads();
    } catch (error) {
      toast({ title: 'Message not sent', description: getErrorMessage(error), variant: 'destructive' });
    } finally {
      setSending(false);
    }
  };

  const showDetail = composing || !!selectedId;

  const detail = composing ? (
    <ComposeForm recipients={recipients} sending={sending} onCancel={back} onSubmit={create} />
  ) : !selectedId || !open ? (
    <EmptyState title="Select a conversation" description="Choose one from the list, or start a new message." className="m-auto" />
  ) : open.state === 'ready' ? (
    <ThreadView
      key={open.thread.id}
      thread={open.thread}
      meId={meId}
      sending={sending}
      undeliveredIds={undeliveredIds}
      loadingOlder={loadingOlder}
      onBack={back}
      onSend={send}
      onLoadOlder={loadOlder}
    />
  ) : open.state === 'loading' ? (
    <LoadingSkeleton label="Loading the conversation…" />
  ) : (
    <EmptyState
      title={open.state === 'missing' ? 'This conversation is not available' : 'Could not load this conversation'}
      description={open.state === 'missing' ? 'It may belong to someone else, or no longer exist.' : 'Check your connection and try again.'}
      action={<Button variant="outline" onClick={back}>Back to inbox</Button>}
      className="m-auto"
    />
  );

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <PageHeader
        title="Inbox"
        className={showDetail ? 'max-md:hidden' : undefined}
        actions={
          <Button onClick={startCompose}>
            <SquarePen />
            New message
          </Button>
        }
      />
      <div className="grid h-[calc(100dvh-11rem)] min-h-[24rem] grid-rows-[minmax(0,1fr)] min-w-0 overflow-hidden rounded-lg border border-border bg-card md:grid-cols-[minmax(0,20rem)_minmax(0,1fr)]">
        <div className={`min-h-0 min-w-0 flex-col border-border md:flex md:border-r ${showDetail ? 'hidden' : 'flex'}`}>
          {listState === 'loading' ? (
            <LoadingSkeleton label="Loading your inbox…" className="px-3" />
          ) : listState === 'failed' ? (
            <EmptyState
              title="Could not load your inbox"
              description="Check your connection and try again."
              action={<Button variant="outline" onClick={() => void loadThreads()}>Try again</Button>}
            />
          ) : (
            <ThreadList
              threads={list.threads}
              selectedId={selectedId}
              meId={meId}
              onSelect={select}
              hasMore={list.nextCursor !== null}
              loadingMore={loadingMore}
              onLoadMore={() => void loadMore()}
            />
          )}
        </div>
        <div className={`min-h-0 min-w-0 flex-col md:flex ${showDetail ? 'flex' : 'hidden'}`}>{detail}</div>
      </div>
    </div>
  );
}

export default function InboxPage() {
  return (
    <Suspense fallback={<LoadingSkeleton label="Loading your inbox…" />}>
      <InboxContent />
    </Suspense>
  );
}
