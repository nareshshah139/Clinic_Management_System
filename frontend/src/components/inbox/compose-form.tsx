'use client';

import { useMemo, useState, type FormEvent } from 'react';
import { ArrowLeft } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { INBOX_LIMITS, groupByRole, staffName, type InboxStaff } from '@/lib/inbox';
import { enumLabel } from '@/lib/labels';

type ComposeFormProps = {
  recipients: InboxStaff[] | null;
  sending: boolean;
  onCancel: () => void;
  onSubmit: (input: { recipientIds: string[]; subject?: string; body: string }) => Promise<void>;
};

export function ComposeForm({ recipients, sending, onCancel, onSubmit }: ComposeFormProps) {
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [query, setQuery] = useState('');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const groups = useMemo(() => groupByRole(recipients ?? []), [recipients]);
  const needle = query.trim().toLowerCase();
  const visible = (recipients ?? []).filter(
    (person) => !needle || `${staffName(person)} ${enumLabel('role', person.role)}`.toLowerCase().includes(needle),
  );
  const tooMany = selected.size > INBOX_LIMITS.recipients;
  const ready = selected.size > 0 && !tooMany && body.trim().length > 0;

  const toggle = (ids: string[], on: boolean) =>
    setSelected((current) => {
      const next = new Set(current);
      ids.forEach((id) => (on ? next.add(id) : next.delete(id)));
      return next;
    });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!ready || sending) return;
    void onSubmit({ recipientIds: [...selected], subject: subject.trim() || undefined, body: body.trim() });
  };

  return (
    <form onSubmit={submit} aria-label="New message" className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex items-center gap-2 border-b border-border px-3 py-2 md:px-4">
        <Button type="button" variant="ghost" size="icon" className="md:hidden" aria-label="Back to inbox" onClick={onCancel}>
          <ArrowLeft className="h-5 w-5" />
        </Button>
        <h2 className="text-sm font-semibold text-foreground">New message</h2>
      </div>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3 md:p-4">
        <fieldset className="min-w-0 space-y-2">
          <legend className="text-sm font-medium text-foreground">To</legend>
          {recipients === null ? (
            <p role="status" className="text-sm text-muted-foreground">Loading staff…</p>
          ) : recipients.length === 0 ? (
            <p className="text-sm text-muted-foreground">There is no other active staff member in your branch to message.</p>
          ) : (
            <>
              <div className="flex flex-wrap gap-2">
                {groups.map((group) => {
                  const ids = group.members.map((member) => member.id);
                  const all = ids.every((id) => selected.has(id));
                  return (
                    <Button
                      key={group.role}
                      type="button"
                      size="sm"
                      variant={all ? 'default' : 'outline'}
                      aria-pressed={all}
                      onClick={() => toggle(ids, !all)}
                    >
                      Select all {group.label.toLowerCase()}s ({ids.length})
                    </Button>
                  );
                })}
              </div>
              <Input
                aria-label="Search staff"
                placeholder="Search by name or role"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
              <ul aria-label="Staff" className="max-h-56 divide-y divide-border overflow-y-auto rounded-md border border-border">
                {visible.map((person) => (
                  <li key={person.id}>
                    <label htmlFor={`inbox-to-${person.id}`} className="flex min-h-11 cursor-pointer items-center gap-3 px-3 py-2 hover:bg-accent-soft md:min-h-9">
                      <Checkbox
                        id={`inbox-to-${person.id}`}
                        checked={selected.has(person.id)}
                        onCheckedChange={(checked: boolean) => toggle([person.id], checked === true)}
                      />
                      <span className="min-w-0 flex-1 truncate text-sm">{staffName(person)}</span>
                      <span className="shrink-0 text-xs text-muted-foreground">{enumLabel('role', person.role)}</span>
                    </label>
                  </li>
                ))}
                {visible.length === 0 && <li className="px-3 py-3 text-sm text-muted-foreground">No staff match your search.</li>}
              </ul>
              <p className={tooMany ? 'text-xs text-destructive-text' : 'text-xs text-muted-foreground'} role="status">
                {tooMany
                  ? `Choose at most ${INBOX_LIMITS.recipients} people (${selected.size} chosen).`
                  : `${selected.size} selected`}
              </p>
            </>
          )}
        </fieldset>
        <div className="space-y-1.5">
          <Label htmlFor="inbox-subject">Subject (optional)</Label>
          <Input id="inbox-subject" value={subject} maxLength={INBOX_LIMITS.subject} onChange={(event) => setSubject(event.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="inbox-body">Message</Label>
          <Textarea
            id="inbox-body"
            value={body}
            maxLength={INBOX_LIMITS.body}
            className="min-h-28"
            onChange={(event) => setBody(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) {
                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              }
            }}
          />
        </div>
      </div>
      <div className="flex justify-end gap-2 border-t border-border p-3">
        <Button type="button" variant="outline" className="max-md:hidden" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={!ready || sending}>
          Send
        </Button>
      </div>
    </form>
  );
}
