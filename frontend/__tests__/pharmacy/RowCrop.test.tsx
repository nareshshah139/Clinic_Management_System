import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { RowCrop } from '@/components/pharmacy/review-table/RowCrop';
import { rowCrop } from '@/lib/purchase-invoice-source';
import { DOCUMENT_ID, serumMap, skinMap } from './review-table.fixture';

const ready = { status: 'ready' as const, url: 'data:image/png;base64,AAAA' };
const lineOf = (index: number) => ({ sourceRef: `${DOCUMENT_ID}:${index}`, row: {} });
const props = { name: 'Line 1', blockers: [], verified: false, next: false, onVerify: () => {}, onClose: () => {} };

describe('RowCrop', () => {
  it('frames and outlines the row boxes of a precise crop, without saying approximate', () => {
    const crop = rowCrop(serumMap, lineOf(0), DOCUMENT_ID);
    expect(crop?.kind).toBe('precise');
    const { container } = render(<RowCrop {...props} crop={crop} image={ready} />);
    expect(screen.getByRole('img', { name: 'Where the scan read line 1' })).toBeInTheDocument();
    expect(container.querySelectorAll('[data-crop-box]')).toHaveLength(3);
    expect(screen.queryByText('approximate')).not.toBeInTheDocument();
  });

  it('labels a crowded row\'s band approximate and marks no row as the match', () => {
    const crop = rowCrop(skinMap, lineOf(4), DOCUMENT_ID);
    expect(crop?.kind).toBe('approximate');
    const { container } = render(<RowCrop {...props} name="Line 5" crop={crop} image={ready} />);
    expect(screen.getByText('approximate')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'The rows around line 5' })).toBeInTheDocument();
    expect(container.querySelectorAll('[data-crop-box]')).toHaveLength(0);
  });

  it('shows the no-reliable-location line, and no image, when no region resolves', () => {
    render(<RowCrop {...props} crop={undefined} image={undefined} />);
    expect(screen.getByText('No reliable printed location — compare with the original')).toBeInTheDocument();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });

  it('says a line added by hand has nothing on the scan', () => {
    render(<RowCrop {...props} addedByHand crop={undefined} image={undefined} />);
    expect(screen.getByText('This line was added by hand. There is nothing on the scan to compare it with.')).toBeInTheDocument();
  });

  it('says when the page is still loading or failed to load', () => {
    const crop = rowCrop(serumMap, lineOf(0), DOCUMENT_ID);
    const { rerender } = render(<RowCrop {...props} crop={crop} image={{ status: 'loading' }} />);
    expect(screen.getByText('Loading the scan…')).toBeInTheDocument();
    rerender(<RowCrop {...props} crop={crop} image={{ status: 'error', message: 'nope' }} />);
    expect(screen.getByText('Could not load this page of the original — compare with the original')).toBeInTheDocument();
  });

  it('blocks its Verify with the row\'s open checks, named', () => {
    render(<RowCrop {...props} blockers={['Not in inventory', 'Printed Line total differs']} crop={undefined} image={undefined} />);
    expect(screen.getByText('Resolve first: Not in inventory, Printed Line total differs')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Matches the bill · verify/ })).toBeDisabled();
  });

  it('verifies through the same action, and moves on when another row needs it', async () => {
    const user = userEvent.setup();
    const onVerify = jest.fn();
    render(<RowCrop {...props} next onVerify={onVerify} crop={rowCrop(serumMap, lineOf(0), DOCUMENT_ID)} image={ready} />);
    await user.click(screen.getByRole('button', { name: 'Matches the bill · verify and next' }));
    expect(onVerify).toHaveBeenCalledTimes(1);
  });

  it('offers no Verify for the computed totals', () => {
    render(<RowCrop {...props} name="Totals" onVerify={undefined} crop={undefined} image={undefined} />);
    expect(screen.queryByRole('button', { name: /verify/ })).not.toBeInTheDocument();
    expect(screen.getByText('Totals turn green on their own when every amount agrees with the bill.')).toBeInTheDocument();
  });

  it('opens the whole bill when the crop is clicked, and changes nothing else', async () => {
    const onShowWhole = jest.fn();
    const onVerify = jest.fn();
    render(<RowCrop {...props} onVerify={onVerify} onShowWhole={onShowWhole} crop={rowCrop(serumMap, lineOf(0), DOCUMENT_ID)} image={ready} />);
    await userEvent.click(screen.getByRole('button', { name: 'Show line 1 on the whole bill' }));
    expect(onShowWhole).toHaveBeenCalledTimes(1);
    expect(onVerify).not.toHaveBeenCalled();
  });

  it('offers no whole-bill click when there is nothing on the scan to show', () => {
    render(<RowCrop {...props} onShowWhole={() => {}} crop={undefined} image={ready} />);
    expect(screen.queryByRole('button', { name: /on the whole bill/ })).not.toBeInTheDocument();
  });
});
