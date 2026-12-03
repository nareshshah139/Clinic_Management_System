'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Button } from '@/components/ui/button';
import { useToast } from '@/hooks/use-toast';
import { apiClient } from '@/lib/api';
import { track } from '@/lib/analytics';
import { getErrorMessage, formatPatientName } from '@/lib/utils';
import { existingPatientFrom } from '@/lib/registered-patient';
import type { Patient } from '@/lib/types';
import { VoiceFillButton } from '@/components/voice/VoiceFillButton';
import { applyPatientVoiceFill } from '@/lib/voice-fill-patient';
import type { VoiceFillFields } from '@/lib/voice-fill';

interface PatientQuickCreateDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialName?: string;
  initialPhone?: string;
  onPatientCreated: (patient: Patient) => void;
}

interface QuickCreateFormState {
  firstName: string;
  lastName: string;
  phone: string;
  age: string;
  gender: string;
  email: string;
  abhaId: string;
  consultationType: string;
}

const QUICK_PATIENT_VOICE_IDS = {
  firstName: 'quick-patient-first-name',
  lastName: 'quick-patient-last-name',
  age: 'quick-patient-age',
  gender: 'quick-patient-gender',
  phone: 'quick-patient-phone',
  email: 'quick-patient-email',
  abhaId: 'quick-patient-abha',
  consultationType: 'quick-patient-consultation',
};

const PHONE_LIKE = /^\+?[\d\s\-()]*\d[\d\s\-()]*$/;

function parseInitialValues(initialName?: string, initialPhone?: string): Partial<QuickCreateFormState> {
  const defaults: Partial<QuickCreateFormState> = {};

  if (initialName) {
    const [namePartRaw] = initialName.split('—');
    const namePart = namePartRaw?.trim() ?? '';
    if (PHONE_LIKE.test(namePart)) {
      if (!initialPhone) initialPhone = namePart;
    } else if (namePart) {
      const nameBits = namePart.split(/\s+/).filter(Boolean);
      defaults.firstName = nameBits[0] ?? '';
      defaults.lastName = nameBits.slice(1).join(' ');
    }
  }

  const phoneCandidate = initialPhone || initialName?.split('—')[1];
  const numericPhone = phoneCandidate ? phoneCandidate.replace(/[^0-9+]/g, '') : '';
  if (numericPhone) {
    defaults.phone = numericPhone.startsWith('+') ? numericPhone : numericPhone.replace(/^0+/, '');
  }

  return defaults;
}

const asPatient = (record: Patient, firstName: string, lastName: string): Patient =>
  ({ ...record, name: formatPatientName(record), firstName: record?.firstName || firstName, lastName: record?.lastName || lastName }) as Patient;

