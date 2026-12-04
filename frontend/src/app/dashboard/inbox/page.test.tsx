import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import InboxPage from './page';

const replace = jest.fn();
let query = '';
const urlListeners = new Set<() => void>();
const subscribeToUrl = (listener: () => void) => {
  urlListeners.add(listener);
  return () => urlListeners.delete(listener);
};
const navigate = (url: string) => {
  query = url.split('?')[1] ?? '';
  urlListeners.forEach((listener) => listener());
};
jest.mock('next/navigation', () => {
  const { useSyncExternalStore } = jest.requireActual('react');
  return {
    useRouter: () => ({ replace }),
    useSearchParams: () => new URLSearchParams(useSyncExternalStore(subscribeToUrl, () => query)),
  };
});
jest.mock('@/components/layout/dashboard-user-context', () => ({
  useDashboardUser: () => ({ user: { id: 'me', role: 'RECEPTION' }, loading: false }),
}));
const toast = jest.fn();
jest.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast }) }));

const api = {
  getInboxThreads: jest.fn(),
  getInboxUnreadCount: jest.fn(),
  getInboxThread: jest.fn(),
  getInboxMessagesBefore: jest.fn(),
  getInboxMessagesAfter: jest.fn(),
  getInboxRecipients: jest.fn(),
  markInboxThreadRead: jest.fn(),
  sendInboxMessage: jest.fn(),
  createInboxThread: jest.fn(),
};
jest.mock('@/lib/api', () => ({ apiClient: new Proxy({}, { get: (_target, name: string) => (...args: unknown[]) => api[name as keyof typeof api](...args) }) }));

const asha = { id: 'u-asha', firstName: 'Asha', lastName: 'Rao', role: 'DOCTOR' };
const vikram = { id: 'u-vik', firstName: 'Vikram', lastName: 'Shah', role: 'DOCTOR' };
const meera = { id: 'u-meera', firstName: 'Meera', lastName: 'Iyer', role: 'NURSE' };
const me = { id: 'me', firstName: 'Sunita', lastName: 'Patil', role: 'RECEPTION' };
const iso = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
const CANNOT_REPLY = 'No one else in this conversation can read new messages.';
const PUBLIC_NOTE = 'Replies here are posted on GitHub, where anyone can read them. Your role is shown, not your name. Leave out patient names and details.';

const summary = (overrides: object = {}) => ({
  id: 't1', subject: 'Clinic rota', githubIssueNumber: null, announcement: false, createdAt: iso(60), lastMessageAt: iso(5),
  participants: [me, asha], lastMessage: { body: 'Can you cover Friday?', createdAt: iso(5), author: { kind: 'staff', ...asha } }, unreadCount: 2,
  ...overrides,
});
const detail = (overrides: object = {}) => ({
  id: 't1', subject: 'Clinic rota', githubIssueNumber: null, announcement: false, createdAt: iso(60), lastMessageAt: iso(5), participants: [me, asha],
  messages: [
    { id: 'm1', body: 'Please share the rota', createdAt: iso(30), author: { kind: 'staff', ...me } },
    { id: 'm2', body: 'Can you cover Friday?', createdAt: iso(5), author: { kind: 'staff', ...asha } },
  ],
  olderCursor: null, newerCursor: 'n1', canReply: true,
  ...overrides,
});

beforeEach(() => {
  query = '';
  replace.mockReset();
  toast.mockReset();
  Object.values(api).forEach((mock) => mock.mockReset());
  api.getInboxThreads.mockResolvedValue({
    threads: [summary(), summary({ id: 't2', subject: null, participants: [me, meera], unreadCount: 0, lastMessage: { body: 'Thanks', createdAt: iso(300), author: { kind: 'staff', ...me } }, lastMessageAt: iso(300) })],
    nextCursor: null,
  });
  api.getInboxThread.mockResolvedValue(detail());
  api.getInboxUnreadCount.mockResolvedValue({ unread: 2, messages: 2, reports: 0 });
  api.getInboxRecipients.mockResolvedValue([asha, vikram, meera]);
  api.markInboxThreadRead.mockResolvedValue({ lastReadAt: iso(0) });
});

