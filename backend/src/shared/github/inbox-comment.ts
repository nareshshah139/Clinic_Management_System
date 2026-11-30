export const INBOX_COMMENT_MARKER = '<!-- linae-inbox -->';

export function inboxReplyComment(
  author: { firstName: string; lastName: string; role: string },
  body: string,
): string {
  return `${INBOX_COMMENT_MARKER}\n**${author.firstName} ${author.lastName}** (${author.role}) replied in the app:\n\n${body}`;
}
