'use client';


import { EmptyState } from '@/components/ui/empty-state';
import { LoadingSkeleton } from '@/components/ui/skeleton';
import { Spinner } from '@/components/ui/spinner';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { apiClient } from '@/lib/api';
import type { User } from '@/lib/types';
import { Plus, Edit, Trash2, Settings, KeyRound, Clock, MessageSquare, MoreHorizontal } from 'lucide-react';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { PageHeader } from '@/components/ui/page-header';
import { QuickGuide } from '@/components/common/QuickGuide';
import { useConfirm } from '@/components/ui/confirm-dialog';
import { enumLabel, humanizeEnum } from '@/lib/labels';
import { getErrorMessage } from '@/lib/utils';
import { sanitizeTemplateHtml, templateHtmlToText } from '@/lib/sanitize-template-html';
import { Switch } from '@/components/ui/switch';
import React, { useRef } from 'react';
import { useToast } from '@/hooks/use-toast';
import { BranchHolidaySettings, DoctorAvailabilitySettings } from '@/components/users/DoctorAvailabilitySettings';
import { ResetCodeDialog } from '@/components/users/ResetCodeDialog';
import { useDashboardUser } from '@/components/layout/dashboard-user-context';
import { canManageRole } from '@/lib/role-capabilities';

import {
  parseMetadataObject,
  parseWhatsAppSettings,
  validateWhatsAppTemplateChoice,
} from '@/lib/whatsapp-settings';

type UserForm = { id?: string; firstName: string; lastName: string; email: string; phone: string; role: string; status: string; password?: string };
const EMPTY_FORM: UserForm = { firstName: '', lastName: '', email: '', phone: '', role: 'RECEPTION', status: 'ACTIVE' };
const ASSIGNABLE_ROLES = ['OWNER', 'ADMIN', 'MANAGER', 'DOCTOR', 'NURSE', 'RECEPTION', 'PHARMACIST', 'ACCOUNTANT', 'LAB_TECH'];
const USER_ADMIN_ROLES = ['OWNER', 'ADMIN'];
// The API serves at most 100 permissions per page.
const PERMISSIONS_PAGE_SIZE = 100;

// Ticking inventory:* also ticks the listed permissions under it; the server refuses any left unticked.
const coveredBy = (permission: string, listed: string[]) =>
  permission.endsWith(':*') ? listed.filter((name) => name.startsWith(permission.slice(0, -1))) : [];

