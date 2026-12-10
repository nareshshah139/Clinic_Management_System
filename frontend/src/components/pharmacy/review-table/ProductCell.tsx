"use client";
import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";
import type { CatalogueResolution } from "@/lib/purchase-invoice-catalogue";
import type { MasterCandidate, MasterMatch } from "@/lib/purchase-invoice-types";
import type { CosmeticCreateGroup } from "@/lib/purchase-product-kind";
import { CHIP, FIX_BUTTON, ReviewCell } from "./ReviewCell";

const SMALL_BUTTON =
  "inline-flex min-h-[1.65em] h-auto items-center whitespace-nowrap rounded-[5px] border bg-background px-1.5 text-[calc(0.71875rem+var(--app-text-increase))] font-medium hover:bg-accent @max-[64em]:min-h-8 @max-[64em]:text-[calc(0.75rem+var(--app-text-increase))]";

type ProductCellProps = {
  cell: ComponentProps<typeof ReviewCell>;
  resolution: CatalogueResolution | undefined;
  match?: MasterMatch;
  /** The cosmetic group this line belongs to, while its product is not in inventory. */
  group?: CosmeticCreateGroup;
  mismatch?: string;
  canCreate: boolean;
  canEdit: boolean;
  onCreateCosmetic?: (group: CosmeticCreateGroup) => void;
  onCreateNew?: () => void;
  onConfirmMatch?: (candidate: MasterCandidate) => void;
  /** Opens the saved product's form on its first missing field; the table's own detail opens first. */
  onCompleteDetails?: () => void;
  checking?: boolean;
  /** A settled bill: the catalogue is not checked again, so the cell shows only the product as saved. */
  settled?: boolean;
  onOpenDetail: () => void;
};

/**
 * @cc [owner:nareshshah139,label:product] purchase-cosmetic-create-shortcut
 * A one-press product kind MAY be offered only for a line whose HSN is in headings 3303 to 3307 and
 * whose server answer is CREATE_NEW with no candidate, or REVIEW_MATCHES whose every candidate has a
 * different name and was created on this bill for another line. The label MUST name the kind, and a
 * candidate MUST stay shown with Confirm Match beside it. A line with a missing or other HSN, a
 * candidate saved before this bill or with the same name, or another server answer MUST get none.
 */
/**
 * @cc [owner:nareshshah139,label:product] purchase-create-for-identical-lines
 * Lines MAY share one create only when product name, pack, unit and manufacturer are identical after
 * trimming and case folding. A group label MUST name every line it covers, and a line that differs in
 * any of those four MUST NOT join the group. The function MUST NOT change its input.
 */
/**
 * @cc [owner:nareshshah139,label:product] review-product-cell-explicit
 * The product cell MUST show the line's catalogue state in words. Creating, confirming a saved product or choosing a
 * kind MUST happen only on the reviewer's click, never on load, and a CREATE_NEW answer MUST NOT show a suggested saved
 * product or Confirm Match.
 */
export function ProductCell(props: ProductCellProps) {
  const { resolution, match, group } = props;
  const state = resolution?.state ?? "unchecked";
  const best = match && match.recommendedAction !== "CREATE_NEW" && state !== "ready" ? match.candidates[0] : undefined;
  const hot = props.cell.view.hot || state !== "ready";
  if (props.settled) return <ReviewCell {...props.cell} hot={false} />;
  return (
    <div className="min-w-0 @min-[64em]:block @max-[64em]:contents">
      <ReviewCell {...props.cell} hot={hot} className={cn(props.cell.className, hot && "@min-[64em]:rounded-b-none")} />
      <div className={cn("flex flex-wrap items-center gap-x-1.5 gap-y-[3px] px-[5px] pb-1 text-[calc(0.71875rem+var(--app-text-increase))] @max-[64em]:order-[31] @max-[64em]:basis-full @max-[64em]:pl-6", hot && "@min-[64em]:rounded-b-[5px] @min-[64em]:bg-destructive-soft @min-[64em]:shadow-[inset_0_-1px_0_0_var(--destructive-border),inset_1px_0_0_0_var(--destructive-border),inset_-1px_0_0_0_var(--destructive-border)]")}>
        {state === "unchecked" && <span className="text-muted-foreground">{props.checking === false ? "Not checked against inventory yet" : "Checking inventory…"}</span>}
        {state === "missing" && <span className={cn(CHIP, "bg-destructive text-destructive-foreground")}>Not in inventory</span>}
        {state === "ambiguous" && <span className={cn(CHIP, "bg-destructive text-destructive-foreground")}>More than one saved product could be this one</span>}
        {state === "incomplete" && <>
          <span className={cn(CHIP, "bg-destructive text-destructive-foreground")}>Saved product is missing details</span>
          <button type="button" tabIndex={-1} className={SMALL_BUTTON} onClick={() => { props.onOpenDetail(); props.onCompleteDetails?.(); }}>Complete details</button>
        </>}
        {resolution?.state === "ready" && <span className={cn(CHIP, "max-w-full whitespace-normal [overflow-wrap:anywhere] bg-info-soft text-info-text")}>In inventory · {resolution.product.name}</span>}
        {props.mismatch && <span role="alert" className="text-destructive-text">{props.mismatch}</span>}
        {best && <>
          <span className="text-muted-foreground">{match?.matchLabel || "Possible match"}: {[best.drug.name, best.drug.packSizeLabel, best.drug.manufacturerName].filter(Boolean).join(" · ")}</span>
          {props.canEdit && props.onConfirmMatch && <button type="button" tabIndex={-1} className={SMALL_BUTTON} onClick={() => props.onConfirmMatch?.(best)}>Confirm Match</button>}
        </>}
        {state === "missing" && props.canCreate && group && props.onCreateCosmetic && (
          <button type="button" tabIndex={-1} className={FIX_BUTTON} title={group.hint} onClick={() => props.onCreateCosmetic?.(group)}>{group.label}</button>
        )}
        {state === "missing" && props.canCreate && (
          <button type="button" tabIndex={-1} className={SMALL_BUTTON} onClick={() => { props.onOpenDetail(); props.onCreateNew?.(); }}>Create new item</button>
        )}
      </div>
    </div>
  );
}
