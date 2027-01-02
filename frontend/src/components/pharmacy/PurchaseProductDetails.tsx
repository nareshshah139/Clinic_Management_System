'use client';

import { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect } from '@/components/ui/native-select';

export type PurchaseProductCatalog = {
  productKind: 'MEDICINE' | 'COSMETIC' | 'CONSUMABLE';
  composition1?: string;
  category?: string;
  dosageForm?: string;
  strength?: string;
  requiresPrescription?: boolean;
};
type CatalogProduct = {
  productKind?: PurchaseProductCatalog['productKind']; type?: string;
  composition1?: string | null; category?: string | null; dosageForm?: string | null; strength?: string | null;
  requiresPrescription?: boolean | null;
};

type ProductKind = PurchaseProductCatalog['productKind'] | '';
// Changing kind discards inherited clinical defaults, including legacy
// Tablet / Review strength values from cosmetic invoice records.
const kindDefaults = (kind: ProductKind) => ({ category: kind === 'COSMETIC' ? 'Cosmetic' : kind === 'CONSUMABLE' ? 'Consumable' : '', composition1: '', dosageForm: '', strength: '' });

/**
 * @cc [owner:nareshshah139,label:product] purchase-product-kind-explanation
 * Medicine-only requirements MUST be explained beside the product kind. Classification changes
 * MUST remain an explicit user choice; the interface MUST NOT suggest inventing clinical values.
 */
/**
 * @cc [owner:nareshshah139,label:state] product-save-feedback
 * Failed saves MUST retain entered values. A null save outcome denotes an obsolete editor request
 * and MUST NOT display success or error feedback. The form MUST never submit an invoice or stock action.
 */
export function PurchaseProductDetails({ id, product, invoiceKind, disabled, saveDisabled = false, onSave, createLabel = 'Save new product', onKindChange, missingFields = [], saveLabel, savedMessage = 'Product details saved.' }: {
  id: string;
  product?: CatalogProduct;
  invoiceKind?: ProductKind;
  disabled: boolean;
  saveDisabled?: boolean;
  createLabel?: string;
  saveLabel?: string;
  savedMessage?: string;
  missingFields?: readonly string[];
  onKindChange?: (kind: PurchaseProductCatalog['productKind'] | '') => void;
  onSave: (catalog: PurchaseProductCatalog) => Promise<string | null | undefined>;
}) {
  const [kind, setKind] = useState<ProductKind>(product?.productKind || (product ? product.type === 'cosmetic' ? 'COSMETIC' : product.type === 'consumable' ? 'CONSUMABLE' : 'MEDICINE' : invoiceKind || ''));
  const [fields, setFields] = useState(product ? { category: product.category || '', composition1: product.composition1 || '', dosageForm: product.dosageForm || '', strength: product.strength || '' } : kindDefaults(kind));
  const [prescription, setPrescription] = useState(product?.requiresPrescription == null ? '' : String(product.requiresPrescription));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const chooseKind = (next: ProductKind) => { setKind(next); setSaved(false); setError(''); setFields(kindDefaults(next)); setPrescription(''); };
  const [seenInvoiceKind, setSeenInvoiceKind] = useState(invoiceKind);
  if (invoiceKind !== seenInvoiceKind) { setSeenInvoiceKind(invoiceKind); if (invoiceKind !== undefined && invoiceKind !== kind) chooseKind(invoiceKind); }
  const lock = useRef(false);
  const medicine = kind === 'MEDICINE';
  const validValue = (value: string) => !!value.trim() && !/^(?:review\b.*|unknown|unspecified|uncategorized|not specified|not available|n\/?a|none|[-?]+)$/i.test(value.trim());
  const ready = !!kind && (!medicine || Object.values(fields).every(validValue) && prescription !== '');
  const save = async () => {
    if (!ready || disabled || saveDisabled || lock.current) return;
    lock.current = true; setSaving(true); setError(''); setSaved(false);
    try {
      const message = await onSave({ ...fields, productKind: kind as PurchaseProductCatalog['productKind'], requiresPrescription: medicine ? prescription === 'true' : false });
      if (message === null) return;
      if (message) setError(message); else setSaved(true);
    } catch { setError('Product save could not be confirmed. Check the invoice status and retry.'); }
    finally { lock.current = false; setSaving(false); }
  };
  return <section data-purchase-catalogue-editor aria-label={product ? 'Edit saved product details' : 'New product details'} className="space-y-3 border-t pt-3 text-sm">
    <p className="font-medium">{product ? 'Edit saved product details' : 'New product details'}</p>
    <fieldset disabled={disabled || saving} className="space-y-3">
      <div>
        <Label htmlFor={`${id}-kind`}>Product kind</Label>
        <NativeSelect id={`${id}-kind`} value={kind} className="mt-1 block w-full" onChange={event => {
          const next = event.target.value as ProductKind; chooseKind(next); onKindChange?.(next);
        }}>
          <option value="">Choose product kind</option>
          <option value="MEDICINE">Medicine</option>
          <option value="COSMETIC">Cosmetic / skin care</option>
          <option value="CONSUMABLE">Other consumable</option>
        </NativeSelect>
      </div>
      {!!kind && <>
        {medicine && <p className="text-muted-foreground">Medicines need composition, form, strength and prescription status.</p>}
        {!medicine && <p className="text-muted-foreground">Composition, strength and form are optional.</p>}
        <div className="grid gap-3 sm:grid-cols-2">
          {(['category', 'composition1', 'dosageForm', 'strength'] as const).map(field => <div key={field}>
            <Label htmlFor={`${id}-${field}`}>{({ category: 'Category', composition1: 'Composition', dosageForm: medicine ? 'Dosage form' : 'Product form', strength: 'Strength' })[field]}{medicine || field === 'category' ? ' (required)' : ' (optional)'}</Label>
            <Input id={`${id}-${field}`} aria-invalid={missingFields.includes(field) && (medicine || field === 'category') && !validValue(fields[field]) || undefined} className={missingFields.includes(field) && (medicine || field === 'category') && !validValue(fields[field]) ? 'border-warning' : undefined} value={fields[field]} onChange={event => { setFields(current => ({ ...current, [field]: event.target.value })); setSaved(false); }} />
          </div>)}
        </div>
        {medicine && <div><Label htmlFor={`${id}-prescription`}>Prescription required</Label>
          <NativeSelect id={`${id}-prescription`} className="mt-1 block w-full" value={prescription} onChange={event => { setPrescription(event.target.value); setSaved(false); }}>
            <option value="">Choose after checking the product</option><option value="true">Yes</option><option value="false">No</option>
          </NativeSelect>
        </div>}
      </>}
      {!!kind && !ready && <p className="text-muted-foreground">Enter the required medicine details and prescription requirement. Placeholder values cannot be used.</p>}
      <Button type="button" disabled={!ready || saved || saveDisabled} onClick={save}>{saving ? 'Saving product…' : product ? saveLabel || 'Save product details' : createLabel}</Button>
    </fieldset>
    {error && <p role="alert" className="text-destructive">{error}</p>}
    {saved && <p role="status">{savedMessage}</p>}
  </section>;
}

