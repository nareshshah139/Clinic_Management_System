export type SourceBox = [number, number, number, number, number];
export type PurchaseSourceMap = {
  version: 1;
  pages: { page: number; width: number; height: number; rotation: number }[];
  headers: Record<string, { value: string; box: SourceBox }>;
  rows: {
    index: number;
    values: Record<string, string>;
    regions: Record<string, SourceBox>;
  }[];
};
export type SourceTarget = {
  id: string;
  field: string;
  label: string;
  value: string;
  sourceRef?: string;
  row?: Record<string, string>;
};
const normalize = (value: unknown) =>
  String(value ?? "")
    .toUpperCase()
    .replace(/\s+/g, "");
export function sourceRegion(
  map: PurchaseSourceMap | null,
  target: SourceTarget | undefined,
  documentId: string,
) {
  if (!map || !target) return;
  if (!target.row) return map.headers[target.field];
  let row;
  if (target.sourceRef) {
    const [id, index] = target.sourceRef.split(":");
    if (id !== documentId) return;
    row = map.rows.find((row) => row.index === Number(index));
  } else {
    // Older saved rows have no source reference. Only link an unambiguous match;
    // never use the current array index after rows have been removed/reordered.
    const matches = map.rows.filter(
      (row) =>
        normalize(row.values.batchNumber) ===
          normalize(target.row?.batchNumber) && !!row.values.batchNumber,
    );
    if (matches.length === 1) row = matches[0];
    else {
      const exact = matches.filter(
        (row) =>
          normalize(row.values.productName) ===
            normalize(target.row?.productName) &&
          normalize(row.values.packSize) === normalize(target.row?.packSize),
      );
      if (exact.length === 1) row = exact[0];
    }
  }
  const box = row?.regions[target.field];
  return box
    ? { box, value: row!.values[target.field], rowIndex: row!.index }
    : undefined;
}
type Rect = { x: number; y: number; width: number; height: number };
export type SourceCrop = {
  page: number;
  rotation: 0 | 90 | 180 | 270;
  width: number;
  height: number;
  box: Rect;
  view: Rect;
};
const CROP_MARGIN = { across: 1, down: 2 };
const OVERLAP_LIMIT = 0.25;
function overlapsNeighbour(
  map: PurchaseSourceMap,
  rowIndex: number,
  field: string,
  box: SourceBox,
  sideways: boolean,
) {
  const [downFrom, downTo, acrossFrom, acrossTo] = sideways ? [1, 3, 2, 4] : [2, 4, 1, 3];
  return [rowIndex - 1, rowIndex + 1].some((index) => {
    const other = map.rows.find((row) => row.index === index)?.regions[field];
    if (!other || other[0] !== box[0]) return false;
    const across = Math.min(box[acrossTo], other[acrossTo]) - Math.max(box[acrossFrom], other[acrossFrom]);
    const down = Math.min(box[downTo], other[downTo]) - Math.max(box[downFrom], other[downFrom]);
    const shorter = Math.min(box[downTo] - box[downFrom], other[downTo] - other[downFrom]);
    return across > 0 && down > OVERLAP_LIMIT * shorter;
  });
}
export function pageTransform(
  rotation: number,
  width: number,
  height: number,
) {
  return rotation === 90
    ? `translate(${height} 0) rotate(90)`
    : rotation === 180
      ? `translate(${width} ${height}) rotate(180)`
      : rotation === 270
        ? `translate(0 ${width}) rotate(270)`
        : undefined;
}
/**
 * @cc [owner:nareshshah139,label:product] purchase-source-crop-unambiguous
 * A crop MUST be offered only for a region that `sourceRegion` resolves on a page the map describes, with a box
 * that has area. For a line field it MUST NOT be offered when the same field's box on the previous or next row,
 * on the same page, shares its column and overlaps it by more than a quarter of the shorter box's height as the
 * page is displayed. Boxes keep the supplied image orientation, so on a page turned 90 or 270 degrees that height
 * is the box's x extent and the column is its y extent. It MUST return nothing, never a guessed box, when any of
 * that fails.
 */
