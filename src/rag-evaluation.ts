export type RagEvaluationCase = {
  id: string;
  query: string;
  relevantSourceIds: readonly string[];
};

export type RagEvaluationResult = {
  caseCount: number;
  recallAtK: number;
  meanReciprocalRank: number;
  ndcgAtK: number;
  perCase: Array<{
    id: string;
    hit: boolean;
    reciprocalRank: number;
    ndcg: number;
    retrievedSourceIds: string[];
  }>;
};

function dcg(relevances: readonly number[]): number {
  return relevances.reduce((total, relevance, index) => total + ((2 ** relevance - 1) / Math.log2(index + 2)), 0);
}

export function evaluateRagRetrieval(
  cases: readonly RagEvaluationCase[],
  retrievedSourceIds: ReadonlyMap<string, readonly string[]>,
  limit: number
): RagEvaluationResult {
  const safeLimit = Math.min(100, Math.max(1, Math.trunc(limit)));
  const perCase = cases.map((item) => {
    const relevant = new Set(item.relevantSourceIds);
    const retrieved = [...(retrievedSourceIds.get(item.id) ?? [])].slice(0, safeLimit);
    const relevances = retrieved.map((sourceId) => relevant.has(sourceId) ? 1 : 0);
    const firstHit = relevances.findIndex((value) => value === 1);
    const ideal = Array.from({ length: Math.min(relevant.size, safeLimit) }, () => 1);
    return {
      id: item.id,
      hit: firstHit >= 0,
      reciprocalRank: firstHit >= 0 ? 1 / (firstHit + 1) : 0,
      ndcg: ideal.length ? dcg(relevances) / dcg(ideal) : 0,
      retrievedSourceIds: retrieved
    };
  });
  const count = perCase.length;
  return {
    caseCount: count,
    recallAtK: count ? perCase.filter((item) => item.hit).length / count : 0,
    meanReciprocalRank: count ? perCase.reduce((total, item) => total + item.reciprocalRank, 0) / count : 0,
    ndcgAtK: count ? perCase.reduce((total, item) => total + item.ndcg, 0) / count : 0,
    perCase
  };
}
