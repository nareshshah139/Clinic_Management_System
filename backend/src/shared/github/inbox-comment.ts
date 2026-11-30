export const INBOX_COMMENT_MARKER = '<!-- linae-inbox -->';

const ROLE_LABELS: Readonly<Record<string, string>> = {
  OWNER: 'owner',
  ADMIN: 'admin',
  MANAGER: 'manager',
  DOCTOR: 'doctor',
  NURSE: 'nurse',
  RECEPTION: 'receptionist',
  PHARMACIST: 'pharmacist',
  ACCOUNTANT: 'accountant',
};

export function inboxReplyComment(
  author: { role: string | null },
  body: string,
): string {
  const label = ROLE_LABELS[author.role ?? ''] ?? 'staff member';
  const article = /^[aeiou]/.test(label) ? 'An' : 'A';
  return `${INBOX_COMMENT_MARKER}\n${article} **${label}** replied in the app:\n\n${body}`;
}