export function sourceCrop(
  map: PurchaseSourceMap | null,
  target: SourceTarget | undefined,
  documentId: string,
): SourceCrop | undefined {
  const region = sourceRegion(map, target, documentId);
  if (!map || !target || !region) return;
  const [pageNumber, x1, y1, x2, y2] = region.box;
  const page = map.pages.find((item) => item.page === pageNumber);
  if (!page || ![x1, y1, x2, y2].every(Number.isFinite) || x2 <= x1 || y2 <= y1)
    return;
  const rotation = ([90, 180, 270] as const).find((turn) => turn === page.rotation) ?? 0;
  if (
    "rowIndex" in region &&
    overlapsNeighbour(map, region.rowIndex, target.field, region.box, rotation === 90 || rotation === 270)
  )
    return;
  const { width, height } = page;
  const box = {
    x: (x1 * width) / 1000,
    y: (y1 * height) / 1000,
    width: ((x2 - x1) * width) / 1000,
    height: ((y2 - y1) * height) / 1000,
  };
  const turn = (x: number, y: number): [number, number] =>
    rotation === 90
      ? [height - y, x]
      : rotation === 180
        ? [width - x, height - y]
        : rotation === 270
          ? [y, width - x]
          : [x, y];
  const [ax, ay] = turn(box.x, box.y),
    [bx, by] = turn(box.x + box.width, box.y + box.height);
  const shown = {
    x: Math.min(ax, bx),
    y: Math.min(ay, by),
    width: Math.abs(bx - ax),
    height: Math.abs(by - ay),
  };
  const [shownWidth, shownHeight] =
    rotation === 90 || rotation === 270 ? [height, width] : [width, height];
  const left = Math.max(0, shown.x - CROP_MARGIN.across * shown.width),
    right = Math.min(shownWidth, shown.x + (1 + CROP_MARGIN.across) * shown.width),
    top = Math.max(0, shown.y - CROP_MARGIN.down * shown.height),
    bottom = Math.min(shownHeight, shown.y + (1 + CROP_MARGIN.down) * shown.height);
  return {
    page: pageNumber,
    rotation,
    width,
    height,
    box,
    view: { x: left, y: top, width: right - left, height: bottom - top },
  };
}
export type RowCrop =
  | {
      kind: "precise";
      page: number;
      rotation: 0 | 90 | 180 | 270;
      width: number;
      height: number;
      boxes: Rect[];
      view: Rect;
    }
  | {
      kind: "approximate";
      page: number;
      rotation: 0 | 90 | 180 | 270;
      width: number;
      height: number;
      band: Rect;
      headings?: Rect;
    };
export type RowCropLine = { sourceRef?: string; row: Record<string, string> };
const BAND_ROWS = 6;
const HEADING_ROWS = 4;
const BAND_SIDE_PAD = 0.05;
const turnRect = (rect: Rect, rotation: number, width: number, height: number): Rect => {
  const turn = (x: number, y: number): [number, number] =>
    rotation === 90
      ? [height - y, x]
      : rotation === 180
        ? [width - x, height - y]
        : rotation === 270
          ? [y, width - x]
          : [x, y];
  const [ax, ay] = turn(rect.x, rect.y),
    [bx, by] = turn(rect.x + rect.width, rect.y + rect.height);
  return { x: Math.min(ax, bx), y: Math.min(ay, by), width: Math.abs(bx - ax), height: Math.abs(by - ay) };
};
const hull = (rects: Rect[]): Rect => {
  const x = Math.min(...rects.map((r) => r.x)),
    y = Math.min(...rects.map((r) => r.y));
  return {
    x,
    y,
    width: Math.max(...rects.map((r) => r.x + r.width)) - x,
    height: Math.max(...rects.map((r) => r.y + r.height)) - y,
  };
};
/**
 * @cc [owner:nareshshah139,label:product] purchase-source-crop-unambiguous
 * A row crop MUST come only from regions that `sourceRegion` resolves on one page the map describes, with boxes that
 * have area. When no field box of a line overlaps the same field's box on the previous or next row by more than a
 * quarter of the shorter box's height as displayed, the crop MUST frame those boxes. When one does overlap, the crop
 * MAY instead show the row's band of the page across the table's width, with a strip of the column headings above the
 * first row, and MUST then be labelled approximate and MUST NOT mark one row as the match. Boxes keep the supplied
 * image orientation, so on a page turned 90 or 270 degrees height means x extent. The crop MUST return nothing,
 * never a guessed region, when no region resolves.
 */
