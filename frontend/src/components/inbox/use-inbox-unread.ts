'use client';

import { useEffect, useState } from 'react';
import { apiClient } from '@/lib/api';
import type { InboxUnread } from '@/lib/inbox';

const REFRESH_MS = 30_000;
const INBOX_CHANGED = 'linae:inbox-changed';
const NONE: InboxUnread = { unread: 0, messages: 0, reports: 0 };

export const announceInboxChanged = (): void => {
  window.dispatchEvent(new Event(INBOX_CHANGED));
};

export function useInboxUnread(enabled: boolean): InboxUnread {
  const [unread, setUnread] = useState(NONE);
  useEffect(() => {
    if (!enabled) {
      setUnread(NONE);
      return;
    }
    let cancelled = false;
    const load = async () => {
      try {
        const result = await apiClient.getInboxUnreadCount();
        if (!cancelled) setUnread(result);
      } catch {}
    };
    void load();
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'hidden') void load();
    }, REFRESH_MS);
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') void load();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener(INBOX_CHANGED, load);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener(INBOX_CHANGED, load);
    };
  }, [enabled]);
  return unread;
}
