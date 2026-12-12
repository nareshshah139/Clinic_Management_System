import { render, screen } from "@testing-library/react";
import { PurchaseReviewSummary, billTotalLine, invoiceTotalState } from "@/components/pharmacy/PurchaseReviewSummary";
const props = {
  hasContent: true,
  saved: false,
  committed: false,
  cancelled: false,
  unknown: false,
  calculated: 112,
  printed: null,
};
it("distinguishes missing totals, mismatches and matched totals without claiming human verification", () => {
  const view = render(<PurchaseReviewSummary {...props} />);
  expect(screen.getByText("Enter bill total to compare").closest("[data-review-state]")).toHaveAttribute("data-review-state", "warning");
  expect(screen.queryByText(/Add stock complete/)).not.toBeInTheDocument();
  view.rerender(<PurchaseReviewSummary {...props} printed={110} />);
  expect(screen.getByText(/₹2.00 — check amounts/).closest("[data-review-state]")).toHaveAttribute("data-review-state", "error");
  view.rerender(<PurchaseReviewSummary {...props} printed={112} />);
  expect(screen.getByText("Totals match").closest("[data-review-state]")).toHaveAttribute("data-review-state", "success");
});
it.each([0.01, -0.01, 0.04, -0.04, 1, -1])(
  "states a %s rupee difference within tolerance on the review table line, not as approval",
  (difference) => {
    const calculated = 5520 + difference;
    render(<PurchaseReviewSummary {...props} calculated={calculated} printed={5520} tableShown />);
    expect(screen.queryByText(/within ₹1.00 tolerance/)).not.toBeInTheDocument();
    expect(billTotalLine(calculated, 5520)).toBe(`Bill total ₹5,520.00 · matches within ₹1 (₹${Math.abs(difference).toFixed(2)} apart)`);
    expect(invoiceTotalState(calculated, 5520)).toMatchObject({ withinTolerance: true, tone: "neutral" });
    expect(screen.queryByText(/You can proceed/)).not.toBeInTheDocument();
    expect(screen.queryByText("Totals match")).not.toBeInTheDocument();
    expect(screen.queryByText(/Verified|Add stock complete/)).not.toBeInTheDocument();
  },
);
it("leaves the review table the one place that states a matching or near-matching bill total", () => {
  render(<PurchaseReviewSummary {...props} calculated={5520.04} printed={5520} tableShown />);
  expect(screen.queryByLabelText("Compare bill total")).not.toBeInTheDocument();
  expect(screen.queryByRole("link")).not.toBeInTheDocument();
});
it("words the bill total line for an exact match, a near match, a larger gap and no printed total", () => {
  expect(billTotalLine(5520, 5520)).toBe("Bill total ₹5,520.00 · matches within ₹1");
  expect(billTotalLine(5520.4, 5520)).toBe("Bill total ₹5,520.00 · matches within ₹1 (₹0.40 apart)");
  expect(billTotalLine(5521.5, 5520)).toBeNull();
  expect(billTotalLine(5520, null)).toBeNull();
  expect(billTotalLine(5520, "")).toBeNull();
});
it("shows the comparison when the table has no Bill total row to carry a gap beyond the tolerance", () => {
  const view = render(<PurchaseReviewSummary {...props} calculated={5530} printed={5520} tableShown />);
  expect(screen.getByText(/check amounts/)).toBeVisible();
  view.rerender(<PurchaseReviewSummary {...props} calculated={5530} printed={5520} tableShown hasTotalRow />);
  expect(screen.queryByText(/check amounts/)).not.toBeInTheDocument();
});
it("states a matching total itself while the review table is not on screen", () => {
  render(<PurchaseReviewSummary {...props} calculated={5520.04} printed={5520} />);
  expect(screen.getByText(/within ₹1.00 tolerance/)).toBeVisible();
});
it("carries no count or link of its own, so the review table holds the one count", () => {
  render(<PurchaseReviewSummary {...props} calculated={112} printed={null} />);
  expect(screen.queryByRole("link")).not.toBeInTheDocument();
  expect(screen.queryByText(/left to fix|checks? left|fixes? to apply/)).not.toBeInTheDocument();
});
it.each([1.01, -1.01])("requires correction above the tolerance in either direction (%s)", (difference) => {
  render(<PurchaseReviewSummary {...props} calculated={5520 + difference} printed={5520} />);
  expect(screen.getByText(/check amounts/).closest("[data-review-state]")).toHaveAttribute("data-review-state", "error");
  expect(screen.queryByText(/You can proceed/)).not.toBeInTheDocument();
});
it.each([null, undefined, "", NaN, Infinity])("keeps unavailable printed totals unknown (%s)", (printed) => {
  render(<PurchaseReviewSummary {...props} printed={printed} />);
  expect(screen.getByText("Enter bill total to compare").closest("[data-review-state]")).toHaveAttribute("data-review-state", "warning");
  expect(screen.queryByText(/You can proceed/)).not.toBeInTheDocument();
});
it.each([{ unknown: true }, { cancelled: true }, { committed: true }])(
  "does not suggest proceeding for a paused or posted invoice (%j)",
  (state) => {
    render(<PurchaseReviewSummary {...props} {...state} calculated={5520.04} printed={5520} />);
    expect(screen.getByText(/within ₹1.00 tolerance/)).toBeVisible();
    expect(screen.queryByText(/You can proceed/)).not.toBeInTheDocument();
  },
);
it("gives every view of the bill total one comparison: none, match, within the tolerance, beyond it", () => {
  expect(invoiceTotalState(112, null)).toMatchObject({ hasPrinted: false, difference: null, withinTolerance: false, tone: "warning", label: "Enter bill total to compare" });
  expect(invoiceTotalState(112, "")).toMatchObject({ hasPrinted: false, withinTolerance: false });
  expect(invoiceTotalState(112, 112)).toMatchObject({ difference: 0, withinTolerance: true, tone: "success", label: "Totals match" });
  expect(invoiceTotalState(112, "112.00")).toMatchObject({ difference: 0, tone: "success" });
  expect(invoiceTotalState(112.4, 112)).toMatchObject({ difference: 0.4, withinTolerance: true, tone: "neutral" });
  expect(invoiceTotalState(113, 112)).toMatchObject({ difference: 1, withinTolerance: true, tone: "neutral" });
  expect(invoiceTotalState(113.01, 112)).toMatchObject({ difference: 1.01, withinTolerance: false, tone: "error" });
  expect(invoiceTotalState(113.01, 112).label).toMatch(/check amounts/);
});
it("keeps the step order and the current step when compact, and carries the legend beside the steps", () => {
  render(
    <PurchaseReviewSummary {...props} compact legend={<details><summary>Status guide</summary></details>} />,
  );
  const steps = screen.getAllByRole("listitem");
  expect(steps.map((step) => step.textContent)).toEqual(["1. Scan or type complete", "2. Check details", "3. Add stock"]);
  expect(steps[1]).toHaveAttribute("aria-current", "step");
  expect(steps[0]).not.toHaveAttribute("aria-current");
  expect(screen.getByText("Status guide")).toBeInTheDocument();
  steps.forEach((step) => expect(step).not.toHaveClass("border"));
});
it("does not draw the legend when not compact", () => {
  render(<PurchaseReviewSummary {...props} legend={<details><summary>Status guide</summary></details>} />);
  expect(screen.queryByText("Status guide")).not.toBeInTheDocument();
});
