import { matchBadge } from '@/lib/search-badge';

const hit = (score: number, quality: number) => ({ searchMatch: { score, quality } });

describe('matchBadge', () => {
  it('marks the best-scored result even when a recent pick sits above it', () => {
    const results = [hit(7450, 0.88), hit(9450, 1), hit(8450, 0.94), hit(4600, 0.7)];
    expect(results.map((_, i) => matchBadge(results, i))).toEqual(['recent', 'best', 'high', null]);
  });

  it('gives one best badge to the first of equally good matches', () => {
    const results = [hit(8450, 0.94), hit(8450, 0.94)];
    expect(results.map((_, i) => matchBadge(results, i))).toEqual(['best', 'high']);
  });

  it('falls back to position when results carry no scores', () => {
    const results = [{}, {}, {}, {}];
    expect(results.map((_, i) => matchBadge(results, i))).toEqual(['best', 'high', 'high', null]);
  });
});
