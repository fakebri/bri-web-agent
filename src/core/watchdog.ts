function normalizeForSimilarity(text: string): string {
  return (text || '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .trim();
}

function buildTrigrams(str: string): Set<string> {
  const set = new Set<string>();
  const s = normalizeForSimilarity(str);
  if (s.length < 3) {
    if (s) set.add(s);
    return set;
  }
  // Sample up to last 1800 chars so long outputs stay fast and focus on conclusion/errors
  const slice = s.length > 1800 ? s.slice(-1800) : s;
  for (let i = 0; i <= slice.length - 3; i++) {
    set.add(slice.slice(i, i + 3));
  }
  return set;
}

export function computeTextSimilarity(a: string, b: string): number {
  if (!a || !b) return 0;
  const setA = buildTrigrams(a);
  const setB = buildTrigrams(b);
  if (setA.size === 0 || setB.size === 0) return 0;

  let intersect = 0;
  const [smaller, larger] = setA.size <= setB.size ? [setA, setB] : [setB, setA];
  for (const gram of smaller) {
    if (larger.has(gram)) intersect++;
  }
  const union = setA.size + setB.size - intersect;
  return union > 0 ? intersect / union : 0;
}

export function detectResponseLoop(
  latestText: string,
  recentResponses: string[],
  threshold: number
): { isLoop: boolean; maxSimilarity: number } {
  if (!latestText || latestText.trim().length < 24 || recentResponses.length === 0) {
    return { isLoop: false, maxSimilarity: 0 };
  }
  let maxSim = 0;
  for (const prev of recentResponses.slice(-3)) {
    const sim = computeTextSimilarity(latestText, prev);
    if (sim > maxSim) maxSim = sim;
  }
  return {
    isLoop: maxSim >= threshold,
    maxSimilarity: Number(maxSim.toFixed(2)),
  };
}
