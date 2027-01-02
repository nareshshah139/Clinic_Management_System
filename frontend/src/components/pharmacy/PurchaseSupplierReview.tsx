'use client';

import { ReviewStatus, reviewColors, type ReviewTone } from '@/components/ui/ReviewStatus';
import { PurchaseFieldStatus, usePurchaseFieldTone } from './PurchaseFieldReview';
import { PurchaseReviewSection } from './PurchaseReviewSection';
import { useEffect, useRef, useState } from 'react';
import { apiClient } from '@/lib/api';
import { SourceFieldLink } from './PurchaseSourcePreview';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect } from '@/components/ui/native-select';
import { gstinFormatOk, gstinValid } from '@/lib/gstin';
import { supplierGstin as gstin, supplierIdentity as identity, type PurchaseSupplier as Supplier, type PurchaseSupplierDirectory } from './usePurchaseSuppliers';
import { CHECK_STOP_RING } from '@/lib/purchase-invoice-review';

/**
 * @cc [owner:nareshshah139,label:product;target] purchase-supplier-inline-resolution
 * An unmatched or ambiguous supplier MUST be selectable or verifiable in the invoice screen using
 * its name and GSTIN; resolving it MUST preserve the invoice edits and original document.
 * Acceptance: INV-09. Validation and open gaps:
 * docs/qa/inventory-workflow-contract-review.md. This is a target obligation, not a pass claim.
 */
/**
 * @cc [owner:nareshshah139,label:product] supplier-gstin-verified-correction
 * Correcting a saved GSTIN MUST show the selected supplier's old value and the invoice's proposed
 * value, require a reason and verification, and require supplier-update permission. The proposed
 * value MUST pass the GSTIN check digit, and the section MUST say so when it fails. Changing
 * invoice identity or reloading suppliers MUST invalidate confirmation; success MUST be verified
 * from the server response without silently changing invoice fields.
 */
/**
 * @cc [owner:nareshshah139,label:product] supplier-save-gstin-check
 * A supplier MUST NOT be saved from the invoice screen under a GSTIN that fails its check digit, and
 * the section MUST say the GSTIN fails the check instead of asking for it again.
 */