export function rowCrop(
  map: PurchaseSourceMap | null,
  line: RowCropLine,
  documentId: string,
): RowCrop | undefined {
  if (!map) return;
  const found = Object.keys(LINE_SOURCE_IDS).flatMap((field) => {
    const target: SourceTarget = { id: field, field, label: field, value: "", sourceRef: line.sourceRef, row: line.row };
    const region = sourceRegion(map, target, documentId);
    if (!region || !("rowIndex" in region)) return [];
    const [, x1, y1, x2, y2] = region.box;
    return [Number.isFinite(x1 + y1 + x2 + y2) && x2 > x1 && y2 > y1 ? { field, region } : []].flat();
  });
  if (!found.length) return;
  const pageNumber = found[0].region.box[0];
  if (found.some(({ region }) => region.box[0] !== pageNumber)) return;
  const page = map.pages.find((item) => item.page === pageNumber);
  if (!page) return;
  const rotation = ([90, 180, 270] as const).find((turn) => turn === page.rotation) ?? 0;
  const { width, height } = page;
  const [shownWidth, shownHeight] = rotation === 90 || rotation === 270 ? [height, width] : [width, height];
  const toPage = ([, x1, y1, x2, y2]: SourceBox): Rect => ({
    x: (x1 * width) / 1000,
    y: (y1 * height) / 1000,
    width: ((x2 - x1) * width) / 1000,
    height: ((y2 - y1) * height) / 1000,
  });
  const sideways = rotation === 90 || rotation === 270;
  const crowded = found.some(({ field, region }) =>
    overlapsNeighbour(map, region.rowIndex, field, region.box, sideways),
  );
  const shown = hull(found.map(({ region }) => turnRect(toPage(region.box), rotation, width, height)));
  if (!crowded) return framed(page, found.map(({ region }) => region.box));
  // Every row box of the table on this page, as displayed, gives the table's extent.
  const table = hull(
    map.rows.flatMap((row) =>
      Object.values(row.regions)
        .filter(([p, x1, y1, x2, y2]) => p === pageNumber && Number.isFinite(x1 + y1 + x2 + y2) && x2 > x1 && y2 > y1)
        .map((box) => turnRect(toPage(box), rotation, width, height)),
    ),
  );
  const left = Math.max(0, table.x - BAND_SIDE_PAD * shownWidth),
    right = Math.min(shownWidth, table.x + table.width + BAND_SIDE_PAD * shownWidth),
    centre = shown.y + shown.height / 2,
    top = Math.max(0, centre - (BAND_ROWS / 2) * shown.height),
    bottom = Math.min(shownHeight, centre + (BAND_ROWS / 2) * shown.height);
  const band = { x: left, y: top, width: right - left, height: bottom - top };
  const headingsTop = Math.max(0, table.y - HEADING_ROWS * shown.height),
    headingsBottom = Math.min(table.y, top);
  return {
    kind: "approximate",
    page: pageNumber,
    rotation,
    width,
    height,
    band,
    ...(top > headingsTop && headingsBottom > headingsTop
      ? { headings: { x: left, y: headingsTop, width: right - left, height: headingsBottom - headingsTop } }
      : {}),
  };
}
const pageBox = (box: SourceBox, width: number, height: number): Rect => ({
  x: (box[1] * width) / 1000,
  y: (box[2] * height) / 1000,
  width: ((box[3] - box[1]) * width) / 1000,
  height: ((box[4] - box[2]) * height) / 1000,
});
function framed(page: PurchaseSourceMap["pages"][number], boxes: SourceBox[]): RowCrop {
  const rotation = ([90, 180, 270] as const).find((turn) => turn === page.rotation) ?? 0;
  const { width, height } = page;
  const [shownWidth, shownHeight] = rotation === 90 || rotation === 270 ? [height, width] : [width, height];
  const shown = hull(boxes.map((box) => turnRect(pageBox(box, width, height), rotation, width, height)));
  const left = Math.max(0, shown.x - CROP_MARGIN.across * shown.width),
    right = Math.min(shownWidth, shown.x + (1 + CROP_MARGIN.across) * shown.width),
    top = Math.max(0, shown.y - CROP_MARGIN.down * shown.height),
    bottom = Math.min(shownHeight, shown.y + (1 + CROP_MARGIN.down) * shown.height);
  return {
    kind: "precise",
    page: page.page,
    rotation,
    width,
    height,
    boxes: boxes.map((box) => pageBox(box, width, height)),
    view: { x: left, y: top, width: right - left, height: bottom - top },
  };
}
/**
 * @cc [owner:nareshshah139,label:product] purchase-fields-crop-boxes
 * A bill header or totals crop MUST frame only the map's boxes for the named fields, on the page that holds the most of
 * them and that the map describes, with boxes that have area. It MUST return nothing, never a guessed region, when no
 * such box exists.
 */
