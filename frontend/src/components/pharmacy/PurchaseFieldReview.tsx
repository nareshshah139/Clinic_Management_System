'use client';

import { createContext, useContext } from 'react';
import { ReviewStatus, reviewColors, type ReviewTone } from '@/components/ui/ReviewStatus';

export {
  confirmPurchaseChecks, pendingPurchaseOcrFlags, purchaseCheckInvalid, purchaseCheckSnapshot, purchaseExpiryInvalid,
  type PurchaseCheckedFields,
} from '@/lib/purchase-field-review';

export const PurchaseFieldReviewContext = createContext<Record<string, ReviewTone>>({});
export const usePurchaseFieldTone = (id: string) => useContext(PurchaseFieldReviewContext)[id];
export { reviewColors };

export function PurchaseFieldStatus({ id }: { id: string }) {
  const tone = usePurchaseFieldTone(id);
  return tone ? <ReviewStatus id={`${id}-review-state`} tone={tone} /> : null;
}