export default function PatientQuickCreateDialog({
  open,
  onOpenChange,
  initialName,
  initialPhone,
  onPatientCreated,
}: PatientQuickCreateDialogProps) {
  const { toast } = useToast();
  const [submitting, setSubmitting] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);

  const defaults = useMemo(() => parseInitialValues(initialName, initialPhone), [initialName, initialPhone]);

  const [form, setForm] = useState<QuickCreateFormState>({
    firstName: defaults.firstName ?? '',
    lastName: defaults.lastName ?? '',
    phone: defaults.phone ?? '',
    age: '',
    gender: '',
    email: '',
    abhaId: '',
    consultationType: 'OFFLINE',
  });

  useEffect(() => {
    if (open) {
      setForm((prev) => ({
        ...prev,
        firstName: defaults.firstName ?? prev.firstName ?? '',
        lastName: defaults.lastName ?? prev.lastName ?? '',
        phone: defaults.phone ?? prev.phone ?? '',
      }));
      setErrors([]);
    } else {
      setForm({
        firstName: '',
        lastName: '',
        phone: '',
        age: '',
        gender: '',
        email: '',
        abhaId: '',
        consultationType: 'OFFLINE',
      });
    }
  }, [open, defaults]);

  const validate = (): string[] => {
    const validationErrors: string[] = [];
    if (!form.firstName.trim()) validationErrors.push('First name is required');
    if (!form.phone.trim()) validationErrors.push('Phone number is required');
    if (!form.gender) validationErrors.push('Gender is required');
    // Date of birth is now optional
    return validationErrors;
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    const validationErrors = validate();
    setErrors(validationErrors);
    if (validationErrors.length > 0) {
      toast({
        variant: 'destructive',
        title: 'Missing information',
        description: validationErrors[0],
      });
      return;
    }

    setSubmitting(true);
    try {
      const parsedAge = form.age ? parseInt(form.age, 10) : undefined;
      const payload = {
        name: `${form.firstName} ${form.lastName}`.trim() || form.firstName,
        gender: form.gender,
        age: parsedAge != null && !isNaN(parsedAge) ? parsedAge : undefined,
        phone: form.phone,
        email: form.email || undefined,
        abhaId: form.abhaId || undefined,
        consultationType: form.consultationType || undefined,
      };

      const created = (await apiClient.createPatient(payload)) as Patient & { data?: Patient };
      track('patient_registered', { source: 'quick_create' });
      const patient = asPatient(created?.data ?? created, form.firstName, form.lastName);

      toast({
        variant: 'success',
        title: 'Patient created',
        description: `${formatPatientName(patient)} has been added`,
      });

      onPatientCreated(patient);
      onOpenChange(false);
    } catch (error) {
      const existing = existingPatientFrom(error);
      if (existing) {
        const [first = '', ...rest] = (existing.name ?? '').split(/\s+/);
        const patient = asPatient(existing, first, rest.join(' '));
        toast({
          variant: 'success',
          title: 'Already registered',
          description: `${formatPatientName(patient)} is already a patient, so they are selected instead of added again.`,
        });
        onPatientCreated(patient);
        onOpenChange(false);
        return;
      }
      const message = getErrorMessage(error) || 'Failed to create patient';
      toast({
        variant: 'destructive',
        title: 'Unable to create patient',
        description: message,
      });
      setErrors([message]);
    } finally {
      setSubmitting(false);
    }
  };

  const applyVoice = (fields: VoiceFillFields) =>
    applyPatientVoiceFill(fields, QUICK_PATIENT_VOICE_IDS, form, (patch) => setForm((prev) => ({ ...prev, ...patch })));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[500px]">
        <DialogHeader>
          <div className="flex items-center justify-between gap-2 pr-6">
            <DialogTitle>Add New Patient</DialogTitle>
            <VoiceFillButton form="patient-intake" apply={applyVoice} hint="Say name, age, gender, phone…" />
          </div>
          <DialogDescription>
            Capture minimal details to create a patient record without leaving the scheduling flow.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          {errors.length > 0 && (
            <div className="rounded-md border border-destructive-border bg-destructive-soft px-4 py-3 text-sm text-destructive-text">
              {errors[0]}
            </div>
          )}

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div>
              <Label htmlFor="quick-patient-first-name">First Name *</Label>
              <Input id="quick-patient-first-name"
                value={form.firstName}
                onChange={(e) => setForm((prev) => ({ ...prev, firstName: e.target.value }))}
                placeholder="Patient first name"
                required
              />
            </div>
            <div>
              <Label htmlFor="quick-patient-last-name">Last Name</Label>
              <Input id="quick-patient-last-name"
                value={form.lastName}
                onChange={(e) => setForm((prev) => ({ ...prev, lastName: e.target.value }))}
                placeholder="Patient last name"
              />
            </div>
            <div>
              <Label htmlFor="quick-patient-age">Age (years)</Label>
              <Input id="quick-patient-age"
                type="number"
                min="0"
                max="150"
                placeholder="e.g. 35"
                value={form.age}
                onChange={(e) => setForm((prev) => ({ ...prev, age: e.target.value }))}
              />
            </div>
            <div>
              <Label htmlFor="quick-patient-gender">Gender *</Label>
              <Select
                value={form.gender}
                onValueChange={(value: string) => setForm((prev) => ({ ...prev, gender: value }))}
              >
                <SelectTrigger id="quick-patient-gender">
                  <SelectValue placeholder="Select gender" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="MALE">Male</SelectItem>
                  <SelectItem value="FEMALE">Female</SelectItem>
                  <SelectItem value="OTHER">Other</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="md:col-span-2">
              <Label htmlFor="quick-patient-phone">Phone *</Label>
              <Input id="quick-patient-phone"
                value={form.phone}
                onChange={(e) => setForm((prev) => ({ ...prev, phone: e.target.value }))}
                placeholder="Phone number (e.g., +1234567890 or 9876543210)"
                required
              />
            </div>
            <div className="md:col-span-2">
              <Label htmlFor="quick-patient-email">Email</Label>
              <Input id="quick-patient-email"
                type="email"
                value={form.email}
                onChange={(e) => setForm((prev) => ({ ...prev, email: e.target.value }))}
                placeholder="Optional"
              />
            </div>
            <div className="md:col-span-2">
              <Label htmlFor="quick-patient-abha">ABHA ID</Label>
              <Input id="quick-patient-abha"
                value={form.abhaId}
                onChange={(e) => setForm((prev) => ({ ...prev, abhaId: e.target.value }))}
                placeholder="Optional - 14-digit ABHA number"
              />
            </div>
            <div className="md:col-span-2">
              <Label htmlFor="quick-patient-consultation">Consultation Type</Label>
              <Select
                value={form.consultationType}
                onValueChange={(value: string) => setForm((prev) => ({ ...prev, consultationType: value }))}
              >
                <SelectTrigger id="quick-patient-consultation">
                  <SelectValue placeholder="Select consultation type" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="ONLINE">Online</SelectItem>
                  <SelectItem value="OFFLINE">Offline (In-Clinic Visit)</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={submitting}>
              Cancel
            </Button>
            <Button type="submit" disabled={submitting}>
              {submitting ? 'Saving…' : 'Create Patient'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

