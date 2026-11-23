/** Normalizes text for comparison: drops punctuation, spaces and symbols (Latin and CJK). */
export function normalizeForScore(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/[\s、。，．,.!?！？「」『』（）()…・ー〜~\-'"]/g, '')
    .toLowerCase();
}

/** Character error rate (0 is a perfect match): insertions, deletions and substitutions / reference length. */
export function charErrorRate(expected: string, actual: string): number {
  const a = [...normalizeForScore(expected)];
  const b = [...normalizeForScore(actual)];
  if (a.length === 0) return b.length === 0 ? 0 : 1;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length]! / a.length;
}
