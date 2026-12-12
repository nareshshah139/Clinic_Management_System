'use client';

import { useEffect, useState } from 'react';
import { apiClient } from '@/lib/api';
import { gstinOf } from '@/lib/gstin';

export const CLINIC_DETAILS_CHANGED = 'clinic-details-changed';

export function useClinicGstin(branchId: string | undefined) {
  const [gstin, setGstin] = useState('');
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    setGstin('');
    if (!branchId) return;
    let live = true;
    Promise.resolve().then(() => apiClient.getClinicDetails(branchId))
      .then(details => { if (live) setGstin(gstinOf(details?.gstNumber)); })
      .catch(() => { if (live) setGstin(''); });
    return () => { live = false; };
  }, [branchId, revision]);

  useEffect(() => {
    const saved = (event: Event) => {
      if ((event as CustomEvent).detail?.branchId === branchId) setRevision(value => value + 1);
    };
    window.addEventListener(CLINIC_DETAILS_CHANGED, saved);
    return () => window.removeEventListener(CLINIC_DETAILS_CHANGED, saved);
  }, [branchId]);

  return gstin;
}