describe('Inbox page', () => {
  it('lists conversations with the other people, subject, preview and an unread count', async () => {
    render(<InboxPage />);
    const list = await screen.findByRole('list', { name: 'Conversations' });
    const [unread, read] = within(list).getAllByRole('button');
    expect(unread).toHaveTextContent('Asha Rao');
    expect(unread).toHaveTextContent('Clinic rota');
    expect(unread).toHaveTextContent('Asha Rao: Can you cover Friday?');
    expect(within(unread).getByLabelText('2 unread')).toBeInTheDocument();
    expect(read).toHaveTextContent('Meera Iyer');
    expect(read).toHaveTextContent('You: Thanks');
    expect(within(read).queryByLabelText(/unread/)).toBeNull();
    expect(within(unread).getByText('Asha Rao', { selector: 'span.font-semibold' })).toBeInTheDocument();
  });

  it('opens a conversation from the address, marks it read, and aligns each message by who wrote it', async () => {
    query = 'thread=t1';
    api.getInboxThread.mockResolvedValue(detail({
      messages: [
        { id: 'm1', body: 'Please share the rota', createdAt: iso(30), author: { kind: 'staff', ...me } },
        { id: 'm2', body: 'Can you cover Friday?', createdAt: iso(5), author: { kind: 'staff', ...asha } },
        { id: 'm3', body: 'Fixed in the next release', createdAt: iso(1), author: { kind: 'developer', login: 'octocat' } },
      ],
    }));
    render(<InboxPage />);
    const messages = await screen.findByRole('list', { name: 'Messages' });
    expect(api.getInboxThread).toHaveBeenCalledWith('t1');
    expect(api.markInboxThreadRead).toHaveBeenCalledWith('t1');
    const [own, other, developer] = within(messages).getAllByRole('listitem');
    expect(own).toHaveClass('items-end');
    expect(own).toHaveTextContent('You');
    expect(other).toHaveClass('items-start');
    expect(other).toHaveTextContent('Asha Rao');
    expect(developer).toHaveTextContent('Developer (@octocat)');
    await waitFor(() => expect(within(screen.getByRole('list', { name: 'Conversations' })).queryAllByLabelText(/unread/)).toHaveLength(0));
  });

  it('shows a deploy notice as Claude rather than a developer, in the conversation and in the list', async () => {
    query = 'thread=t1';
    const fixed = 'The fix for your report is now live. Reload the app to get it.';
    api.getInboxThreads.mockResolvedValue({
      threads: [summary({ githubIssueNumber: 412, lastMessage: { body: fixed, createdAt: iso(1), author: { kind: 'claude', notice: 'fix-deployed' } } })],
      nextCursor: null,
    });
    api.getInboxThread.mockResolvedValue(detail({
      githubIssueNumber: 412,
      messages: [
        { id: 'm1', body: 'The printer jams', createdAt: iso(30), author: { kind: 'staff', ...me } },
        { id: 'm2', body: fixed, createdAt: iso(1), author: { kind: 'claude', notice: 'fix-deployed' } },
      ],
    }));
    render(<InboxPage />);
    const messages = await screen.findByRole('list', { name: 'Messages' });
    const notice = within(messages).getAllByRole('listitem')[1];
    expect(notice).toHaveClass('items-start');
    expect(notice).toHaveTextContent('Claude · fix deployed');
    expect(notice).toHaveTextContent(fixed);
    expect(notice).not.toHaveTextContent('Developer');
    const [row] = within(screen.getByRole('list', { name: 'Conversations' })).getAllByRole('button');
    expect(row).toHaveTextContent(`Claude · fix deployed: ${fixed}`);
  });

  describe('an announcement from Claude', () => {
    const ANNOUNCEMENT_NOTE = 'Announcement from Claude. Replies are off for announcements.';
    const text = 'You now have an Inbox. Open it from the bell in the top bar.';
    const claude = { kind: 'claude', notice: 'announcement' };
    const announcement = { subject: 'Your new Inbox', participants: [me], announcement: true };

    it('lists as From Claude with its subject, and previews the text under the Claude announcement label', async () => {
      api.getInboxThreads.mockResolvedValue({
        threads: [summary({ ...announcement, lastMessage: { body: text, createdAt: iso(1), author: claude } })],
        nextCursor: null,
      });
      render(<InboxPage />);
      const [row] = within(await screen.findByRole('list', { name: 'Conversations' })).getAllByRole('button');
      expect(row).toHaveTextContent('From Claude');
      expect(row).toHaveTextContent('Your new Inbox');
      expect(row).toHaveTextContent(`Claude · announcement: ${text}`);
      expect(row).not.toHaveTextContent('Only you');
    });

    it('shows the message as from Claude, titles the conversation by its subject and says replies are off instead of the no-reader line', async () => {
      query = 'thread=t1';
      api.getInboxThread.mockResolvedValue(
        detail({ ...announcement, canReply: false, messages: [{ id: 'm1', body: text, createdAt: iso(1), author: claude }] }),
      );
      render(<InboxPage />);
      const conversation = await screen.findByRole('region', { name: 'Conversation' });
      const [message] = within(within(conversation).getByRole('list', { name: 'Messages' })).getAllByRole('listitem');
      expect(message).toHaveClass('items-start');
      expect(message).toHaveTextContent('Claude · announcement');
      expect(message).toHaveTextContent(text);
      expect(message).not.toHaveTextContent('Developer');
      expect(within(conversation).getByRole('heading', { level: 2 })).toHaveTextContent('Your new Inbox');
      expect(within(conversation).getByText('From Claude', { selector: 'p' })).toBeInTheDocument();
      expect(within(conversation).getByText(ANNOUNCEMENT_NOTE)).toBeInTheDocument();
      expect(screen.queryByText(CANNOT_REPLY)).toBeNull();
      expect(screen.queryByRole('textbox', { name: 'Reply' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
    });

    it('falls back to From Claude as the title when the announcement has no subject', async () => {
      query = 'thread=t1';
      api.getInboxThread.mockResolvedValue(
        detail({ ...announcement, subject: null, canReply: false, messages: [{ id: 'm1', body: text, createdAt: iso(1), author: claude }] }),
      );
      render(<InboxPage />);
      const conversation = await screen.findByRole('region', { name: 'Conversation' });
      expect(within(conversation).getByRole('heading', { level: 2 })).toHaveTextContent('From Claude');
    });
  });

  describe('the conversation header', () => {
    const header = async () => {
      const conversation = await screen.findByRole('region', { name: 'Conversation' });
      return { conversation, title: within(conversation).getByRole('heading', { level: 2 }) };
    };

    it('names the GitHub issue once, in the badge, and lets a long report title wrap to two lines', async () => {
      query = 'thread=t1';
      const subject = 'The label printer keeps jamming after every bill';
      api.getInboxThread.mockResolvedValue(detail({ subject, githubIssueNumber: 93, participants: [me] }));
      render(<InboxPage />);
      const { conversation, title } = await header();
      expect(title).toHaveTextContent(subject);
      expect(title).toHaveClass('line-clamp-2');
      expect(title).not.toHaveClass('truncate');
      expect(within(conversation).getAllByText('GitHub issue #93')).toHaveLength(1);
      expect(title.nextElementSibling).toHaveTextContent('GitHub issue #93');
    });

    it('keeps the other people under the title of a conversation between colleagues', async () => {
      query = 'thread=t1';
      render(<InboxPage />);
      const { conversation, title } = await header();
      expect(title).toHaveTextContent('Clinic rota');
      expect(within(conversation).getByText('Asha Rao', { selector: 'p' })).toBeInTheDocument();
      expect(within(conversation).queryByText(/GitHub issue/)).toBeNull();
    });
  });

  it('sends a reply with Ctrl+Enter and keeps Enter for a new line', async () => {
    query = 'thread=t1';
    api.sendInboxMessage.mockResolvedValue({ id: 'm3', body: 'Yes\nI can', createdAt: iso(0), author: { kind: 'staff', ...me } });
    const user = userEvent.setup();
    render(<InboxPage />);
    const box = await screen.findByRole('textbox', { name: 'Reply' });
    await user.type(box, 'Yes{Enter}I can');
    expect(api.sendInboxMessage).not.toHaveBeenCalled();
    expect(box).toHaveValue('Yes\nI can');
    await user.keyboard('{Control>}{Enter}{/Control}');
    expect(api.sendInboxMessage).toHaveBeenCalledWith('t1', 'Yes\nI can');
    await act(async () => {});
    expect(box).toHaveValue('');
  });

  describe('a reply on a GitHub issue conversation', () => {
    const UNCONFIRMED_DELIVERY = 'Saved here. Delivery to GitHub is not confirmed.';
    const issueDetail = (messages: object[] = []) =>
      detail({
        githubIssueNumber: 412,
        messages: [{ id: 'm1', body: 'The printer jams', createdAt: iso(30), author: { kind: 'staff', ...me } }, ...messages],
      });
    const reply = { id: 'm2', body: 'Thanks', createdAt: iso(0), author: { kind: 'staff', ...me } };
    const sendThanks = async (forwardedToGithub: boolean | undefined) => {
      query = 'thread=t1';
      api.getInboxThread.mockResolvedValue(issueDetail());
      api.sendInboxMessage.mockResolvedValue({ ...reply, ...(forwardedToGithub === undefined ? {} : { forwardedToGithub }) });
      const user = userEvent.setup();
      render(<InboxPage />);
      await user.type(await screen.findByRole('textbox', { name: 'Reply' }), 'Thanks');
      await user.click(screen.getByRole('button', { name: 'Send' }));
      const messages = await screen.findByRole('list', { name: 'Messages' });
      await waitFor(() => expect(within(messages).getAllByRole('listitem')).toHaveLength(2));
      return within(messages).getAllByRole('listitem')[1];
    };

    it('says above the reply box that replies are public on GitHub, and keeps saying it after a send', async () => {
      query = 'thread=t1';
      api.getInboxThread.mockResolvedValue(issueDetail());
      api.sendInboxMessage.mockResolvedValue({ ...reply, forwardedToGithub: true });
      const user = userEvent.setup();
      render(<InboxPage />);
      const box = await screen.findByRole('textbox', { name: 'Reply' });
      expect(screen.getByText(PUBLIC_NOTE)).toBeInTheDocument();
      expect(box).toHaveAccessibleDescription(PUBLIC_NOTE);
      await user.type(box, 'Thanks');
      await user.click(screen.getByRole('button', { name: 'Send' }));
      await waitFor(() => expect(api.sendInboxMessage).toHaveBeenCalledWith('t1', 'Thanks'));
      expect(screen.getByText(PUBLIC_NOTE)).toBeInTheDocument();
    });

    it('warns under the reply when delivery to GitHub is not confirmed', async () => {
      const sent = await sendThanks(false);
      expect(sent).toHaveTextContent('Thanks');
      expect(within(sent).getByRole('alert')).toHaveTextContent(UNCONFIRMED_DELIVERY);
    });

    it('shows the delivery warning from a reopened thread without sending again', async () => {
      query = 'thread=t1';
      api.getInboxThread.mockResolvedValue(issueDetail([{ ...reply, forwardedToGithub: false }]));
      render(<InboxPage />);

      const warning = await screen.findByRole('alert');
      expect(warning).toHaveTextContent(UNCONFIRMED_DELIVERY);
      expect(warning.closest('li')).toHaveTextContent('Thanks');
      expect(api.sendInboxMessage).not.toHaveBeenCalled();
    });

    it.each([[true], [undefined]])('shows no warning when forwarding reports %s', async (forwarded) => {
      const sent = await sendThanks(forwarded);
      expect(sent).toHaveTextContent('Thanks');
      expect(screen.queryByText(UNCONFIRMED_DELIVERY)).toBeNull();
    });
  });

  it('adds no public-reply note to a conversation between colleagues', async () => {
    query = 'thread=t1';
    render(<InboxPage />);
    const box = await screen.findByRole('textbox', { name: 'Reply' });
    expect(screen.queryByText(PUBLIC_NOTE)).toBeNull();
    expect(screen.queryByText(/anyone can read them/)).toBeNull();
    expect(box).not.toHaveAttribute('aria-describedby');
  });

  describe('a conversation no one else can read', () => {
    it('keeps the history, drops the reply box and says why', async () => {
      query = 'thread=t1';
      api.getInboxThread.mockResolvedValue(detail({ canReply: false }));
      render(<InboxPage />);
      const messages = await screen.findByRole('list', { name: 'Messages' });
      expect(within(messages).getAllByRole('listitem')).toHaveLength(2);
      expect(screen.getByText(CANNOT_REPLY)).toBeInTheDocument();
      expect(screen.queryByRole('textbox', { name: 'Reply' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
    });

    it('shows the same line instead of an error when a send is refused with 409', async () => {
      query = 'thread=t1';
      api.sendInboxMessage.mockRejectedValue(
        Object.assign(new Error('No one else in this conversation can read it'), { status: 409 }),
      );
      const user = userEvent.setup();
      render(<InboxPage />);
      await user.type(await screen.findByRole('textbox', { name: 'Reply' }), 'Hello');
      await user.click(screen.getByRole('button', { name: 'Send' }));
      expect(await screen.findByText(CANNOT_REPLY)).toBeInTheDocument();
      expect(screen.queryByRole('textbox', { name: 'Reply' })).toBeNull();
      expect(toast).not.toHaveBeenCalled();
      expect(within(screen.getByRole('list', { name: 'Messages' })).getAllByRole('listitem')).toHaveLength(2);
    });
  });

  it('keeps the reply and says so when sending fails', async () => {
    query = 'thread=t1';
    api.sendInboxMessage.mockRejectedValue(Object.assign(new Error('Conversation not found'), { status: 404 }));
    const user = userEvent.setup();
    render(<InboxPage />);
    const box = await screen.findByRole('textbox', { name: 'Reply' });
    await user.type(box, 'Hello');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Message not sent', variant: 'destructive' }));
    expect(box).toHaveValue('Hello');
  });

  it('tells someone outside a conversation it is not available instead of showing it', async () => {
    query = 'thread=nope';
    api.getInboxThread.mockRejectedValue(Object.assign(new Error('Not found'), { status: 404 }));
    render(<InboxPage />);
    expect(await screen.findByText('This conversation is not available')).toBeInTheDocument();
    expect(api.markInboxThreadRead).not.toHaveBeenCalled();
  });

  it('writes to a whole role at once from the compose form and opens the new conversation', async () => {
    api.createInboxThread.mockResolvedValue(detail({ id: 'new1' }));
    const user = userEvent.setup();
    render(<InboxPage />);
    await user.click(await screen.findByRole('button', { name: 'New message' }));
    const form = await screen.findByRole('form', { name: 'New message' });
    const doctors = await within(form).findByRole('button', { name: 'Select all doctors (2)' });
    await user.click(doctors);
    expect(doctors).toHaveAttribute('aria-pressed', 'true');
    expect(within(form).getByRole('checkbox', { name: /Asha Rao/ })).toBeChecked();
    expect(within(form).getByRole('checkbox', { name: /Vikram Shah/ })).toBeChecked();
    expect(within(form).getByRole('checkbox', { name: /Meera Iyer/ })).not.toBeChecked();
    await user.click(within(form).getByRole('checkbox', { name: /Meera Iyer/ }));
    await user.type(within(form).getByLabelText('Subject (optional)'), ' Holiday cover ');
    await user.type(within(form).getByLabelText('Message'), 'Who is free on Friday?');
    await user.click(within(form).getByRole('button', { name: 'Send' }));
    expect(api.createInboxThread).toHaveBeenCalledWith({
      recipientIds: ['u-asha', 'u-vik', 'u-meera'], subject: 'Holiday cover', body: 'Who is free on Friday?',
    });
    expect(replace).toHaveBeenLastCalledWith('/dashboard/inbox?thread=new1', { scroll: false });
  });

  it('narrows the staff list by search and will not send without a recipient', async () => {
    const user = userEvent.setup();
    render(<InboxPage />);
    await user.click(await screen.findByRole('button', { name: 'New message' }));
    const form = await screen.findByRole('form', { name: 'New message' });
    await user.type(await within(form).findByRole('textbox', { name: 'Search staff' }), 'nurse');
    expect(within(form).getAllByRole('checkbox')).toHaveLength(1);
    await user.type(within(form).getByLabelText('Message'), 'Hello');
    expect(within(form).getByRole('button', { name: 'Send' })).toBeDisabled();
    await user.click(within(form).getByRole('checkbox', { name: /Meera Iyer/ }));
    expect(within(form).getByRole('button', { name: 'Send' })).toBeEnabled();
  });
});

describe('Inbox paging', () => {
  const poll = () => act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  const rows = () => within(screen.getByRole('list', { name: 'Conversations' })).getAllByRole('button').map((row) => row.textContent ?? '');
  const subjects = () => rows().map((row) => row.match(/Rota|Cover|Stock|Fresh/)?.[0]);
  const bodies = () => within(screen.getByRole('list', { name: 'Messages' })).getAllByRole('listitem').map((item) => item.querySelector('p')?.textContent);
  const message = (id: string, body: string, minutesAgo: number, author: object = { kind: 'staff', ...asha }) => ({ id, body, createdAt: iso(minutesAgo), author });
  const thread = (id: string, subject: string, body: string, minutesAgo: number) =>
    summary({ id, subject, unreadCount: 0, lastMessageAt: iso(minutesAgo), lastMessage: { body, createdAt: iso(minutesAgo), author: { kind: 'staff', ...asha } } });

  describe('the conversation list', () => {
    const rota = thread('t1', 'Rota', 'Hello', 10);
    const cover = thread('t2', 'Cover', 'Hi', 20);
    const stock = thread('t3', 'Stock', 'Ok', 30);
    let firstPage: object;

    beforeEach(() => {
      firstPage = { threads: [rota, cover], nextCursor: 'c1' };
      api.getInboxThreads.mockImplementation(async (params?: { cursor?: string }) =>
        params?.cursor === 'c1' ? { threads: [stock], nextCursor: null } : firstPage,
      );
    });

    it('adds the next page on request and drops the button once nothing older is left', async () => {
      const user = userEvent.setup();
      render(<InboxPage />);
      await user.click(await screen.findByRole('button', { name: 'Load more conversations' }));
      await waitFor(() => expect(rows()).toHaveLength(3));
      expect(api.getInboxThreads).toHaveBeenLastCalledWith({ kind: 'messages', cursor: 'c1' });
      expect(subjects()).toEqual(['Rota', 'Cover', 'Stock']);
      expect(screen.queryByRole('button', { name: 'Load more conversations' })).toBeNull();
    });

    it('loads the next page by itself when the end of the list comes into view', async () => {
      let intersect: (() => void) | undefined;
      class FakeObserver {
        constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
          intersect = () => callback([{ isIntersecting: true }]);
        }
        observe() {}
        disconnect() {}
      }
      (global as { IntersectionObserver?: unknown }).IntersectionObserver = FakeObserver;
      try {
        render(<InboxPage />);
        await screen.findByRole('button', { name: 'Load more conversations' });
        await act(async () => intersect?.());
        await waitFor(() => expect(rows()).toHaveLength(3));
      } finally {
        delete (global as { IntersectionObserver?: unknown }).IntersectionObserver;
      }
    });

    it('merges a polled first page without repeating a conversation, moving the updated one up and keeping the older pages', async () => {
      const user = userEvent.setup();
      render(<InboxPage />);
      await user.click(await screen.findByRole('button', { name: 'Load more conversations' }));
      await waitFor(() => expect(rows()).toHaveLength(3));

      firstPage = { threads: [thread('t2', 'Cover', 'Brand new reply', 1), rota], nextCursor: 'c9' };
      await poll();
      await waitFor(() => expect(rows()[0]).toContain('Brand new reply'));
      expect(subjects()).toEqual(['Cover', 'Rota', 'Stock']);
      expect(screen.queryByRole('button', { name: 'Load more conversations' })).toBeNull();
    });

    it('shows a conversation that started after the list was loaded, above the rest', async () => {
      render(<InboxPage />);
      await screen.findByRole('list', { name: 'Conversations' });
      firstPage = { threads: [thread('t9', 'Fresh', 'Just now', 0), rota, cover], nextCursor: 'c1' };
      await poll();
      await waitFor(() => expect(rows()).toHaveLength(4));
      expect(subjects()).toEqual(['Fresh', 'Rota', 'Cover', undefined]);
    });
  });

  describe('an open conversation', () => {
    const newest = [message('m3', 'Third', 20), message('m4', 'Fourth', 10)];
    const opened = (overrides: object = {}) => detail({ messages: newest, olderCursor: 'o1', newerCursor: 'n1', ...overrides });
    const scroller = () => screen.getByRole('list', { name: 'Messages' }).parentElement as HTMLElement;
    const geometry = (node: HTMLElement, client: number, height: number) => {
      const state = { top: 0, height };
      Object.defineProperty(node, 'scrollHeight', { configurable: true, get: () => state.height });
      Object.defineProperty(node, 'clientHeight', { configurable: true, get: () => client });
      Object.defineProperty(node, 'scrollTop', { configurable: true, get: () => state.top, set: (value: number) => { state.top = value; } });
      return state;
    };

    beforeEach(() => {
      query = 'thread=t1';
      api.getInboxThread.mockResolvedValue(opened());
    });

    it('loads earlier messages above the ones on screen, in order, and then hides the button', async () => {
      api.getInboxMessagesBefore.mockResolvedValue({ messages: [message('m1', 'First', 40), message('m2', 'Second', 30)], olderCursor: null });
      const user = userEvent.setup();
      render(<InboxPage />);
      await screen.findByRole('list', { name: 'Messages' });
      expect(bodies()).toEqual(['Third', 'Fourth']);
      await user.click(screen.getByRole('button', { name: 'Load earlier messages' }));
      await waitFor(() => expect(bodies()).toEqual(['First', 'Second', 'Third', 'Fourth']));
      expect(api.getInboxMessagesBefore).toHaveBeenCalledWith('t1', 'o1');
      expect(screen.queryByRole('button', { name: 'Load earlier messages' })).toBeNull();
    });

    it('offers no earlier messages when the conversation is already whole', async () => {
      api.getInboxThread.mockResolvedValue(opened({ olderCursor: null }));
      render(<InboxPage />);
      await screen.findByRole('list', { name: 'Messages' });
      expect(screen.queryByRole('button', { name: 'Load earlier messages' })).toBeNull();
    });

    it('keeps the reader at the same message when earlier ones are added above', async () => {
      const user = userEvent.setup();
      render(<InboxPage />);
      await screen.findByRole('list', { name: 'Messages' });
      const view = geometry(scroller(), 300, 1000);
      fireEvent.scroll(scroller());
      api.getInboxMessagesBefore.mockImplementation(async () => {
        view.height = 1800;
        return { messages: [message('m1', 'First', 40), message('m2', 'Second', 30)], olderCursor: null };
      });
      await user.click(screen.getByRole('button', { name: 'Load earlier messages' }));
      await waitFor(() => expect(bodies()).toHaveLength(4));
      expect(view.top).toBe(800);
    });

    it('asks only for what is newer than the last message it has, and adds it once', async () => {
      api.getInboxMessagesAfter
        .mockResolvedValueOnce({ messages: [message('m5', 'Fifth', 2)], newerCursor: 'n2', hasMore: true })
        .mockResolvedValueOnce({ messages: [message('m5', 'Fifth', 2), message('m6', 'Sixth', 1)], newerCursor: 'n3', hasMore: false });
      render(<InboxPage />);
      await screen.findByRole('list', { name: 'Messages' });
      await poll();
      await waitFor(() => expect(bodies()).toEqual(['Third', 'Fourth', 'Fifth', 'Sixth']));
      expect(api.getInboxMessagesAfter.mock.calls).toEqual([['t1', 'n1'], ['t1', 'n2']]);
      expect(api.getInboxThread).toHaveBeenCalledTimes(1);
      expect(api.markInboxThreadRead).toHaveBeenCalledTimes(2);
    });

    it('shows each message once when polls overlap, and places one that committed late by when it was written', async () => {
      const fifth = message('m5', 'Fifth', 2);
      api.getInboxMessagesAfter
        .mockResolvedValueOnce({ messages: [fifth], newerCursor: 'n2', hasMore: false })
        .mockResolvedValue({ messages: [message('m45', 'Late', 5), fifth], newerCursor: 'n2', hasMore: false });
      render(<InboxPage />);
      await screen.findByRole('list', { name: 'Messages' });
      await poll();
      await waitFor(() => expect(bodies()).toEqual(['Third', 'Fourth', 'Fifth']));
      await poll();
      await waitFor(() => expect(bodies()).toEqual(['Third', 'Fourth', 'Late', 'Fifth']));
      await poll();
      await waitFor(() => expect(api.getInboxMessagesAfter).toHaveBeenCalledTimes(3));
      expect(bodies()).toEqual(['Third', 'Fourth', 'Late', 'Fifth']);
      expect(api.getInboxMessagesAfter.mock.calls).toEqual([['t1', 'n1'], ['t1', 'n2'], ['t1', 'n2']]);
    });

    it('opens a conversation that failed to load as soon as a poll can reach it', async () => {
      api.getInboxThread.mockRejectedValueOnce(new Error('offline'));
      render(<InboxPage />);
      expect(await screen.findByText('Could not load this conversation')).toBeInTheDocument();
      await poll();
      expect(await screen.findByRole('list', { name: 'Messages' })).toBeInTheDocument();
      expect(bodies()).toEqual(['Third', 'Fourth']);
    });

    it('adds a sent reply without fetching the conversation again', async () => {
      api.sendInboxMessage.mockResolvedValue(message('m9', 'On it', 0, { kind: 'staff', ...me }));
      const user = userEvent.setup();
      render(<InboxPage />);
      await user.type(await screen.findByRole('textbox', { name: 'Reply' }), 'On it');
      await user.click(screen.getByRole('button', { name: 'Send' }));
      await waitFor(() => expect(bodies()).toEqual(['Third', 'Fourth', 'On it']));
      expect(api.getInboxThread).toHaveBeenCalledTimes(1);
      expect(api.getInboxMessagesAfter).not.toHaveBeenCalled();
    });

    it('leaves a reader who has scrolled up where they are and offers New messages to jump down', async () => {
      api.getInboxMessagesAfter.mockResolvedValue({ messages: [message('m5', 'Fifth', 1)], newerCursor: 'n2', hasMore: false });
      const user = userEvent.setup();
      render(<InboxPage />);
      await screen.findByRole('list', { name: 'Messages' });
      const view = geometry(scroller(), 300, 1000);
      fireEvent.scroll(scroller());
      view.height = 1100;
      await poll();
      const pill = await screen.findByRole('button', { name: 'New messages' });
      expect(view.top).toBe(0);
      await user.click(pill);
      expect(view.top).toBe(1100);
      expect(screen.queryByRole('button', { name: 'New messages' })).toBeNull();
    });

    it('keeps a reader who is at the bottom pinned to it as messages arrive', async () => {
      api.getInboxMessagesAfter.mockResolvedValue({ messages: [message('m5', 'Fifth', 1)], newerCursor: 'n2', hasMore: false });
      render(<InboxPage />);
      await screen.findByRole('list', { name: 'Messages' });
      const view = geometry(scroller(), 300, 1000);
      view.top = 650;
      fireEvent.scroll(scroller());
      view.height = 1100;
      await poll();
      await waitFor(() => expect(bodies()).toHaveLength(3));
      expect(view.top).toBe(1100);
      expect(screen.queryByRole('button', { name: 'New messages' })).toBeNull();
    });
  });
});

describe('Inbox tabs', () => {
  const chat = summary({ id: 't1', subject: 'Rota', unreadCount: 0 });
  const report = summary({
    id: 'r1',
    subject: 'Printer jams',
    githubIssueNumber: 93,
    participants: [me],
    unreadCount: 1,
    lastMessage: { body: 'Looking into it', createdAt: iso(2), author: { kind: 'developer', login: 'octocat' } },
  });
  const poll = () => act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  const tab = (name: string) => screen.getByRole('tab', { name: new RegExp(`^${name}`) });
  const rows = () => within(screen.getByRole('list', { name: 'Conversations' })).getAllByRole('button').map((row) => row.textContent ?? '');
  const kindsAsked = () => api.getInboxThreads.mock.calls.map(([params]) => params?.kind);

  beforeEach(() => {
    replace.mockImplementation(navigate);
    api.getInboxThreads.mockImplementation(async ({ kind }: { kind?: string } = {}) => ({ threads: [kind === 'reports' ? report : chat], nextCursor: null }));
    api.getInboxUnreadCount.mockResolvedValue({ unread: 3, messages: 2, reports: 1 });
  });
  afterEach(() => replace.mockReset());

  it('offers Messages and My reports, each with its own unread count', async () => {
    render(<InboxPage />);
    expect(screen.getByRole('tablist', { name: 'Inbox sections' })).toBeInTheDocument();
    expect(tab('Messages')).toHaveAttribute('aria-selected', 'true');
    expect(tab('My reports')).toHaveAttribute('aria-selected', 'false');
    await waitFor(() => expect(within(tab('Messages')).getByLabelText('2 unread')).toHaveTextContent('2'));
    expect(within(tab('My reports')).getByLabelText('1 unread')).toHaveTextContent('1');
  });

  it('shows no count on a tab with nothing unread, and 99+ for a long backlog', async () => {
    api.getInboxUnreadCount.mockResolvedValue({ unread: 150, messages: 0, reports: 150 });
    render(<InboxPage />);
    await waitFor(() => expect(within(tab('My reports')).getByLabelText('150 unread')).toHaveTextContent('99+'));
    expect(within(tab('Messages')).queryByLabelText(/unread/)).toBeNull();
  });

  it('lists only conversations on Messages and only reports on My reports, and keeps the choice in the address', async () => {
    const user = userEvent.setup();
    render(<InboxPage />);
    await screen.findByRole('list', { name: 'Conversations' });
    expect(rows()).toEqual([expect.stringContaining('Rota')]);

    await user.click(tab('My reports'));
    expect(replace).toHaveBeenLastCalledWith('/dashboard/inbox?tab=reports', { scroll: false });
    await waitFor(() => expect(tab('My reports')).toHaveAttribute('aria-selected', 'true'));
    await waitFor(() => expect(rows()).toEqual([expect.stringContaining('Printer jams')]));
    expect(screen.queryByText('Rota')).toBeNull();

    await user.click(tab('Messages'));
    expect(replace).toHaveBeenLastCalledWith('/dashboard/inbox', { scroll: false });
    await waitFor(() => expect(rows()).toEqual([expect.stringContaining('Rota')]));
  });

  it('opens on My reports when the address says tab=reports, without asking for conversations', async () => {
    query = 'tab=reports';
    render(<InboxPage />);
    expect(tab('My reports')).toHaveAttribute('aria-selected', 'true');
    await waitFor(() => expect(rows()).toEqual([expect.stringContaining('Printer jams')]));
    expect(kindsAsked()).toEqual(['reports']);
  });

  it('falls back to Messages for a tab it does not know', async () => {
    query = 'tab=drafts';
    render(<InboxPage />);
    expect(tab('Messages')).toHaveAttribute('aria-selected', 'true');
    await screen.findByRole('list', { name: 'Conversations' });
  });

  it('offers New message on Messages only', async () => {
    const user = userEvent.setup();
    render(<InboxPage />);
    expect(screen.getByRole('button', { name: 'New message' })).toBeInTheDocument();
    await user.click(tab('My reports'));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'New message' })).toBeNull());
    await user.click(tab('Messages'));
    expect(await screen.findByRole('button', { name: 'New message' })).toBeInTheDocument();
  });

  it('moves to the tab of a conversation opened from the address', async () => {
    query = 'thread=r1';
    api.getInboxThread.mockResolvedValue(detail({ id: 'r1', subject: report.subject, githubIssueNumber: 93, participants: [me] }));
    render(<InboxPage />);
    await screen.findByRole('list', { name: 'Messages' });
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/dashboard/inbox?tab=reports&thread=r1', { scroll: false }));
    await waitFor(() => expect(tab('My reports')).toHaveAttribute('aria-selected', 'true'));
    await waitFor(() => expect(rows()).toEqual([expect.stringContaining('Printer jams')]));
    expect(screen.getByRole('list', { name: 'Messages' })).toBeInTheDocument();
  });

  it('keeps a colleague conversation opened from the address on Messages', async () => {
    query = 'thread=t1';
    render(<InboxPage />);
    await screen.findByRole('list', { name: 'Messages' });
    expect(replace).not.toHaveBeenCalled();
    expect(tab('Messages')).toHaveAttribute('aria-selected', 'true');
  });

  it('shows a report as its title, then the GitHub issue, then the latest message', async () => {
    query = 'tab=reports';
    render(<InboxPage />);
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(rows()[0]).toMatch(/^Printer jams.*GitHub issue #93.*Looking into it/);
    expect(rows()[0].match(/GitHub issue #93/g)).toHaveLength(1);
  });

  it('says what reports are when there are none yet', async () => {
    query = 'tab=reports';
    api.getInboxThreads.mockResolvedValue({ threads: [], nextCursor: null });
    render(<InboxPage />);
    expect(await screen.findByText('Problems you report with Report a problem appear here, with replies from the developer.')).toBeInTheDocument();
    expect(screen.queryByText('Start a conversation with a colleague using New message.')).toBeNull();
  });

  it('keeps a separate list and page cursor for each tab', async () => {
    const olderReport = summary({ id: 'r0', subject: 'Scanner', githubIssueNumber: 80, participants: [me], unreadCount: 0 });
    api.getInboxThreads.mockImplementation(async ({ kind, cursor }: { kind?: string; cursor?: string } = {}) =>
      kind === 'reports'
        ? { threads: [cursor ? olderReport : report], nextCursor: cursor ? null : 'rc1' }
        : { threads: [chat], nextCursor: null },
    );
    const user = userEvent.setup();
    render(<InboxPage />);
    await screen.findByRole('list', { name: 'Conversations' });
    await user.click(tab('My reports'));
    await user.click(await screen.findByRole('button', { name: 'Load more conversations' }));
    await waitFor(() => expect(rows()).toEqual([expect.stringContaining('Printer jams'), expect.stringContaining('Scanner')]));
    expect(api.getInboxThreads).toHaveBeenLastCalledWith({ kind: 'reports', cursor: 'rc1' });

    await user.click(tab('Messages'));
    await waitFor(() => expect(rows()).toEqual([expect.stringContaining('Rota')]));
    await user.click(tab('My reports'));
    await waitFor(() => expect(rows()).toEqual([expect.stringContaining('Printer jams'), expect.stringContaining('Scanner')]));
  });

  it('refreshes the first page of the open tab and the counts when polling, and nothing of the other tab', async () => {
    query = 'tab=reports';
    render(<InboxPage />);
    await waitFor(() => expect(rows()).toHaveLength(1));
    api.getInboxThreads.mockClear();
    api.getInboxUnreadCount.mockClear();
    api.getInboxUnreadCount.mockResolvedValue({ unread: 5, messages: 4, reports: 1 });

    await poll();
    await waitFor(() => expect(within(tab('Messages')).getByLabelText('4 unread')).toBeInTheDocument());
    expect(kindsAsked()).toEqual(['reports']);
    expect(api.getInboxUnreadCount).toHaveBeenCalledTimes(1);
  });

  it('updates the counts when a conversation is read', async () => {
    query = 'thread=t1';
    render(<InboxPage />);
    await screen.findByRole('list', { name: 'Messages' });
    await waitFor(() => expect(api.markInboxThreadRead).toHaveBeenCalledWith('t1'));
    api.getInboxUnreadCount.mockResolvedValue({ unread: 1, messages: 0, reports: 1 });
    await poll();
    await waitFor(() => expect(within(tab('Messages')).queryByLabelText(/unread/)).toBeNull());
    expect(within(tab('My reports')).getByLabelText('1 unread')).toBeInTheDocument();
  });
});
