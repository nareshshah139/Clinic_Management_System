'use client';

import Link from 'next/link';
import { Mail } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useInboxUnread } from '@/components/inbox/use-inbox-unread';
import { inboxEntryUrl } from '@/lib/inbox';
import { can } from '@/lib/role-capabilities';
import { useDashboardUser } from './dashboard-user-context';

export function InboxButton() {
  const { user } = useDashboardUser();
  const allowed = can(user?.role, 'inbox');
  const counts = useInboxUnread(allowed);
  const { unread } = counts;
  if (!allowed) return null;
  return (
    <Button asChild variant="ghost" size="icon" className="relative">
      <Link href={inboxEntryUrl(counts)} aria-label={unread > 0 ? `Inbox, ${unread} unread` : 'Inbox'}>
        <Mail className="h-5 w-5" />
        {unread > 0 && (
          <Badge className="absolute -top-1 -right-1 h-5 min-w-5 rounded-full p-0 flex items-center justify-center text-xs">
            {unread > 9 ? '9+' : String(unread)}
          </Badge>
        )}
      </Link>
    </Button>
  );
}
