type ScoredResult = { searchMatch?: { score?: number; quality?: number } | null };

export type MatchBadge = 'best' | 'high' | null;

/**
 * @cc [owner:nareshshah139,label:product] search-badge-follows-match
 * "Best Match" MUST mark the first result with the highest match score, wherever recency placed it.
 * Results without scores keep the positional badges.
 */
export function matchBadge(results: ScoredResult[], index: number): MatchBadge {
  const scores = results.map((result) => result.searchMatch?.score);
  if (!scores.every((score): score is number => typeof score === 'number'))
    return index === 0 ? 'best' : index < 3 ? 'high' : null;
  if (index === scores.indexOf(Math.max(...scores))) return 'best';
  return (results[index].searchMatch?.quality ?? 0) >= 0.88 ? 'high' : null;
}