export function PurchaseSupplierReview({ name, gstNumber, directory, canLoad, canSave, canEdit = false, offered = false, readOnly, disabled, nextAction = 'Save & Process', onChange, onSaved, onBusy, onEdit }: {
  name: string;
  gstNumber: string;
  directory: PurchaseSupplierDirectory;
  canLoad: boolean;
  canSave: boolean;
  canEdit?: boolean;
  offered?: boolean;
  readOnly: boolean;
  disabled: boolean;
  nextAction?: string;
  onChange: (name: string, gstNumber: string) => void;
  onSaved: () => void;
  onBusy: (busy: boolean) => void;
  onEdit?: () => void;
}) {
  const nameTone = usePurchaseFieldTone('distributor-name');
  const gstinTone = usePurchaseFieldTone('distributor-gstin');
  const { suppliers, loading: reloading, loadError, loaded, reload: load, setSuppliers } = directory;
  const loading = reloading || (canLoad && !loaded && !loadError);
  const [saving, setSaving] = useState(false);
  const [verified, setVerified] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [correctionId, setCorrectionId] = useState<string | null>(null);
  const [correctionReason, setCorrectionReason] = useState('');
  const [correctionVerified, setCorrectionVerified] = useState(false);
  const saveLock = useRef(false);
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => { setVerified(false); setMessage(''); setError(''); setCorrectionId(null); setCorrectionReason(''); setCorrectionVerified(false); }, [name, gstNumber]);

  const matches = suppliers.filter(supplier => identity(supplier.name) === identity(name) && gstin(supplier.gstNumber) === gstin(gstNumber));
  const related = suppliers.some(supplier => identity(supplier.name) === identity(name) || gstin(gstNumber) && gstin(supplier.gstNumber) === gstin(gstNumber));
  const differentGstins = matches.length ? [] : suppliers.filter(supplier => identity(supplier.name) === identity(name) && gstin(supplier.gstNumber) !== gstin(gstNumber));
  const correcting = differentGstins.find(supplier => supplier.id === correctionId);
  const failsCheck = gstinFormatOk(gstin(gstNumber)) && !gstinValid(gstin(gstNumber));
  const valid = name.trim().length >= 2 && !!identity(name) && gstinValid(gstin(gstNumber));
  const locked = readOnly || disabled || saving;
  const correctGstin = async () => {
    if (saveLock.current || locked || !canEdit || !valid || !correcting?.updatedAt || !correctionVerified || correctionReason.trim().length < 3 || loading || loadError) return;
    saveLock.current = true; setSaving(true); onBusy(true); setError(''); setMessage('');
    try {
      const saved = await apiClient.patch<Supplier>(`/pharmacy/purchase-invoices/suppliers/${encodeURIComponent(correcting.id)}/gstin`, {
        gstNumber: gstin(gstNumber), expectedGstNumber: correcting.gstNumber || '', expectedUpdatedAt: correcting.updatedAt,
        reason: correctionReason.trim(), verified: true,
      });
      if (saved?.id !== correcting.id || identity(saved.name) !== identity(correcting.name) || gstin(saved.gstNumber) !== gstin(gstNumber) || !saved.updatedAt) {
        throw new Error('The correction response could not be confirmed. Reload saved suppliers before trying again.');
      }
      if (!mounted.current) return;
      setSuppliers(current => current.map(supplier => supplier.id === saved.id ? saved : supplier));
      setCorrectionId(null); setCorrectionReason(''); setCorrectionVerified(false);
      setMessage(`Saved supplier GSTIN corrected. Earlier invoices and stock are unchanged. Continue with ${nextAction} to check this invoice again.`);
      onSaved();
    } catch (failure) {
      if (mounted.current) setError(failure instanceof Error ? failure.message : 'Correction could not be confirmed. Reload saved suppliers and check the saved GSTIN.');
    } finally {
      saveLock.current = false;
      if (mounted.current) { setSaving(false); onBusy(false); }
    }
  };
  const save = async () => {
    if (saveLock.current || locked || !canSave || !verified || !valid || loading || loadError || related) return;
    saveLock.current = true;
    setSaving(true); onBusy(true); setMessage(''); setError('');
    try {
      await directory.create(name, gstNumber);
      if (!mounted.current) return;
      setMessage(`Supplier saved. Stock has not changed. Choose ${nextAction} to continue invoice review; other checks may remain.`);
      onSaved();
    } catch (failure) {
      if (mounted.current) setError(failure instanceof Error ? failure.message : 'Supplier save could not be confirmed. Retry saving; an existing matching supplier will be reused.');
    } finally {
      saveLock.current = false;
      if (mounted.current) { setSaving(false); onBusy(false); }
    }
  };

  const flagged = [nameTone, gstinTone].some(tone => tone === 'error' || tone === 'warning');
  const cue: { tone: ReviewTone; text: string } | null = !canLoad ? null
    : loading ? { tone: 'neutral', text: 'Checking saved suppliers…' }
    : loadError ? { tone: 'warning', text: 'Saved suppliers unavailable' }
    : differentGstins.length ? { tone: 'error', text: 'Saved GSTIN differs' }
    : matches.length > 1 ? { tone: 'warning', text: 'More than one saved match' }
    : matches.length === 1 ? (flagged ? { tone: 'warning', text: 'Check against the bill' } : { tone: 'success', text: 'Saved supplier matched' })
    : { tone: 'warning', text: related ? 'Check saved supplier' : 'Not a saved supplier' };
  const needsReview = readOnly || !canLoad || (!loading && (cue?.tone !== 'success' || !!message || !!error));
  const summary = <>
    <h5 id="purchase-supplier-title" className="font-semibold">Supplier</h5>
    <span className="min-w-0 break-words">{name.trim() || 'Not entered'}</span>
    <span className="break-all text-muted-foreground">{gstin(gstNumber) || 'GSTIN not entered'}</span>
    {cue && <ReviewStatus tone={cue.tone}>{cue.text}</ReviewStatus>}
    <span className="ml-auto underline underline-offset-4 group-open:hidden">{readOnly ? 'Details' : 'Change'}</span>
  </>;

  return <section aria-labelledby="purchase-supplier-title" className="border-b pb-3">
    <PurchaseReviewSection summary={summary} needsReview={needsReview}><div className="space-y-3 pt-3">
    <div className="grid gap-3 md:grid-cols-2">
      <div className={CHECK_STOP_RING}><div className="flex items-center"><Label htmlFor="distributor-name">Distributor</Label><SourceFieldLink id="distributor-name" label="Distributor"/><PurchaseFieldStatus id="distributor-name"/></div><Input id="distributor-name" className={nameTone ? reviewColors[nameTone] : undefined} aria-invalid={nameTone === 'error' || undefined} aria-describedby={nameTone ? 'distributor-name-review-state' : undefined} value={name} disabled={locked} onChange={event => onChange(event.target.value, gstNumber)} /></div>
      <div className={CHECK_STOP_RING}><div className="flex items-center"><Label htmlFor="distributor-gstin">GSTIN</Label><SourceFieldLink id="distributor-gstin" label="GSTIN"/><PurchaseFieldStatus id="distributor-gstin"/></div><Input id="distributor-gstin" className={gstinTone ? reviewColors[gstinTone] : undefined} aria-invalid={gstinTone === 'error' || undefined} aria-describedby={gstinTone ? 'distributor-gstin-review-state' : undefined} value={gstNumber} disabled={locked} onChange={event => onChange(name, event.target.value.toUpperCase())} placeholder="36ABCDE1234F1Z5" /></div>
    </div>
    {canLoad && <>
      <div>
        <Label htmlFor="saved-purchase-supplier">Saved supplier</Label>
        <NativeSelect id="saved-purchase-supplier" className="mt-2 block w-full min-w-0" value={matches.length === 1 ? matches[0].id : ''} disabled={locked || loading || loadError}
          onChange={event => { const supplier = suppliers.find(row => row.id === event.target.value); if (supplier) { onChange(supplier.name, supplier.gstNumber || ''); setVerified(false); } }}>
          <option value="">{loading ? 'Loading saved suppliers…' : loadError ? 'Supplier list unavailable' : suppliers.length ? 'Select after checking the original invoice' : 'No saved suppliers yet'}</option>
          {suppliers.map(supplier => <option key={supplier.id} value={supplier.id}>{supplier.name} — {supplier.gstNumber || 'GSTIN missing'}</option>)}
        </NativeSelect>
      </div>
      {loadError ? <div role="alert" className="space-y-2 text-sm"><p>Could not load saved suppliers. Retry to check for an existing record. Your invoice details are kept.</p><Button type="button" variant="outline" size="sm" disabled={disabled || loading} onClick={load}>Retry supplier list</Button></div>
        : !loading && differentGstins.length === 0 && !(offered && matches.length === 0) && <p role="status" className="text-sm"><ReviewStatus tone={matches.length === 1 ? 'success' : 'warning'}>{matches.length === 1 ? 'Matching saved supplier found. Continue with invoice review.' : matches.length > 1 ? 'More than one saved record matches. Ask a supplier administrator to remove the duplicate; manual invoice review remains available.' : related ? 'A saved supplier has this name or GSTIN with different details. Check the original and select the correct record above.' : suppliers.length ? 'No saved supplier matches these details.' : canSave && !readOnly ? 'Your supplier directory is empty. You can add this supplier below.' : 'Your supplier directory is empty.'}</ReviewStatus></p>}
    </>}
    {canLoad && !loading && !loadError && differentGstins.length > 0 && <div className={`space-y-3 rounded-md border p-3 text-sm ${reviewColors.error}`}>
      <h6 className="font-semibold"><ReviewStatus tone="error">Supplier GSTIN differs</ReviewStatus></h6>
      <p>On this invoice: <strong className="break-all">{gstNumber || 'Not entered'}</strong></p>
      {failsCheck && <p>This GSTIN fails its check digit, so it cannot replace the saved one. Compare it with the original invoice and correct the invoice field.</p>}
      {differentGstins.map(supplier => <div key={supplier.id} className="space-y-2">
        <p>Saved supplier: <strong className="break-all">{supplier.gstNumber || 'Not entered'}</strong></p>
        {canEdit && !readOnly && correctionId !== supplier.id && <Button type="button" variant="outline" disabled={locked || !valid || !supplier.updatedAt}
          aria-label={`Correct saved GSTIN ${supplier.gstNumber || 'not entered'}`}
          onClick={() => { setCorrectionId(supplier.id); setCorrectionReason(''); setCorrectionVerified(false); setError(''); setMessage(''); }}>Correct saved GSTIN</Button>}
      </div>)}
      <p className="max-w-prose">Compare both with the original. If the saved GSTIN is wrong, {canEdit ? 'use Correct saved GSTIN' : 'ask an authorised staff member to correct the supplier record'}. If the invoice was misread, correct the invoice field instead. Selecting a supplier replaces the invoice name and GSTIN.</p>
      {!canEdit && <p>Correcting saved supplier details requires supplier-update permission. Ask an authorised staff member.</p>}
      {correcting && <div className="space-y-3 rounded-md border p-3" aria-label="Saved GSTIN correction">
        <p className="font-medium">Update {correcting.name}</p>
        <p className="break-words">From <strong>{correcting.gstNumber || 'Not entered'}</strong> to <strong>{gstin(gstNumber)}</strong></p>
        <p>Updates the supplier directory. Earlier invoices, payments and stock stay unchanged. The correction and reason will be recorded.</p>
        <div><Label htmlFor="supplier-gstin-correction-reason">Reason for correction</Label><Input id="supplier-gstin-correction-reason" maxLength={300} disabled={locked} value={correctionReason} onChange={event => { setCorrectionReason(event.target.value); setCorrectionVerified(false); }} /></div>
        <label className="flex items-start gap-2"><input type="checkbox" className="mt-1 shrink-0" disabled={locked || !valid || correctionReason.trim().length < 3} checked={correctionVerified} onChange={event => setCorrectionVerified(event.target.checked)} /><span>I checked the new GSTIN against the original invoice and want to correct this saved supplier.</span></label>
        <div className="flex flex-wrap gap-2"><Button type="button" disabled={locked || !valid || !correctionVerified || correctionReason.trim().length < 3} onClick={correctGstin}>{saving ? 'Updating saved GSTIN…' : 'Update saved GSTIN'}</Button><Button type="button" variant="outline" disabled={locked} onClick={() => { setCorrectionId(null); setCorrectionReason(''); setCorrectionVerified(false); }}>Cancel correction</Button></div>
      </div>}
      {canEdit && <Button type="button" variant="outline" size="sm" disabled={locked || loading} onClick={() => { setCorrectionId(null); setCorrectionVerified(false); setError(''); void load(); }}>Reload saved suppliers</Button>}
    </div>}
    {!readOnly && matches.length === 0 && !related && canSave && <div className="space-y-3">
      {!valid && <p className="text-sm text-muted-foreground">{failsCheck ? 'This GSTIN fails its check digit. Compare it with the original invoice and correct it before saving a supplier.' : 'Enter the supplier name and its 15-character GSTIN before saving a supplier.'}</p>}
      <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1 shrink-0" checked={verified} disabled={locked || !valid || loading || loadError} onChange={event => setVerified(event.target.checked)} /><span>I checked the supplier name and GSTIN against the original invoice.</span></label>
      <Button type="button" variant="outline" disabled={locked || !valid || !verified || loading || loadError} onClick={save}>{saving ? 'Saving supplier…' : 'Save verified supplier'}</Button>
    </div>}
    {!readOnly && !canSave && <p className="text-sm text-muted-foreground">Your permissions allow invoice entry but not saving suppliers. A staff member with supplier creation permission can save it here.</p>}
    {readOnly && onEdit && <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={onEdit}>Edit supplier details</Button>}
    {message && <p role="status"><ReviewStatus tone="success">{message}</ReviewStatus></p>}
    {error && <p role="alert"><ReviewStatus tone="error">{error}</ReviewStatus></p>}
    </div></PurchaseReviewSection>
  </section>;
}
