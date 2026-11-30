'use client';

import { useEffect, useState } from 'react';
import { apiClient } from '@/lib/api';

const REFRESH_MS = 30_000;
const INBOX_CHANGED = 'linae:inbox-changed';

export const announceInboxChanged = (): void => {
  window.dispatchEvent(new Event(INBOX_CHANGED));
};

export function useInboxUnread(enabled: boolean): number {
  const [unread, setUnread] = useState(0);
  useEffect(() => {
    if (!enabled) {
      setUnread(0);
      return;
    }
    let cancelled = false;
    const load = async () => {
      try {
        const result = await apiClient.getInboxUnreadCount();
        if (!cancelled) setUnread(result.unread);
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
