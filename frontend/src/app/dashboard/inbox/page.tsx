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
import { INBOX_PATH, type InboxStaff, type InboxThreadDetail, type InboxThreadSummary } from '@/lib/inbox';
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

  const [threads, setThreads] = useState<InboxThreadSummary[]>([]);
  const [listState, setListState] = useState<Load>('loading');
  const [open, setOpen] = useState<OpenThread | null>(null);
  const [composing, setComposing] = useState(false);
  const [recipients, setRecipients] = useState<InboxStaff[] | null>(null);
  const [sending, setSending] = useState(false);
  const [undeliveredIds, setUndeliveredIds] = useState<ReadonlySet<string>>(() => new Set());

  const markRead = useCallback(async (id: string) => {
    await apiClient.markInboxThreadRead(id);
    setThreads((current) => current.map((thread) => (thread.id === id ? { ...thread, unreadCount: 0 } : thread)));
    announceInboxChanged();
  }, []);

  const loadThreads = useCallback(async () => {
    try {
      const list = await apiClient.getInboxThreads();
      setThreads(list);
      setListState('ready');
      return list;
    } catch {
      setListState((current) => (current === 'ready' ? 'ready' : 'failed'));
      return null;
    }
  }, []);

  const refresh = useCallback(async () => {
    const list = await loadThreads();
    const id = selectedRef.current;
    if (!id) return;
    try {
      const thread = await apiClient.getInboxThread(id);
      if (selectedRef.current !== id) return;
      setOpen({ state: 'ready', thread });
      if (list?.find((item) => item.id === id)?.unreadCount) await markRead(id);
    } catch {}
  }, [loadThreads, markRead]);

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
      const sent = await apiClient.sendInboxMessage(id, body);
      if (sent.forwardedToGithub === false) setUndeliveredIds((current) => new Set(current).add(sent.id));
      await refresh();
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
    <ThreadView key={open.thread.id} thread={open.thread} meId={meId} sending={sending} undeliveredIds={undeliveredIds} onBack={back} onSend={send} />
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
            <ThreadList threads={threads} selectedId={selectedId} meId={meId} onSelect={select} />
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