export default function UsersManagement() {
  const { toast } = useToast();
  const { user: signedInUser } = useDashboardUser();
  const canWrite = USER_ADMIN_ROLES.includes(String(signedInUser?.role));
  const assignableRoles = ASSIGNABLE_ROLES.filter((role) => canManageRole(signedInUser?.role, role));
  const roleOptions = (current: string) => (!current || assignableRoles.includes(current) ? assignableRoles : [current, ...assignableRoles]);
  const outranked = (u: User) => !canManageRole(signedInUser?.role, String(u.role));
  const [confirm, confirmDialog] = useConfirm();
  const [formError, setFormError] = useState<string | null>(null);
  const [resetUser, setResetUser] = useState<User | null>(null);
  const [users, setUsers] = useState<User[]>([]);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false);
  const [permOpen, setPermOpen] = useState(false);
  const [selectedUser, setSelectedUser] = useState<User | null>(null);
  const [allPermissions, setAllPermissions] = useState<string[]>([]);
  const [rolePerms, setRolePerms] = useState<string[]>([]);
  const [alwaysPerms, setAlwaysPerms] = useState<string[]>([]);
  // Permissions can be saved only once the lists have loaded; saving an unloaded list would erase them.
  const [permLoad, setPermLoad] = useState<'loading' | 'ready' | 'failed'>('loading');
  // Counts dialog loads, so a slow answer for one user is dropped once another user's dialog has opened.
  const permRequest = useRef(0);
  const [roleSelect, setRoleSelect] = useState<string>('ADMIN');
  const [waOpen, setWaOpen] = useState(false);
  const [waAutoConfirm, setWaAutoConfirm] = useState(false);
  const [waUseTemplate, setWaUseTemplate] = useState(false);
  const [waTemplateName, setWaTemplateName] = useState('');
  const [waTemplateLanguage, setWaTemplateLanguage] = useState('en');
  const [waPhoneNumberId, setWaPhoneNumberId] = useState('');
  const [waAccessToken, setWaAccessToken] = useState('');
  // WhatsApp Template Editor state
  const [tplOpen, setTplOpen] = useState(false);
  const [tplList, setTplList] = useState<any[]>([]);
  const [tplLoading, setTplLoading] = useState(false);
  const [tplEditing, setTplEditing] = useState<any | null>(null);
  const [tplName, setTplName] = useState('');
  const [tplTouchpoint, setTplTouchpoint] = useState('appointment_confirmation');
  const [tplLanguage, setTplLanguage] = useState('en');
  const [tplOwnerScope, setTplOwnerScope] = useState<'ME' | 'BRANCH'>('ME');
  const [tplHtml, setTplHtml] = useState('');
  const [tplText, setTplText] = useState('');
  const [tplVars, setTplVars] = useState<string[]>([
    'patient_name',
    'patient_phone',
    'doctor_name',
    'appointment_date',
    'appointment_time',
    'queue_token',
    'invoice_number',
    'invoice_total',
    'prescription_link',
  ]);
  const [tplActive, setTplActive] = useState(true);
  const [tplTestTo, setTplTestTo] = useState('');
  const [tplTestStatus, setTplTestStatus] = useState<{ ok: boolean; msg: string } | null>(null);
  const editorRef = useRef<HTMLDivElement | null>(null);
  const editorHtmlRef = useRef('');
  const editorRange = useRef<Range | null>(null);
  const [newVarName, setNewVarName] = useState('');
  const [genLoading, setGenLoading] = useState(false);
  const [genHints, setGenHints] = useState('');
  const [whOpen, setWhOpen] = useState(false);
  const [holidaysOpen, setHolidaysOpen] = useState(false);
  const [form, setForm] = useState<UserForm>(EMPTY_FORM);

  // Group permissions by resource (e.g., appointments, billing, etc.)
  const groupedPermissions = useMemo(() => {
    const map: Record<string, string[]> = {};
    for (const p of allPermissions) {
      const group = p.split(':')[0] || 'other';
      if (!map[group]) map[group] = [];
      map[group].push(p);
    }
    return map;
  }, [allPermissions]);

  const fetchUsers = async () => {
    try {
      setLoading(true);
      const res = await apiClient.getUsers({ limit: 100 });
      const list = (res as any)?.users ?? (res as any)?.data ?? [];
      setUsers(list);
    } catch (e) {
      toast({ variant: 'destructive', title: 'Could not load users', description: getErrorMessage(e) });
    } finally {
      setLoading(false);
    }
  };

  const protectedReason = (u: User) => {
    if (outranked(u)) return 'Only an Owner can change an Owner or Admin account.';
    if (u.id === signedInUser?.id) return 'This is your own account. Ask another Owner to change it.';
    const otherActiveAdmins = users.filter((x) => x.id !== u.id && USER_ADMIN_ROLES.includes(String(x.role)) && String(x.status) === 'ACTIVE');
    if (USER_ADMIN_ROLES.includes(String(u.role)) && String(u.status) === 'ACTIVE' && otherActiveAdmins.length === 0) {
      return 'This is the last active Owner or Admin. Make someone else an Owner or Admin first.';
    }
    return null;
  };
  const formTarget = form.id ? users.find((x) => x.id === form.id) : undefined;
  const formLockReason = formTarget ? protectedReason(formTarget) : null;
  const permLockReason = selectedUser ? protectedReason(selectedUser) : null;

  useEffect(() => {
    void fetchUsers();
  }, []);

  const submit = async () => {
    try {
      setLoading(true);
      setFormError(null);
      const trimmedPhone = form.phone.trim();
      if (!trimmedPhone) {
        setFormError('Enter a phone number.');
        return;
      }

      const payload = { firstName: form.firstName, lastName: form.lastName, email: form.email, phone: trimmedPhone, role: form.role, status: form.status } as any;
      if (!form.id) {
        if (!form.password || form.password.length < 8 || form.password.length > 20) {
          setFormError('Use a password of 8 to 20 characters.');
          return;
        }
        payload.password = form.password;
      }
      if (form.id) {
        await apiClient.updateUser(form.id, payload);
      } else {
        await apiClient.createUser(payload);
      }
      setOpen(false);
      setForm(EMPTY_FORM);
      await fetchUsers();
    } catch (e) {
      setFormError(getErrorMessage(e));
    } finally {
      setLoading(false);
    }
  };

  // "New User" always starts blank, even after an edit was cancelled.
  const onCreate = () => {
    setForm(EMPTY_FORM);
    setFormError(null);
    setOpen(true);
  };

  const onEdit = (u: User) => {
    setForm({ id: u.id, firstName: u.firstName, lastName: u.lastName, email: u.email, phone: u.phone || '', role: String(u.role), status: String(u.status) });
    setFormError(null);
    setOpen(true);
  };

  const onDelete = async (u: User) => {
    const name = `${u.firstName} ${u.lastName}`.trim();
    const ok = await confirm({
      title: `Delete ${name}?`,
      description: `${name} will no longer be able to sign in. This cannot be undone.`,
      confirmLabel: 'Delete user',
      destructive: true,
    });
    if (!ok) return;
    try {
      await apiClient.deleteUser(u.id);
      toast({ title: `${name} deleted` });
      await fetchUsers();
    } catch (e) {
      toast({ variant: 'destructive', title: `Could not delete ${name}`, description: getErrorMessage(e) });
    }
  };

  const openWhatsAppSettings = (u: User) => {
    setSelectedUser(u);
    const settings = parseWhatsAppSettings((u as any)?.metadata);
    setWaAutoConfirm(settings.autoConfirm);
    setWaUseTemplate(settings.useTemplate);
    setWaTemplateName(settings.templateName);
    setWaTemplateLanguage(settings.templateLanguage);
    setWaPhoneNumberId(settings.phoneNumberId);
    setWaAccessToken(''); // do not prefill token for security; allow overwrite
    setWaOpen(true);
  };

  const extractPlaceholders = (text: string) => {
    const set = new Set<string>();
    const regex = /{{\s*([a-zA-Z0-9_]+)\s*}}/g;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(text)) !== null) {
      set.add(match[1]);
    }
    return Array.from(set);
  };

  const syncVarsWithContent = (html: string, text: string) => {
    const placeholders = new Set([...extractPlaceholders(html), ...extractPlaceholders(text)]);
    if (placeholders.size === 0) return;
    const merged = Array.from(new Set([...tplVars, ...Array.from(placeholders)]));
    setTplVars(merged);
  };

  const loadTemplates = async () => {
    try {
      setTplLoading(true);
      const res = await apiClient.getWhatsAppTemplates();
      const list = (res as any)?.data || (res as any) || [];
      setTplList(Array.isArray(list) ? list : []);
    } catch (e) {
      toast({ variant: 'destructive', title: 'Could not load templates', description: getErrorMessage(e) });
    } finally {
      setTplLoading(false);
    }
  };

  const loadEditorContent = (html: string) => {
    const clean = sanitizeTemplateHtml(html);
    editorHtmlRef.current = clean;
    editorRange.current = null;
    if (editorRef.current) editorRef.current.innerHTML = clean;
    setTplHtml(clean);
  };

  const bindEditor = useCallback((el: HTMLDivElement | null) => {
    editorRef.current = el;
    if (el) el.innerHTML = editorHtmlRef.current;
  }, []);

  const openTemplateEditor = async () => {
    await loadTemplates();
    setTplEditing(null);
    setTplName('');
    setTplTouchpoint('appointment_confirmation');
    setTplLanguage('en');
    setTplOwnerScope('ME');
    loadEditorContent('');
    setTplText('');
    setTplVars(['patient_name','doctor_name','appointment_date','appointment_time','queue_token']);
    setTplActive(true);
    setTplTestTo('');
    setTplTestStatus(null);
    setTplOpen(true);
  };

  const startEditTemplate = (tpl: any) => {
    setTplEditing(tpl);
    setTplName(String(tpl.name || ''));
    setTplTouchpoint(String(tpl.touchpoint || 'appointment_confirmation'));
    setTplLanguage(String(tpl.language || 'en'));
    setTplOwnerScope(tpl.ownerId ? 'ME' : 'BRANCH');
    loadEditorContent(String(tpl.contentHtml || ''));
    setTplText(String(tpl.contentText || ''));
    const hydratedVars = Array.isArray(tpl.variables) ? tpl.variables : [];
    setTplVars(hydratedVars.length ? hydratedVars : ['patient_name','doctor_name','appointment_date','appointment_time','queue_token']);
    setTplActive(tpl.isActive !== false);
    setTplTestTo('');
    setTplTestStatus(null);
  };

  const saveTemplate = async () => {
    if (!tplName || !tplText) {
      toast({ variant: 'warning', title: 'Template incomplete', description: 'Enter a name and the plain text.' });
      return;
    }
    const placeholders = new Set([...extractPlaceholders(tplHtml), ...extractPlaceholders(tplText)]);
    const missing: string[] = [];
    placeholders.forEach((p) => {
      if (!tplVars.includes(p)) missing.push(p);
    });
    if (missing.length) {
      toast({ variant: 'warning', title: 'Unknown placeholders', description: `Add these variables or remove the placeholders: ${missing.join(', ')}` });
      return;
    }

    try {
      if (tplEditing?.id) {
        await apiClient.updateWhatsAppTemplate(tplEditing.id, {
          name: tplName,
          touchpoint: tplTouchpoint,
          language: tplLanguage,
          contentHtml: tplHtml || undefined,
          contentText: tplText,
          variables: tplVars,
          isActive: tplActive,
        });
      } else {
        await apiClient.createWhatsAppTemplate({
          name: tplName,
          touchpoint: tplTouchpoint,
          language: tplLanguage,
          contentHtml: tplHtml || undefined,
          contentText: tplText,
          variables: tplVars,
          ownerScope: tplOwnerScope,
        });
      }
    } catch (e) {
      toast({ variant: 'destructive', title: 'Could not save the template', description: getErrorMessage(e) });
      return;
    }
    await loadTemplates();
    toast({ title: 'Template saved' });
  };

  const deleteTemplate = async (tpl: any) => {
    if (!tpl?.id) return;
    const ok = await confirm({ title: tpl.name ? `Delete template ${tpl.name}?` : 'Delete this template?', confirmLabel: 'Delete template', destructive: true });
    if (!ok) return;
    try {
      await apiClient.deleteWhatsAppTemplate(String(tpl.id));
    } catch (e) {
      toast({ variant: 'destructive', title: 'Could not delete the template', description: getErrorMessage(e) });
      return;
    }
    await loadTemplates();
  };

  const testSendTemplate = async () => {
    if (!tplEditing?.id) {
      toast({ variant: 'warning', title: 'Save the template before sending a test' });
      return;
    }
    if (!tplTestTo) {
      toast({ variant: 'warning', title: 'Enter a test phone number', description: 'Use international format, for example +919876543210.' });
      return;
    }
    try {
      setTplTestStatus(null);
      await apiClient.testWhatsAppTemplate(String(tplEditing.id), {
        to: tplTestTo,
        variables: tplVars.reduce<Record<string, string>>((acc, key) => {
          acc[key] = '';
          return acc;
        }, {}),
      });
      setTplTestStatus({ ok: true, msg: 'Test sent (check your WhatsApp)' });
    } catch (e: any) {
      const msg = (e?.body as any)?.message || e?.message || 'Failed to send test';
      setTplTestStatus({ ok: false, msg });
    }
  };

  const applyEditorCommand = (cmd: string) => {
    try {
      editorRef.current?.focus();
      document.execCommand(cmd, false);
      syncEditor();
    } catch {}
  };

  const syncEditor = () => {
    const html = editorRef.current?.innerHTML || '';
    editorHtmlRef.current = html;
    setTplHtml(html);
    setTplText(templateHtmlToText(html));
    return html;
  };

  const rememberCaret = () => {
    const editor = editorRef.current;
    const selection = window.getSelection();
    if (editor && selection && selection.rangeCount > 0 && editor.contains(selection.anchorNode)) {
      editorRange.current = selection.getRangeAt(0).cloneRange();
    }
  };

  const insertVariable = (v: string) => {
    try {
      const editor = editorRef.current;
      if (!editor) return;
      editor.focus();
      const saved = editorRange.current && editor.contains(editorRange.current.startContainer) ? editorRange.current : null;
      const target = saved ?? document.createRange();
      if (!saved) {
        target.selectNodeContents(editor);
        target.collapse(false);
      }
      target.deleteContents();
      const node = document.createTextNode(`{{${v}}}`);
      target.insertNode(node);
      target.setStartAfter(node);
      target.collapse(true);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(target);
      editorRange.current = target.cloneRange();
      const html = syncEditor();
      syncVarsWithContent(html, templateHtmlToText(html));
    } catch {}
  };

  const addVariable = () => {
    const val = newVarName.trim();
    if (/^[a-zA-Z0-9_]+$/.test(val) && !tplVars.includes(val)) {
      setTplVars([...tplVars, val]);
      setNewVarName('');
    }
  };

  const saveWhatsAppSettings = async () => {
    if (!selectedUser) return;
    const validationMessage = validateWhatsAppTemplateChoice({
      useTemplate: waUseTemplate,
      templateName: waTemplateName,
      templateLanguage: waTemplateLanguage,
    });
    if (validationMessage) {
      toast({ variant: 'warning', title: 'WhatsApp settings incomplete', description: validationMessage });
      return;
    }
    try {
      setLoading(true);
      const existing = parseMetadataObject((selectedUser as any)?.metadata);
      const metadata = {
        ...existing,
        whatsappAutoConfirmAppointments: waAutoConfirm,
        whatsappUseTemplate: waUseTemplate,
        whatsappTemplateName: waUseTemplate ? waTemplateName.trim() || undefined : undefined,
        whatsappTemplateLanguage: waUseTemplate ? waTemplateLanguage.trim() || undefined : undefined,
        // Admin-configurable per-doctor credentials
        whatsappPhoneNumberId: waPhoneNumberId.trim() || undefined,
        // Only persist token if a new one is provided (avoid overwriting with empty)
        ...(waAccessToken.trim() ? { whatsappAccessToken: waAccessToken.trim() } : {}),
      } as Record<string, any>;
      await apiClient.updateUserProfile(selectedUser.id, { metadata });
      setWaOpen(false);
      await fetchUsers();
      toast({ title: 'Saved', description: 'WhatsApp settings updated' });
    } catch (e) {
      toast({ variant: 'destructive', title: 'Could not save WhatsApp settings', description: getErrorMessage(e) });
    } finally {
      setLoading(false);
    }
  };

  const loadAllPermissionNames = async () => {
    const names: string[] = [];
    for (let page = 1; ; page++) {
      const res: any = await apiClient.getPermissions({ page, limit: PERMISSIONS_PAGE_SIZE });
      const rows: any[] = res?.data || res?.permissions || [];
      names.push(...rows.map((p) => p.name || p));
      if (rows.length === 0 || page >= (res?.pagination?.totalPages ?? 1)) return [...new Set(names)];
    }
  };

  const openRolePerms = async (u: User) => {
    setSelectedUser(u);
    setPermOpen(true);
    setRoleSelect(u.role as any);
    setPermLoad('loading');
    setAllPermissions([]);
    setRolePerms([]);
    setAlwaysPerms([]);
    const request = ++permRequest.current;
    try {
      const [perms, held] = await Promise.all([loadAllPermissionNames(), apiClient.getUserPermissions(u.id)]);
      if (request !== permRequest.current) return;
      setAllPermissions(perms);
      setRolePerms(held.permissions);
      setAlwaysPerms(held.always);
      setPermLoad('ready');
    } catch (e) {
      if (request !== permRequest.current) return;
      setAllPermissions([]);
      setRolePerms([]);
      setPermLoad('failed');
    }
  };

  const applyRole = async (role: string) => {
    if (!selectedUser) return;
    const request = ++permRequest.current;
    try {
      await apiClient.assignRole(selectedUser.id, { role });
      await fetchUsers();
    } catch (error) {
      console.error('Error applying role:', error);
      toast({ variant: 'destructive', title: 'Could not change the role', description: getErrorMessage(error) });
      return;
    }
    toast({ title: 'Role changed', description: `${selectedUser.firstName} ${selectedUser.lastName} is now ${enumLabel('role', role)}.` });
    if (request !== permRequest.current) return;
    setSelectedUser({ ...selectedUser, role: role as any });
    setPermLoad('loading');
    try {
      const held = await apiClient.getUserPermissions(selectedUser.id);
      if (request !== permRequest.current) return;
      setRolePerms(held.permissions);
      setAlwaysPerms(held.always);
      setPermLoad('ready');
    } catch {
      if (request !== permRequest.current) return;
      setRolePerms([]);
      setAlwaysPerms([]);
      setPermLoad('failed');
    }
  };

  const applyPermissions = async (perms: string[]) => {
    if (!selectedUser) return;
    try {
      await apiClient.updateUserPermissions(selectedUser.id, perms);
      await fetchUsers();
      toast({ title: 'Permissions saved' });
    } catch (error) {
      console.error('Error updating permissions:', error);
      toast({ variant: 'destructive', title: 'Could not save permissions', description: getErrorMessage(error) });
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader title="Users" actions={<>
        <QuickGuide
          title="Users guide"
          sections={[
            {
              title: "Adding users",
              items: [
                "Press New User to create a staff account",
                "Choose the role: Owner, Admin, Manager, Doctor, Nurse, Receptionist, Pharmacist, Accountant or Lab technician",
                "Enter their name, email, phone and a starting password of 8 to 20 characters",
              ]
            },
            {
              title: "Managing users",
              items: [
                "Press Edit in a user's row to change their details or status",
                "The More actions menu in each row holds Reset password, Role & Permissions, and for doctors Working Hours and WhatsApp Settings",
                "Delete is last in that menu and asks before removing the account",
              ]
            }
          ]}
        />
        {canWrite && <Dialog open={holidaysOpen} onOpenChange={setHolidaysOpen}>
          <DialogTrigger asChild>
            <Button variant="outline">Clinic Holidays</Button>
          </DialogTrigger>
          <DialogContent className="sm:max-w-2xl">
            <DialogHeader><DialogTitle>Clinic Holidays</DialogTitle></DialogHeader>
            {holidaysOpen && <BranchHolidaySettings />}
          </DialogContent>
        </Dialog>}
        {canWrite && <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild>
            <Button onClick={onCreate}><Plus className="h-4 w-4 mr-2" /> New User</Button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader><DialogTitle>{form.id ? 'Edit User' : 'Create User'}</DialogTitle></DialogHeader>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <Label htmlFor="user-first-name">First Name</Label>
                <Input id="user-first-name" value={form.firstName} onChange={(e) => setForm({ ...form, firstName: e.target.value })} />
              </div>
              <div>
                <Label htmlFor="user-last-name">Last Name</Label>
                <Input id="user-last-name" value={form.lastName} onChange={(e) => setForm({ ...form, lastName: e.target.value })} />
              </div>
              <div className="md:col-span-2">
                <Label htmlFor="user-email">Email</Label>
                <Input id="user-email" type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
              </div>
              <div className="md:col-span-2">
                <Label htmlFor="user-phone">Phone</Label>
                <Input id="user-phone" type="tel" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
              </div>
              <div>
                <Label htmlFor="user-role">Role</Label>
                <Select value={form.role} disabled={!!formLockReason} onValueChange={(v: string) => setForm({ ...form, role: v })}>
                  <SelectTrigger id="user-role"><SelectValue placeholder="Role" /></SelectTrigger>
                  <SelectContent>
                    {roleOptions(form.role).map((r) => <SelectItem key={r} value={r}>{enumLabel('role', r)}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label htmlFor="user-status">Status</Label>
                <Select value={form.status} disabled={!!formLockReason} onValueChange={(v: string) => setForm({ ...form, status: v })}>
                  <SelectTrigger id="user-status"><SelectValue placeholder="Status" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="ACTIVE">Active</SelectItem>
                    <SelectItem value="INACTIVE">Inactive</SelectItem>
                    <SelectItem value="SUSPENDED">Suspended</SelectItem>
                    <SelectItem value="PENDING">Pending</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {formLockReason && <p className="md:col-span-2 text-xs text-muted-foreground">Role and status are locked. {formLockReason}</p>}
              {!form.id && (
                <div className="md:col-span-2">
                  <Label htmlFor="user-password">Password (8-20 chars)</Label>
                  <Input id="user-password" type="password" value={form.password || ''} onChange={(e) => setForm({ ...form, password: e.target.value })} />
                </div>
              )}
            </div>
            {formError && <p role="alert" className="text-sm text-destructive">{formError}</p>}
            <div className="flex justify-end gap-2 mt-4">
              <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
              <Button onClick={submit} disabled={loading}>{form.id ? 'Save' : 'Create'}</Button>
            </div>
          </DialogContent>
        </Dialog>}
      </>} />
      {!canWrite && <p className="text-sm text-muted-foreground">You can view users here. Only Owners and Admins can add or change them.</p>}

      <Card>
        <CardContent>
          {loading ? (
            <LoadingSkeleton label="Loading users…" />
          ) : users.length === 0 ? (
            <EmptyState title="No users found" description="Try a different search or add a user using the form above." />
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Name</TableHead>
                    <TableHead>Email</TableHead>
                    <TableHead>Role</TableHead>
                    <TableHead>Status</TableHead>
                    {canWrite && <TableHead>Actions</TableHead>}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {users.map((u) => (
                    <TableRow key={u.id}>
                      <TableCell>{u.firstName} {u.lastName}</TableCell>
                      <TableCell>{u.email}</TableCell>
                      <TableCell>{enumLabel('role', String(u.role))}</TableCell>
                      <TableCell>{humanizeEnum(String(u.status))}</TableCell>
                      {canWrite && <TableCell>
                        <div className="flex items-center gap-1">
                          <Button variant="outline" size="sm" disabled={outranked(u)} title={outranked(u) ? protectedReason(u) ?? undefined : undefined} onClick={() => onEdit(u)}><Edit /> Edit</Button>
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button variant="ghost" size="icon" className="size-8" aria-label={`More actions for ${u.firstName} ${u.lastName}`.trim()}><MoreHorizontal /></Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                              <DropdownMenuItem disabled={outranked(u)} onSelect={() => setResetUser(u)}><KeyRound /> Reset password</DropdownMenuItem>
                              <DropdownMenuItem disabled={outranked(u)} onSelect={() => void openRolePerms(u)}><Settings /> Role & Permissions</DropdownMenuItem>
                              {u.role === 'DOCTOR' && <DropdownMenuItem onSelect={() => { setSelectedUser(u); setWhOpen(true); }}><Clock /> Working Hours</DropdownMenuItem>}
                              {u.role === 'DOCTOR' && <DropdownMenuItem onSelect={() => openWhatsAppSettings(u)}><MessageSquare /> WhatsApp Settings</DropdownMenuItem>}
                              <DropdownMenuSeparator />
                              <DropdownMenuItem variant="destructive" disabled={!!protectedReason(u)} title={protectedReason(u) ?? undefined} onSelect={() => void onDelete(u)}>
                                <Trash2 /> Delete{protectedReason(u) && <span className="text-xs font-normal">(not available: {u.id === signedInUser?.id ? 'your own account' : outranked(u) ? 'Owner or Admin account' : 'last Owner or Admin'})</span>}
                              </DropdownMenuItem>
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </div>
                      </TableCell>}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      <Dialog open={whOpen && !!selectedUser} onOpenChange={(open: boolean) => { setWhOpen(open); if (!open) setSelectedUser(null); }}>
        <DialogContent className="sm:max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Availability: Dr. {selectedUser?.firstName} {selectedUser?.lastName}</DialogTitle>
          </DialogHeader>
          {whOpen && selectedUser && <DoctorAvailabilitySettings doctorId={selectedUser.id} canManageHolidays />}
        </DialogContent>
      </Dialog>
      <Dialog open={permOpen && !!selectedUser} onOpenChange={(open: boolean) => { setPermOpen(open); if (!open) setSelectedUser(null); }}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Role & Permissions for {selectedUser?.firstName} {selectedUser?.lastName}</DialogTitle>
          </DialogHeader>
          <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
            <div className="md:col-span-4 space-y-3">
              <div>
                <Label htmlFor="user-permissions-role">Role</Label>
                <Select value={roleSelect} disabled={!!permLockReason} onValueChange={(v: string) => setRoleSelect(v)}>
                  <SelectTrigger id="user-permissions-role" className="mt-1"><SelectValue placeholder="Select role" /></SelectTrigger>
                  <SelectContent>
                    {roleOptions(roleSelect).map((r) => <SelectItem key={r} value={r}>{enumLabel('role', r)}</SelectItem>)}
                  </SelectContent>
                </Select>
                {permLockReason && <p className="mt-1 text-xs text-muted-foreground">Role is locked. {permLockReason}</p>}
                <div className="flex gap-2 mt-2">
                  <Button size="sm" disabled={!!permLockReason} onClick={() => void applyRole(roleSelect as string)}>Apply Role</Button>
                  <Button size="sm" variant="outline" onClick={() => setRolePerms([])}>Clear All</Button>
                </div>
              </div>
              <div>
                <Label>Permissions</Label>
                <div className="text-xs text-muted-foreground">Selected: {rolePerms.length}</div>
                {alwaysPerms.length > 0 && (
                  <p className="text-xs text-muted-foreground">
                    This role always has {alwaysPerms.includes('*') ? 'every permission' : alwaysPerms.join(', ')}; unticking cannot remove them.
                  </p>
                )}
              </div>
            </div>
            <div className="md:col-span-8">
              {permLoad === 'failed' && (
                <p role="alert" className="text-sm text-destructive-text">Could not load roles and permissions. Close this window and try again.</p>
              )}
              <div className="mt-2 max-h-80 overflow-auto space-y-4 pr-1">
                {Object.entries(groupedPermissions).map(([group, perms]) => (
                  <div key={group}>
                    <div className="flex items-center justify-between">
                      <div className="font-medium capitalize">{group} <span className="text-xs text-muted-foreground">({perms.length})</span></div>
                      <div className="flex gap-2">
                        <Button variant="outline" size="sm" onClick={() => {
                          const next = new Set(rolePerms);
                          perms.forEach((p) => next.add(p));
                          setRolePerms(Array.from(next));
                        }}>Select all</Button>
                        <Button variant="outline" size="sm" onClick={() => {
                          const next = new Set(rolePerms);
                          perms.forEach((p) => next.delete(p));
                          setRolePerms(Array.from(next));
                        }}>Clear</Button>
                      </div>
                    </div>
                    <div className="mt-2 grid grid-cols-1 md:grid-cols-2 gap-2">
                      {perms.map((p) => {
                        const checked = rolePerms.includes(p);
                        return (
                          <label key={p} className="flex items-center gap-2 text-sm">
                            <input
                              aria-label={p}
                              type="checkbox"
                              checked={checked}
                              onChange={(e: React.ChangeEvent<HTMLInputElement>) => {
                                const next = new Set(rolePerms);
                                if (!e.target.checked) next.delete(p);
                                else [p, ...coveredBy(p, allPermissions)].forEach((name) => next.add(name));
                                setRolePerms(Array.from(next));
                              }}
                            />
                            <span className="truncate" title={p}>{p}</span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
              <div className="flex justify-end mt-3">
                <Button disabled={permLoad !== 'ready'} onClick={() => void applyPermissions(rolePerms)}>Save Permissions</Button>
              </div>
            </div>
          </div>
        </DialogContent>
      </Dialog>
      <Dialog open={waOpen && !!selectedUser} onOpenChange={(open: boolean) => { setWaOpen(open); if (!open) setSelectedUser(null); }}>
        <DialogContent className="sm:max-w-[520px]">
          <DialogHeader>
            <DialogTitle>Doctor WhatsApp Settings</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div className="border rounded-md p-3 space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <div className="font-medium">Send WhatsApp on appointment creation</div>
                  <div className="text-xs text-muted-foreground">Automatic confirmation to patients when this doctor is assigned.</div>
                </div>
                <Switch aria-label="Send WhatsApp on appointment creation" checked={waAutoConfirm} onCheckedChange={(v: boolean) => setWaAutoConfirm(v)} />
              </div>
              <div className="text-xs text-muted-foreground">Requires backend WhatsApp credentials. Uses text messages by default.</div>
            </div>

            <div className="border rounded-md p-3 space-y-3">
              <div className="grid grid-cols-1 gap-3">
                <div>
                  <Label htmlFor="user-wa-phone-id" className="text-sm">Doctor WhatsApp Phone Number ID</Label>
                  <Input id="user-wa-phone-id" value={waPhoneNumberId} onChange={(e) => setWaPhoneNumberId(e.target.value)} placeholder="e.g., 123456789012345" />
                  <div className="text-xs text-muted-foreground mt-1">Optional. Overrides clinic default phone number ID.</div>
                </div>
                <div>
                  <Label htmlFor="user-wa-token" className="text-sm">Doctor WhatsApp Access Token</Label>
                  <Input id="user-wa-token" type="password" value={waAccessToken} onChange={(e) => setWaAccessToken(e.target.value)} placeholder="Paste long-lived access token" />
                  <div className="text-xs text-muted-foreground mt-1">Optional. Stored in user metadata. Leave blank to keep existing.</div>
                </div>
              </div>
            </div>

            <div className="border rounded-md p-3 space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <div className="font-medium">Use WhatsApp Template</div>
                  <div className="text-xs text-muted-foreground">Recommended for messages outside the 24h window.</div>
                </div>
                <Switch aria-label="Use WhatsApp template" checked={waUseTemplate} onCheckedChange={(v: boolean) => setWaUseTemplate(v)} />
              </div>
              {waUseTemplate && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div>
                    <Label htmlFor="user-wa-template-name" className="text-sm">Template Name</Label>
                    <Input id="user-wa-template-name" value={waTemplateName} onChange={(e) => setWaTemplateName(e.target.value)} placeholder="e.g., appointment_confirm" />
                  </div>
                  <div>
                    <Label htmlFor="user-wa-template-language" className="text-sm">Language Code</Label>
                    <Input id="user-wa-template-language" value={waTemplateLanguage} onChange={(e) => setWaTemplateLanguage(e.target.value)} placeholder="e.g., en, en_US, hi" />
                  </div>
                </div>
              )}
            </div>

            <div className="border rounded-md p-3 space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <div className="font-medium">Templates</div>
                  <div className="text-xs text-muted-foreground">Create and customize WhatsApp templates for common actions.</div>
                </div>
                <Button size="sm" variant="outline" onClick={() => void openTemplateEditor()}>Manage</Button>
              </div>
            </div>

            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setWaOpen(false)}>Close</Button>
              <Button onClick={() => void saveWhatsAppSettings()}>Save</Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
      {resetUser && <ResetCodeDialog user={resetUser} open onOpenChange={(open: boolean) => { if (!open) setResetUser(null); }} />}
      {confirmDialog}

      {/* WhatsApp Template Editor Modal */}
      <Dialog open={tplOpen} onOpenChange={setTplOpen}>
        <DialogContent className="sm:max-w-[900px]">
          <DialogHeader>
            <DialogTitle>WhatsApp Template Editor</DialogTitle>
          </DialogHeader>
          <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
            <div className="md:col-span-5 border rounded-md p-3">
              <div className="flex items-center justify-between mb-2">
                <div className="font-medium">Existing Templates</div>
                <Button size="sm" variant="outline" onClick={() => startEditTemplate({})}>New</Button>
              </div>
              <div className="space-y-2 max-h-96 overflow-auto">
                {tplLoading ? (
                  <div className="text-sm text-muted-foreground">Loading templates...</div>
                ) : tplList.length === 0 ? (
                  <div className="text-sm text-muted-foreground">No templates yet.</div>
                ) : (
                  tplList.map((t) => (
                    <div key={t.id} className={`border rounded-md p-2 ${tplEditing?.id === t.id ? 'ring-1 ring-info' : ''}`}>
                      <div className="flex items-center justify-between">
                        <div>
                          <div className="font-medium text-sm">{t.name}</div>
                          <div className="text-xs text-muted-foreground">
                            {t.touchpoint} • {t.language || 'en'} {t.ownerId ? '• Mine' : '• Branch'} {t.isActive === false ? '• Inactive' : ''}
                          </div>
                        </div>
                        <div className="flex gap-2">
                          <Button size="sm" variant="outline" onClick={() => startEditTemplate(t)}>Edit</Button>
                          <Button size="sm" variant="outline" onClick={() => void deleteTemplate(t)}>Delete</Button>
                        </div>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
            <div className="md:col-span-7 border rounded-md p-3 space-y-3">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <Label htmlFor="template-name" className="text-sm">Name</Label>
                  <Input id="template-name" value={tplName} onChange={(e) => setTplName(e.target.value)} placeholder="e.g., Appointment Confirmation" />
                </div>
                <div>
                  <Label htmlFor="template-touchpoint" className="text-sm">Touchpoint</Label>
                  <Select value={tplTouchpoint} onValueChange={(v: string) => setTplTouchpoint(v)}>
                    <SelectTrigger id="template-touchpoint"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="appointment_confirmation">Appointment Confirmation</SelectItem>
                      <SelectItem value="appointment_reminder">Appointment Reminder</SelectItem>
                      <SelectItem value="invoice_share">Invoice Share</SelectItem>
                      <SelectItem value="prescription_share">Prescription Share</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label htmlFor="template-language" className="text-sm">Language</Label>
                  <Input id="template-language" value={tplLanguage} onChange={(e) => setTplLanguage(e.target.value)} placeholder="e.g., en, en_US, hi" />
                </div>
                <div>
                  <Label htmlFor="template-ownership" className="text-sm">Ownership</Label>
                  <Select value={tplOwnerScope} onValueChange={(v: string) => setTplOwnerScope(v as 'ME' | 'BRANCH')}>
                    <SelectTrigger id="template-ownership"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="ME">My Template</SelectItem>
                      <SelectItem value="BRANCH">Branch Template (Admin)</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="flex items-center gap-2">
                  <Switch aria-label="Active" checked={tplActive} onCheckedChange={setTplActive} />
                  <span className="text-sm">Active</span>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
                <div className="md:col-span-9">
                  <Label htmlFor="template-hints" className="text-sm">Generator Hints (optional)</Label>
                  <Input id="template-hints" value={genHints} onChange={(e) => setGenHints(e.target.value)} placeholder="Add context like clinic name, specialty, signature" />
                </div>
                <div className="md:col-span-3 flex gap-2">
                  <Button
                    variant="outline"
                    disabled={genLoading}
                    onClick={async () => {
                      try {
                        setGenLoading(true);
                        const res = await apiClient.generateWhatsAppTemplate({
                          touchpoint: tplTouchpoint,
                          language: tplLanguage,
                          variables: tplVars,
                          hints: genHints,
                          tone: 'friendly',
                        });
                        const out = (res as any) || {};
                        const html = String(out.contentHtml || '');
                        const text = String(out.contentText || '');
                        const vars = Array.isArray(out.variables) ? out.variables : tplVars;
                        loadEditorContent(html);
                        setTplText(text);
                        setTplVars(vars);
                        toast({ title: 'Template generated', description: 'Review and save if it looks good.' });
                      } catch (e) {
                        const msg = (e as any)?.body?.message || (e as any)?.message || 'Failed to generate';
                        toast({ title: 'Generation failed', description: msg });
                      } finally {
                        setGenLoading(false);
                      }
                    }}
                  >
                    {genLoading ? (
                      <span className="inline-flex items-center gap-2"><Spinner className="h-4 w-4 " /> Generating…</span>
                    ) : (
                      'Generate'
                    )}
                  </Button>
                </div>
              </div>

              <div>
                <div className="flex items-center gap-2 mb-2">
                  <Label className="text-sm">Designer (WYSIWYG)</Label>
                  <div className="ml-auto flex gap-1">
                    <Button size="sm" variant="outline" onClick={() => applyEditorCommand('bold')}>B</Button>
                    <Button size="sm" variant="outline" onClick={() => applyEditorCommand('italic')}><span style={{ fontStyle: 'italic' }}>I</span></Button>
                    <Button size="sm" variant="outline" onClick={() => applyEditorCommand('underline')}><span style={{ textDecoration: 'underline' }}>U</span></Button>
                  </div>
                </div>
                <div
                  ref={bindEditor}
                  contentEditable
                  suppressContentEditableWarning
                  role="textbox"
                  aria-multiline="true"
                  aria-label="Template designer"
                  className="border rounded-md min-h-32 p-2 prose prose-sm max-w-none"
                  onInput={() => {
                    syncEditor();
                    rememberCaret();
                  }}
                  onBlur={rememberCaret}
                  onKeyUp={rememberCaret}
                  onMouseUp={rememberCaret}
                />
                <div className="text-xs text-muted-foreground mt-1">Use variables to personalize messages.</div>
              </div>

              <div>
                <Label className="text-sm">Variables</Label>
                <div className="flex flex-wrap gap-2 mt-1">
                  {tplVars.map((v) => (
                    <Button key={v} size="sm" variant="outline" onClick={() => insertVariable(v)}>{`{{${v}}}`}</Button>
                  ))}
                </div>
                <div className="flex gap-2 mt-2">
                  <Input
                    aria-label="New variable"
                    placeholder="Add variable (letters/numbers/underscore)"
                    value={newVarName}
                    onChange={(e) => setNewVarName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        addVariable();
                      }
                    }}
                  />
                  <Button variant="outline" onClick={addVariable}>
                    Add
                  </Button>
                </div>
              </div>

              <div>
                <Label htmlFor="template-text" className="text-sm">Plain Text (fallback)</Label>
                <Input id="template-text" value={tplText} onChange={(e) => setTplText(e.target.value)} placeholder="Auto-filled from WYSIWYG. You can edit." />
              </div>

              <div className="flex justify-end gap-2">
                <Button variant="outline" onClick={() => setTplOpen(false)}>Close</Button>
                <Button onClick={() => void saveTemplate()}>Save Template</Button>
              </div>

              <div className="border rounded-md p-3 space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="font-medium">Send Test</div>
                    <div className="text-xs text-muted-foreground">Send a test message to verify mapping.</div>
                  </div>
                  <Button size="sm" variant="outline" onClick={() => void testSendTemplate()} disabled={!tplEditing?.id}>Send Test</Button>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <div className="md:col-span-2">
                    <Label htmlFor="template-test-phone" className="text-sm">Test Phone (E.164)</Label>
                    <Input id="template-test-phone" value={tplTestTo} onChange={(e) => setTplTestTo(e.target.value)} placeholder="+15551234567" />
                  </div>
                  <div className="text-xs text-muted-foreground">
                    Variables will be sent blank unless you extend UI mapping; backend will still accept.
                  </div>
                </div>
                {tplTestStatus && (
                  <div className={`text-sm ${tplTestStatus.ok ? 'text-success-text' : 'text-destructive-text'}`}>
                    {tplTestStatus.msg}
                  </div>
                )}
              </div>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
