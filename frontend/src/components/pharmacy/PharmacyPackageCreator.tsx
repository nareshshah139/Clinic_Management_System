'use client';

import { useEffect, useMemo, useState } from 'react';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { FREQUENCY_OPTIONS, DOSE_PATTERN_OPTIONS, inferFrequencyFromDosePattern, inferTimingFromDosePattern } from '@/lib/frequency';
import { apiClient } from '@/lib/api';
import { recordDrugView } from '@/lib/drug-views';
import { useToast } from '@/hooks/use-toast';
import { Plus, Search, Trash2 } from 'lucide-react';
import { prescriptionLabel } from '@/lib/prescription-labels';

interface Drug {
  id: string;
  name: string;
  price: number;
  manufacturerName: string;
  packSizeLabel: string;
  category?: string;
  dosageForm?: string;
  strength?: string;
}

interface PackageItemDraft {
  drug?: Drug;
  drugId?: string;
  quantity: number;
  dosage?: string;
  frequency?: string;
  duration?: string;
  instructions?: string;
}

interface PharmacyPackageCreatorProps {
  onCreated?: () => void;
  onCancel?: () => void;
}

export function PharmacyPackageCreator({ onCreated, onCancel }: PharmacyPackageCreatorProps) {
  const { toast } = useToast();

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState('Dermatology');
  const [subcategory, setSubcategory] = useState<string | undefined>(undefined);
  const [packagePrice, setPackagePrice] = useState<number>(0);
  const [discountPercent, setDiscountPercent] = useState<number>(0);
  const [duration, setDuration] = useState('');
  const [instructions, setInstructions] = useState('');
  const [indications, setIndications] = useState('');
  const [contraindications, setContraindications] = useState('');
  const [isPublic, setIsPublic] = useState(false);
  const [items, setItems] = useState<PackageItemDraft[]>([]);

  const [drugQuery, setDrugQuery] = useState('');
  const [drugResults, setDrugResults] = useState<Drug[]>([]);
  const [searching, setSearching] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  // Search drugs (debounced)
  useEffect(() => {
    const t = setTimeout(async () => {
      if (!drugQuery.trim()) {
        setDrugResults([]);
        return;
      }
      try {
        setSearching(true);
        const res: any = await apiClient.get('/drugs', { search: drugQuery, limit: 10, isActive: true, sortBy: 'recent' });
        const list: Drug[] = Array.isArray(res?.data) ? res.data : [];
        setDrugResults(list);
      } catch (e) {
        setDrugResults([]);
      } finally {
        setSearching(false);
      }
    }, 300);
    return () => clearTimeout(t);
  }, [drugQuery]);

  const originalPrice = useMemo(() => {
    return items.reduce((sum, it) => sum + (it.drug?.price || 0) * (it.quantity || 0), 0);
  }, [items]);

  const computedDiscount = useMemo(() => {
    if (originalPrice <= 0 || packagePrice <= 0) return 0;
    if (packagePrice >= originalPrice) return 0;
    return ((originalPrice - packagePrice) / originalPrice) * 100;
  }, [originalPrice, packagePrice]);

  const addItem = (drug: Drug) => {
    recordDrugView(drug.id);
    setItems(prev => [...prev, { drug, drugId: drug.id, quantity: 1 }]);
    setDrugQuery('');
    setDrugResults([]);
  };

  const removeItem = (idx: number) => {
    setItems(prev => prev.filter((_, i) => i !== idx));
  };

  const updateItem = (idx: number, patch: Partial<PackageItemDraft>) => {
    setItems(prev => prev.map((it, i) => (i === idx ? { ...it, ...patch } : it)));
  };

  const canSubmit = name.trim().length > 2 && packagePrice > 0 && items.length > 0;

  const submit = async () => {
    if (!canSubmit) {
      toast({ title: 'Missing details', description: 'Add a name, price, and at least one drug.', variant: 'destructive' });
      return;
    }
    try {
      setSubmitting(true);
      const payload = {
        name: name.trim(),
        description: description || undefined,
        category,
        subcategory: subcategory || undefined,
        packagePrice,
        discountPercent: discountPercent || 0,
        duration: duration || undefined,
        instructions: instructions || undefined,
        indications: indications || undefined,
        contraindications: contraindications || undefined,
        isPublic,
        items: items.map((it, index) => ({
          drugId: it.drugId as string,
          quantity: Math.max(1, it.quantity || 1),
          dosage: it.dosage || undefined,
          frequency: it.frequency || undefined,
          duration: it.duration || undefined,
          instructions: it.instructions || undefined,
          sequence: index + 1,
        })),
      };

      await apiClient.post('/pharmacy/packages', payload);
      toast({ title: 'Package created', description: `${name} created successfully.` });
      if (typeof window !== 'undefined') {
        const ev = new CustomEvent('pharmacy-dashboard-refresh');
        window.dispatchEvent(ev);
      }
      if (onCreated) onCreated();
    } catch (e: any) {
      toast({ title: 'Failed to create', description: e?.message || 'Error creating package', variant: 'destructive' });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="space-y-2">
          <Label htmlFor="pkg-name">Name</Label>
          <Input id="pkg-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Complete Acne Treatment Kit" />
        </div>
        <div className="space-y-2">
          <Label htmlFor="pkg-category">Category</Label>
          <Select value={category} onValueChange={setCategory}>
            <SelectTrigger id="pkg-category">
              <SelectValue placeholder="Select category" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="Dermatology">Dermatology</SelectItem>
              <SelectItem value="General">General</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-2">
          <Label htmlFor="pkg-subcategory">Subcategory (optional)</Label>
          <Input id="pkg-subcategory" value={subcategory || ''} onChange={(e) => setSubcategory(e.target.value || undefined)} placeholder="e.g. Acne Treatment" />
        </div>
        <div className="space-y-2">
          <Label htmlFor="pkg-price">Package Price (₹)</Label>
          <Input id="pkg-price" type="number" value={packagePrice} onChange={(e) => setPackagePrice(parseFloat(e.target.value) || 0)} min={0} />
        </div>
        <div className="space-y-2">
          <Label htmlFor="pkg-discount">Discount % (optional)</Label>
          <Input id="pkg-discount" type="number" value={discountPercent} onChange={(e) => setDiscountPercent(parseFloat(e.target.value) || 0)} min={0} max={100} />
        </div>
        <div className="space-y-2">
          <Label htmlFor="pkg-duration">Duration (optional)</Label>
          <Input id="pkg-duration" value={duration} onChange={(e) => setDuration(e.target.value)} placeholder="e.g. 8 weeks" />
        </div>
      </div>

      <div className="space-y-2">
        <Label htmlFor="pkg-description">Description (optional)</Label>
        <Textarea id="pkg-description" value={description} onChange={(e) => setDescription(e.target.value)} rows={2} />
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="space-y-2">
          <Label htmlFor="pkg-indications">Indications (optional)</Label>
          <Textarea id="pkg-indications" value={indications} onChange={(e) => setIndications(e.target.value)} rows={2} />
        </div>
        <div className="space-y-2">
          <Label htmlFor="pkg-contraindications">Contraindications (optional)</Label>
          <Textarea id="pkg-contraindications" value={contraindications} onChange={(e) => setContraindications(e.target.value)} rows={2} />
        </div>
      </div>

      {/* Drug search and selection */}
      <div className="space-y-3">
        <Label htmlFor="pkg-drug-search">Add drugs</Label>
        <div className="relative">
          <Search className="absolute left-2 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input id="pkg-drug-search" autoComplete="off" className="pl-8" placeholder="Search drugs by name or ingredient..." value={drugQuery} onChange={(e) => setDrugQuery(e.target.value)} />
        </div>
        {drugResults.length > 0 && (
          <div className="max-h-48 overflow-auto border rounded-md p-2">
            {drugResults.map((d) => (
              <div key={d.id} className="flex items-center justify-between py-1" onDoubleClick={() => addItem(d)}>
                <div className="text-sm">
                  <div className="font-medium">{d.name}</div>
                  <div className="text-xs text-muted-foreground">₹{d.price} • {d.manufacturerName} • {d.packSizeLabel}</div>
                </div>
                <Button size="sm" variant="outline" onClick={() => addItem(d)}>
                  <Plus className="h-4 w-4 mr-1" /> Add
                </Button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Items table */}
      {items.length > 0 && (
        <Card className="gap-0 py-0">
          <CardContent className="p-3 space-y-2">
            {items.map((it, idx) => (
              <div key={idx} className="grid grid-cols-1 md:grid-cols-5 gap-2 items-center">
                <div className="text-sm">
                  <div className="font-medium">{it.drug?.name}</div>
                  <div className="text-xs text-muted-foreground">₹{it.drug?.price} • {it.drug?.manufacturerName}</div>
                </div>
                <div>
                  <Label className="text-xs">Qty</Label>
                  <Input type="number" min={1} value={it.quantity} onChange={(e) => updateItem(idx, { quantity: Math.max(1, parseInt(e.target.value || '1', 10)) })} />
                </div>
                <div>
                  <Label className="text-xs">Dosage</Label>
                  <Input value={it.dosage || ''} onChange={(e) => updateItem(idx, { dosage: e.target.value })} placeholder="e.g. Apply at night" />
                </div>
                <div>
                  <Label className="text-xs">Pattern</Label>
                  <Select value={(it as any).dosePattern || ''} onValueChange={(v: string) => {
                    const inferred = inferFrequencyFromDosePattern(v);
                    const inferredTiming = inferTimingFromDosePattern(v);
                    const patch: any = { dosePattern: v };
                    if (inferred) patch.frequency = inferred;
                    if (!it.instructions && inferredTiming) patch.instructions = inferredTiming;
                    updateItem(idx, patch);
                  }}>
                    <SelectTrigger><SelectValue placeholder="0-1-0 / q8h / prn" /></SelectTrigger>
                    <SelectContent>
                      {DOSE_PATTERN_OPTIONS.map((p) => (
                        <SelectItem key={p} value={p}>{p.toUpperCase()}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label className="text-xs">Frequency</Label>
                  <Select value={it.frequency || ''} onValueChange={(v: string) => updateItem(idx, { frequency: v })}>
                    <SelectTrigger><SelectValue placeholder="Select frequency" /></SelectTrigger>
                    <SelectContent>
                      {FREQUENCY_OPTIONS.map((f) => (
                        <SelectItem key={f} value={f}>{prescriptionLabel('frequency', f)}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="flex items-end justify-between gap-2">
                  <div className="flex-1">
                    <Label className="text-xs">Duration</Label>
                    <Input value={it.duration || ''} onChange={(e) => updateItem(idx, { duration: e.target.value })} placeholder="e.g. 4 weeks" />
                  </div>
                  <Button variant="ghost" size="icon" onClick={() => removeItem(idx)} title="Remove">
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {/* Price summary */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div>
          <Label>Original price (auto)</Label>
          <Input value={originalPrice.toFixed(2)} disabled />
        </div>
        <div>
          <Label>Computed discount %</Label>
          <Input value={computedDiscount.toFixed(2)} disabled />
        </div>
        <div className="flex items-end justify-end gap-2">
          <Button variant="outline" onClick={onCancel} disabled={submitting}>Cancel</Button>
          <Button onClick={submit} disabled={!canSubmit || submitting}>
            {submitting ? 'Creating…' : 'Create Package'}
          </Button>
        </div>
      </div>
    </div>
  );
} 