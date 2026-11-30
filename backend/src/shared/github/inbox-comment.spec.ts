import { INBOX_COMMENT_MARKER, inboxReplyComment } from './inbox-comment';

describe('inboxReplyComment', () => {
  it.each([
    ['RECEPTION', 'A **receptionist**'],
    ['DOCTOR', 'A **doctor**'],
    ['ADMIN', 'An **admin**'],
    ['ACCOUNTANT', 'An **accountant**'],
    ['SOMETHING_NEW', 'A **staff member**'],
    [null, 'A **staff member**'],
  ])('names a %s by role only', (role, who) => {
    const staff = { firstName: 'Asha', lastName: 'Rao', role };
    const comment = inboxReplyComment(staff, 'Thanks');
    expect(comment).toBe(
      `${INBOX_COMMENT_MARKER}\n${who} replied in the app:\n\nThanks`,
    );
    expect(comment).not.toMatch(/Asha|Rao/);
  });
});
