import React from 'react';
import { act, render, screen } from '@testing-library/react';
import { Header } from './header';
import { announceInboxChanged } from '@/components/inbox/use-inbox-unread';

const getInboxUnreadCount = jest.fn();
let signedIn: { user: { id: string; role: string } | null; loading: boolean; refresh: jest.Mock };

jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock('./dashboard-user-context', () => ({ useDashboardUser: () => signedIn }));
jest.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: jest.fn() }) }));
jest.mock('./global-search', () => ({ GlobalSearch: () => null }));
jest.mock('./colour-theme-setting', () => ({ ColourThemeSetting: () => null }));
jest.mock('@/components/issue-report/ReportIssueButton', () => ({ ReportIssueButton: () => null }));
jest.mock('@/lib/api', () => ({
  apiClient: {
    getSystemAlerts: jest.fn().mockResolvedValue({}),
    getInboxUnreadCount: (...args: unknown[]) => getInboxUnreadCount(...args),
  },
}));

const setVisibility = (state: 'visible' | 'hidden') =>
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
const settle = async (ms = 0) => {
  await act(async () => {
    jest.advanceTimersByTime(ms);
    await Promise.resolve();
  });
};
const as = (role: string | null) => {
  signedIn = { user: role ? { id: 'u1', role } : null, loading: false, refresh: jest.fn() };
};

beforeEach(() => {
  jest.useFakeTimers();
  setVisibility('visible');
  getInboxUnreadCount.mockReset().mockResolvedValue({ unread: 3, messages: 3, reports: 0 });
  as('DOCTOR');
});
afterEach(() => {
  jest.useRealTimers();
  setVisibility('visible');
});

describe('Header inbox button', () => {
  it('links to the inbox and shows how many messages are unread', async () => {
    render(<Header />);
    await settle();
    const link = screen.getByRole('link', { name: 'Inbox, 3 unread' });
    expect(link).toHaveAttribute('href', '/dashboard/inbox');
    expect(link).toHaveTextContent('3');
  });

  it.each([
    ['only conversations are unread', { unread: 3, messages: 3, reports: 0 }, '/dashboard/inbox'],
    ['conversations and reports are unread', { unread: 4, messages: 3, reports: 1 }, '/dashboard/inbox'],
    ['only reports are unread', { unread: 2, messages: 0, reports: 2 }, '/dashboard/inbox?tab=reports'],
    ['nothing is unread', { unread: 0, messages: 0, reports: 0 }, '/dashboard/inbox'],
  ])('links to the right tab when %s', async (_case, counts, href) => {
    getInboxUnreadCount.mockResolvedValue(counts);
    render(<Header />);
    await settle();
    expect(screen.getByRole('link', { name: /^Inbox/ })).toHaveAttribute('href', href);
  });

  it('shows no badge when nothing is unread, and 9+ for a long backlog', async () => {
    getInboxUnreadCount.mockResolvedValue({ unread: 0, messages: 0, reports: 0 });
    const { unmount } = render(<Header />);
    await settle();
    expect(screen.getByRole('link', { name: 'Inbox' })).toHaveTextContent('');
    unmount();
    getInboxUnreadCount.mockResolvedValue({ unread: 14, messages: 14, reports: 0 });
    render(<Header />);
    await settle();
    expect(screen.getByRole('link', { name: 'Inbox, 14 unread' })).toHaveTextContent('9+');
  });

  it('polls every 30 seconds while the tab is visible and not while it is hidden', async () => {
    render(<Header />);
    await settle();
    expect(getInboxUnreadCount).toHaveBeenCalledTimes(1);
    await settle(30_000);
    expect(getInboxUnreadCount).toHaveBeenCalledTimes(2);
    setVisibility('hidden');
    await settle(120_000);
    expect(getInboxUnreadCount).toHaveBeenCalledTimes(2);
    setVisibility('visible');
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(getInboxUnreadCount).toHaveBeenCalledTimes(3);
  });

  it('refreshes at once when the inbox page reports a change', async () => {
    render(<Header />);
    await settle();
    getInboxUnreadCount.mockResolvedValue({ unread: 0, messages: 0, reports: 0 });
    await act(async () => { announceInboxChanged(); });
    expect(screen.getByRole('link', { name: 'Inbox' })).toBeInTheDocument();
    expect(getInboxUnreadCount).toHaveBeenCalledTimes(2);
  });

  it('keeps the last count when a poll fails', async () => {
    render(<Header />);
    await settle();
    getInboxUnreadCount.mockRejectedValue(new Error('offline'));
    await settle(30_000);
    expect(screen.getByRole('link', { name: 'Inbox, 3 unread' })).toBeInTheDocument();
  });

  it('stays out of the bar, and off the network, for someone with no inbox', async () => {
    as(null);
    render(<Header />);
    await settle(60_000);
    expect(screen.queryByRole('link', { name: /^Inbox/ })).toBeNull();
    expect(getInboxUnreadCount).not.toHaveBeenCalled();
  });
});
