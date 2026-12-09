'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { apiClient } from '@/lib/api';

export type PurchaseSupplier = { id: string; name: string; gstNumber: string | null; creditDays?: number | null; updatedAt?: string };

export const supplierIdentity = (value: string) => value.toUpperCase().replace(/[^A-Z0-9]/g, '');
export const supplierGstin = (value: string | null) => (value || '').trim().toUpperCase();

export function usePurchaseSuppliers(enabled: boolean) {
  const [suppliers, setSuppliers] = useState<PurchaseSupplier[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const mounted = useRef(false);
  const reload = useCallback(async () => {
    if (!enabled) return;
    setLoading(true);
    setLoadError(false);
    try {
      const rows = await apiClient.get<PurchaseSupplier[]>('/pharmacy/purchase-invoices/suppliers');
      if (!Array.isArray(rows)) throw new Error('Invalid supplier list');
      if (mounted.current) { setSuppliers(rows); setLoaded(true); }
    } catch {
      if (mounted.current) setLoadError(true);
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, [enabled]);
  useEffect(() => { mounted.current = true; void reload(); return () => { mounted.current = false; }; }, [reload]);
  const create = useCallback(async (name: string, gstNumber: string) => {
    const saved = await apiClient.post<PurchaseSupplier>('/pharmacy/purchase-invoices/suppliers', { name: name.trim(), gstNumber: supplierGstin(gstNumber), verified: true });
    if (!saved?.id || supplierIdentity(saved.name) !== supplierIdentity(name) || supplierGstin(saved.gstNumber) !== supplierGstin(gstNumber)) {
      throw new Error('The save response could not be confirmed. Retry saving to retrieve the existing supplier.');
    }
    if (mounted.current) setSuppliers(current => [...current.filter(supplier => supplier.id !== saved.id), saved].sort((a, b) => a.name.localeCompare(b.name)));
    return saved;
  }, []);
  return { suppliers, loading, loadError, loaded, reload, setSuppliers, create };
}

export type PurchaseSupplierDirectory = ReturnType<typeof usePurchaseSuppliers>;