export function fieldsCrop(map: PurchaseSourceMap | null, fields: readonly string[]): RowCrop | undefined {
  if (!map) return;
  const boxes = fields.flatMap((field) => {
    const box = map.headers[field]?.box;
    return box && Number.isFinite(box[1] + box[2] + box[3] + box[4]) && box[3] > box[1] && box[4] > box[2] ? [box] : [];
  });
  const pages = [...new Set(boxes.map((box) => box[0]))].filter((page) => map.pages.some((item) => item.page === page));
  const busiest = pages.sort((a, b) => boxes.filter((box) => box[0] === b).length - boxes.filter((box) => box[0] === a).length)[0];
  const page = map.pages.find((item) => item.page === busiest);
  return page ? framed(page, boxes.filter((box) => box[0] === busiest)) : undefined;
}
export function sourceValueChanged(captured: string, current: string) {
  const a = captured.replace(/,/g, "").trim(),
    b = current.replace(/,/g, "").trim();
  if (/^-?\d+(\.\d+)?$/.test(a) && /^-?\d+(\.\d+)?$/.test(b))
    return Number(a) !== Number(b);
  return normalize(a) !== normalize(b);
}
export const HEADER_SOURCE_IDS: Record<string, string> = {
  distributorName: "distributor-name",
  distributorGstin: "distributor-gstin",
  distributorDlNo: "distributor-dl",
  distributorAddress: "distributor-address",
  distributorFoodLicense: "food-license",
  invoiceNumber: "invoice-number",
  invoiceDate: "invoice-date",
  goodsReceivedDate: "goods-date",
  billType: "bill-type",
  dueDate: "due-date",
  rounding: "rounding",
  tcsAmount: "tcs-amount",
};
export const LINE_SOURCE_IDS: Record<string, string> = {
  productName: "product",
  manufacturer: "manufacturer",
  packSize: "pack-size",
  packUnitType: "unit",
  hsnCode: "hsn",
  batchNumber: "batch",
  expiryMonth: "expiry-month",
  expiryYear: "expiry-year",
  quantityPurchased: "qty",
  freeQuantity: "free-qty",
  purchaseRate: "rate",
  mrp: "mrp",
  oldMrp: "old-mrp",
  discountPercent: "discount",
  cgstPercent: "cgst",
  sgstPercent: "sgst",
  igstPercent: "igst",
};
export const sourceFieldLabel = (field: string) =>
  (
    ({
      distributorName: "Supplier",
      distributorGstin: "Supplier GSTIN",
      quantityPurchased: "Paid quantity",
      freeQuantity: "Free quantity",
      purchaseRate: "Rate",
      packUnitType: "Stock unit",
      netPayable: "Invoice total",
      hsnCode: "HSN",
      mrp: "MRP",
    }) as Record<string, string>
  )[field] ||
  field.replace(/([A-Z])/g, " $1").replace(/^./, (s) => s.toUpperCase());
