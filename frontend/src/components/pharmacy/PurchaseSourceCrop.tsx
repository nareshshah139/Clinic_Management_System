"use client";
import { useContext, useEffect, useId } from "react";
import { pageTransform, sourceCrop } from "@/lib/purchase-invoice-source";
import { PurchaseSourceContext } from "./PurchaseSourcePreview";
import { usePurchaseSource } from "./usePurchaseSource";

const FRAME = "block w-full min-w-[280px] max-w-xl rounded-md bg-muted ring-1 ring-border";
const THUMB = "block w-40 max-w-full rounded-md bg-muted ring-1 ring-border";
const NOTE = "text-xs text-muted-foreground";

/**
 * @cc [owner:nareshshah139,label:product] purchase-crop-click-shows-field
 * Clicking a crop MUST show its field in the original-invoice preview, on the field's page and centred, even when
 * that field is already selected and the reviewer has since browsed to another page.
 */
/**
 * @cc [owner:nareshshah139,label:product] purchase-fix-evidence-honest
 * A crop MUST come only from a retained-page region that `sourceRegion` resolves for that field and MUST say it is
 * approximate. It MUST be outlined, never marked as matched or verified. Missing, ambiguous or overlapping geometry
 * MUST show the no-reliable-location line. It MUST NOT change picks or values.
 */
export function PurchaseSourceCrop({
  targetId,
  label,
  compact = false,
}: {
  targetId: string | undefined;
  label: string;
  compact?: boolean;
}) {
  const context = useContext(PurchaseSourceContext);
  const documentId = context.enabled ? context.documentId : undefined;
  const source = usePurchaseSource(documentId);
  const clip = useId().replace(/[^\w-]/g, "");
  const target = context.targets?.find((item) => item.id === targetId);
  const crop = documentId ? sourceCrop(source.map, target, documentId) : undefined;
  const page = crop?.page;
  const { loadPage, requestFocus } = source;
  useEffect(() => {
    if (page) loadPage(page);
  }, [page, loadPage]);
  if (!documentId || source.loading) return null;
  if (!crop || !target)
    return (
      <p className={NOTE}>
        No reliable printed location — compare with the original
      </p>
    );
  const image = source.pages[crop.page];
  if (image?.status === "error")
    return (
      <p className={NOTE}>
        Could not load this page of the original — compare with the original
      </p>
    );
  return (
    <figure className={compact ? "flex flex-wrap items-center gap-x-2 gap-y-1" : "space-y-1"}>
      <figcaption className={NOTE}>
        Where the scan read this · approximate
      </figcaption>
      {image?.status === "ready" ? (
        <button
          type="button"
          title="Show on original invoice"
          onClick={() => {
            context.select(target.id);
            requestFocus();
          }}
          style={{ width: compact ? `min(160px, ${40 * crop.view.width / crop.view.height}px)` : `min(100%, calc(var(--crop-max) * ${crop.view.width / crop.view.height}))` }}
          className={`${compact ? THUMB : `${FRAME} [--crop-max:120px] sm:[--crop-max:160px]`} overflow-hidden focus-visible:outline-2 focus-visible:outline-offset-2`}
        >
          <svg
            role="img"
            aria-label={`Where the scan read ${label}`}
            viewBox={`${crop.view.x} ${crop.view.y} ${crop.view.width} ${crop.view.height}`}
            preserveAspectRatio="xMidYMid meet"
            className={compact ? "block h-auto max-h-10 w-full" : "block h-auto max-h-[var(--crop-max)] min-h-24 w-full"}
          >
            <clipPath id={clip}>
              <rect {...crop.view} />
            </clipPath>
            <g clipPath={`url(#${clip})`}>
              <g transform={pageTransform(crop.rotation, crop.width, crop.height)}>
                <image href={image.url} width={crop.width} height={crop.height} />
                <rect
                  {...crop.box}
                  fill="none"
                  stroke="var(--warning)"
                  strokeWidth={2}
                  vectorEffect="non-scaling-stroke"
                />
              </g>
            </g>
          </svg>
        </button>
      ) : (
        <div className={`${compact ? THUMB : FRAME} flex ${compact ? "h-10" : "min-h-24"} items-center justify-center ${NOTE}`}>
          Loading the scan…
        </div>
      )}
    </figure>
  );
}