type NonMedicineKind = Exclude<PurchaseProductCatalog['productKind'], 'MEDICINE'>;

/**
 * @cc [owner:nareshshah139,label:product] purchase-kind-only-choice
 * Staff without product-edit permission MUST choose the kind themselves: nothing is preselected and no
 * other product field is asked for or sent. Choosing Medicine MUST NOT save and MUST say who can add
 * the missing details.
 */
export function PurchaseProductKind({ id, disabled, onSave }: {
  id: string;
  disabled: boolean;
  onSave: (productKind: NonMedicineKind) => Promise<string | null | undefined>;
}) {
  const [kind, setKind] = useState<ProductKind>('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const lock = useRef(false);
  const save = async () => {
    if (!kind || kind === 'MEDICINE' || disabled || lock.current) return;
    lock.current = true; setSaving(true); setError('');
    try {
      const message = await onSave(kind);
      if (message) setError(message);
    } catch { setError('Product save could not be confirmed. Check the invoice status and retry.'); }
    finally { lock.current = false; setSaving(false); }
  };
  return <section data-purchase-catalogue-editor aria-label="Choose saved product kind" className="space-y-3 border-t pt-3 text-sm">
    <fieldset disabled={disabled || saving} className="space-y-3">
      <div>
        <Label htmlFor={`${id}-kind`}>What kind of product is this?</Label>
        <NativeSelect id={`${id}-kind`} value={kind} className="mt-1 block w-full" onChange={event => { setKind(event.target.value as ProductKind); setError(''); }}>
          <option value="">Choose after checking the product label</option>
          <option value="COSMETIC">Cosmetic / skin care</option>
          <option value="CONSUMABLE">Other consumable</option>
          <option value="MEDICINE">Medicine</option>
        </NativeSelect>
      </div>
      {kind === 'MEDICINE' && <p>A colleague who can edit products must add the missing medicine details.</p>}
      {!!kind && kind !== 'MEDICINE' && <p className="text-muted-foreground">It will be saved as not a medicine, so no prescription is needed to sell it.</p>}
      <Button type="button" disabled={!kind || kind === 'MEDICINE'} onClick={save}>{saving ? 'Saving product…' : 'Save product kind and recheck invoice'}</Button>
    </fieldset>
    {error && <p role="alert" className="text-destructive">{error}</p>}
  </section>;
}
