"use client";
import { useId, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { pageTransform, type RowCrop as Crop } from "@/lib/purchase-invoice-source";
import type { SourcePageImage } from "../usePurchaseSource";

type Rect = { x: number; y: number; width: number; height: number };
const NOTE = "text-[calc(0.71875rem+var(--app-text-increase))] text-muted-foreground";
const BUTTON = "inline-flex min-h-[2.4em] h-auto items-center whitespace-nowrap rounded-md border px-2.5 text-[calc(0.78125rem+var(--app-text-increase))] font-medium @max-[64em]:min-h-10";

function Strip({ crop, view, url, label, children }: { crop: Crop; view: Rect; url: string; label: string; children?: ReactNode }) {
  const clip = useId().replace(/[^\w-]/g, "");
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`${view.x} ${view.y} ${view.width} ${view.height}`}
      preserveAspectRatio="xMidYMid meet"
      style={{ aspectRatio: `${view.width} / ${view.height}`, maxWidth: `${Math.round(view.width * 1.35)}px` }}
      className="block h-auto w-full rounded-[3px] bg-muted @max-[64em]:max-w-none"
    >
      <clipPath id={clip}><rect {...view} /></clipPath>
      <g clipPath={`url(#${clip})`}>
        <g transform={pageTransform(crop.rotation, crop.width, crop.height)}>
          <image href={url} width={crop.width} height={crop.height} />
          {children}
        </g>
      </g>
    </svg>
  );
}

type RowCropProps = {
  /** "Line 3", "Bill header" or "Totals". */
  name: string;
  crop: Crop | undefined;
  image: SourcePageImage | undefined;
  addedByHand?: boolean;
  compare?: ReactNode;
  /** Open checks that block this row's Verify, named. */
  blockers: readonly string[];
  verified: boolean;
  /** Whether another row still needs verification after this one. */
  next: boolean;
  /** Absent for the computed totals, which are never verified by a click. */
  onVerify?: () => void;
  onClose: () => void;
  /** Opens the whole bill centred on this row. */
  onShowWhole?: () => void;
  id?: string;
  className?: string;
};

/**
 * @cc [owner:nareshshah139,label:product] purchase-row-crop-honest
 * A precise crop MUST outline the row's boxes and MUST NOT mark them as matched or verified. An approximate crop MUST
 * be labelled approximate and MUST NOT mark any row. When `rowCrop` returns nothing the crop MUST show the
 * no-reliable-location line. Rows added by hand MUST say that nothing on the scan corresponds. Viewing a crop MUST NOT
 * change values. Matches the bill · verify MUST be the same Verify, blocked by the same open checks.
 */
/**
 * @cc [owner:nareshshah139,label:product] purchase-crop-click-shows-field
 * Clicking a crop MUST show its row in the whole-bill viewer, on the row's page and centred, even when that row was
 * shown before and the reviewer has since browsed to another page.
 */
export function RowCrop({ name, crop, image, addedByHand, compare, blockers, verified, next, onVerify, onClose, onShowWhole, id, className }: RowCropProps) {
  const lower = name.charAt(0).toLowerCase() + name.slice(1);
  let body: ReactNode;
  if (addedByHand) body = <p className={cn(NOTE, "p-2")}>This line was added by hand. There is nothing on the scan to compare it with.</p>;
  else if (!crop) body = <p className={cn(NOTE, "p-2")}>No reliable printed location — compare with the original</p>;
  else if (image?.status === "error") body = <p className={cn(NOTE, "p-2")}>Could not load this page of the original — compare with the original</p>;
  else if (image?.status !== "ready") body = <p className={cn(NOTE, "flex min-h-24 items-center justify-center")}>Loading the scan…</p>;
  else if (crop.kind === "precise") {
    body = (
      <Strip crop={crop} view={crop.view} url={image.url} label={`Where the scan read ${lower}`}>
        {crop.boxes.map((box, index) => (
          <rect key={index} data-crop-box="" {...box} fill="none" stroke="var(--warning)" strokeWidth={2} vectorEffect="non-scaling-stroke" />
        ))}
      </Strip>
    );
  } else {
    body = <>
      {crop.headings && <Strip crop={crop} view={crop.headings} url={image.url} label="Column headings" />}
      <Strip crop={crop} view={crop.band} url={image.url} label={`The rows around ${lower}`} />
    </>;
  }
  const footnote = !onVerify ? "Totals turn green on their own when every amount agrees with the bill."
    : blockers.length ? `Resolve first: ${blockers.join(", ")}`
    : verified ? "Verified." : "Compare every cell in this row with the crop. Fix any that differ.";
  return (
    <div id={id} role="region" aria-label={`${name} crop`} className={cn("rounded-[10px] border border-foreground bg-background px-2.5 pt-2 pb-2.5 @max-[64em]:border-border @max-[64em]:p-1.5", className)}>
      <div className="mb-1.5 flex flex-wrap items-center gap-2 text-[calc(0.78125rem+var(--app-text-increase))]">
        <b className="font-semibold">{name} · where the scan read it</b>
        {crop?.kind === "approximate" && !addedByHand && (
          <span className="inline-flex min-h-[1.6em] items-center rounded-[5px] border border-warning-border bg-warning-soft px-1.5 text-[calc(0.71875rem+var(--app-text-increase))] font-semibold text-warning-text">approximate</span>
        )}
        {crop && !addedByHand && <span className={NOTE}>{crop.kind === "approximate" ? "This band shows the row with the rows around it. Find the row by its values." : "Outlined: where the scan read this row."}</span>}
      </div>
      {crop && !addedByHand && image?.status === "ready" && onShowWhole
        ? <button type="button" aria-label={`Show ${lower} on the whole bill`} className="flex w-full cursor-zoom-in flex-col gap-[3px] overflow-hidden rounded-md bg-foreground/85 p-[3px]" onClick={onShowWhole}>{body}</button>
        : <div className="flex flex-col gap-[3px] overflow-hidden rounded-md bg-foreground/85 p-[3px]">{body}</div>}
      {compare && <p className={cn(NOTE, "mt-1.5")}>{compare}</p>}
      <div className="mt-2 flex flex-wrap items-center gap-2 text-[calc(0.75rem+var(--app-text-increase))] text-muted-foreground">
        <span className="mr-auto">{footnote}</span>
        <button type="button" className={cn(BUTTON, "bg-background hover:bg-accent")} onClick={onClose}>Close</button>
        {onVerify && (
          <button type="button" className={cn(BUTTON, "border-primary bg-primary text-primary-foreground hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45 @max-[64em]:flex-1 @max-[64em]:justify-center")} disabled={!!blockers.length || verified} onClick={onVerify}>
            Matches the bill · verify{next ? " and next" : ""}
          </button>
        )}
      </div>
    </div>
  );
}
