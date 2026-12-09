import { fireEvent, render, screen, act } from "@testing-library/react";
import { PurchaseReviewSection } from "@/components/pharmacy/PurchaseReviewSection";
import { focusPurchaseField } from "@/lib/purchase-invoice-review";

const Section = ({ needsReview }: { needsReview: boolean }) => (
  <PurchaseReviewSection id="section" needsReview={needsReview} summary={<span>Summary line</span>}>
    <label>Field<input /></label>
  </PurchaseReviewSection>
);
const details = () => document.getElementById("section") as HTMLDetailsElement;

it("renders one summary line, closed, while nothing needs the reviewer, and opens on demand", () => {
  render(<Section needsReview={false} />);
  expect(details().open).toBe(false);
  expect(screen.getByText("Summary line")).toBeVisible();
  expect(screen.getByLabelText("Field")).not.toBeVisible();
  fireEvent.click(screen.getByText("Summary line"));
  expect(details().open).toBe(true);
  expect(screen.getByLabelText("Field")).toBeVisible();
});

it("starts open when it needs the reviewer", () => {
  render(<Section needsReview />);
  expect(details().open).toBe(true);
});

it("opens in the render that raises a need and stays open when the need goes away", () => {
  const view = render(<Section needsReview={false} />);
  view.rerender(<Section needsReview />);
  expect(details().open).toBe(true);
  view.rerender(<Section needsReview={false} />);
  expect(details().open).toBe(true);
});

it("lets the reviewer collapse it, and opens it again for a new need", async () => {
  const view = render(<Section needsReview />);
  fireEvent.click(screen.getByText("Summary line"));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); }); // the browser's toggle event is a queued task
  expect(details().open).toBe(false);
  view.rerender(<Section needsReview={false} />);
  expect(details().open).toBe(false);
  view.rerender(<Section needsReview />);
  expect(details().open).toBe(true);
});

it("opens before a check focuses a field inside it, and keeps that state across renders", () => {
  const view = render(<Section needsReview={false} />);
  act(() => focusPurchaseField(screen.getByLabelText("Field").id || (screen.getByLabelText("Field").id = "field")));
  expect(details().open).toBe(true);
  expect(screen.getByLabelText("Field")).toHaveFocus();
  view.rerender(<Section needsReview={false} />);
  expect(details().open).toBe(true);
});
