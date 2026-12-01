import type { TokenMap } from '../types/arkham.js';

export function toTokenRecord(tokens: TokenMap | undefined): Record<string, number> {
  if (!tokens) return {};
  if (Array.isArray(tokens)) {
    const rec: Record<string, number> = {};
    for (const pair of tokens) {
      if (Array.isArray(pair) && typeof pair[0] === 'string' && typeof pair[1] === 'number') {
        rec[pair[0]] = (rec[pair[0]] ?? 0) + pair[1];
      }
    }
    return rec;
  }
  return tokens;
}

export function tokenCount(tokens: TokenMap | undefined, ...keys: string[]): number {
  const rec = toTokenRecord(tokens);
  let sum = 0;
  for (const k of keys) {
    if (typeof rec[k] === 'number') sum += rec[k];
  }
  return sum;
}
