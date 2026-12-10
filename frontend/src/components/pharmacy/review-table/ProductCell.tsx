"use client";
import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";
import type { CatalogueResolution } from "@/lib/purchase-invoice-catalogue";
import type { MasterCandidate, MasterMatch } from "@/lib/purchase-invoice-types";
import type { CosmeticCreateGroup } from "@/lib/purchase-product-kind";
import { CHIP, FIX_BUTTON, ReviewCell } from "./ReviewCell";

const SMALL_BUTTON =
  "inline-flex h-[19px] items-center whitespace-nowrap rounded-[5px] border bg-background px-1.5 text-[11.5px] font-medium hover:bg-accent max-[720px]:h-8 max-[720px]:text-[12px]";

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
  onOpenDetail: () => void;
};

/**
 * @cc [owner:nareshshah139,label:product] purchase-cosmetic-create-shortcut
 * A one-press product kind MAY be offered only for a line whose HSN is in headings 3303 to 3307 and
 * whose server answer is CREATE_NEW with no candidate. The label MUST name the kind. A line with a
 * missing or other HSN, any candidate, or another server answer MUST get none, so medicines never do.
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
  return (
    <div className="min-w-0 min-[720px]:block max-[720px]:contents">
      <ReviewCell {...props.cell} hot={hot} className={cn(props.cell.className, hot && "min-[720px]:rounded-b-none")} />
      <div className={cn("flex flex-wrap items-center gap-x-1.5 gap-y-[3px] px-[5px] pb-1 text-[11.5px] max-[720px]:order-[31] max-[720px]:basis-full max-[720px]:pl-6", hot && "min-[720px]:rounded-b-[5px] min-[720px]:bg-destructive-soft min-[720px]:shadow-[inset_0_-1px_0_0_var(--destructive-border),inset_1px_0_0_0_var(--destructive-border),inset_-1px_0_0_0_var(--destructive-border)]")}>
        {state === "unchecked" && <span className="text-muted-foreground">Checking inventory…</span>}
        {state === "missing" && <span className={cn(CHIP, "bg-destructive text-destructive-foreground")}>Not in inventory</span>}
        {state === "ambiguous" && <span className={cn(CHIP, "bg-destructive text-destructive-foreground")}>More than one saved product could be this one</span>}
        {state === "incomplete" && <>
          <span className={cn(CHIP, "bg-destructive text-destructive-foreground")}>Saved product is missing details</span>
          <button type="button" tabIndex={-1} className={SMALL_BUTTON} onClick={props.onOpenDetail}>Complete details</button>
        </>}
        {resolution?.state === "ready" && <span className={cn(CHIP, "max-w-full truncate bg-info-soft text-info-text")}>In inventory · {resolution.product.name}</span>}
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
