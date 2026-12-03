/**
 * Damage/horror soak solver. The engine asks one token at a time, so each option is scored
 * independently: never take a defeat-causing token while any alternative exists, spend
 * redundant soak first, and keep 1-HP/1-sanity engine allies alive when the investigator
 * has a comfortable buffer.
 */
export interface SoakTarget {
  answerIndex: number;
  kind: 'investigator' | 'asset';
  tokenType: 'damage' | 'horror';
  /** Remaining capacity of this token type on the target before the assignment. */
  remaining: number;
  /** Asset with value beyond soaking (actions, reactions, static bonuses). */
  valuable?: boolean;
}

export interface SoakContext {
  /** Remaining personal health/sanity of the investigator being hit. */
  investigatorRemaining: { damage: number; horror: number };
}

export const SAFE_BUFFER = 4;

export function scoreSoak(target: SoakTarget, ctx: SoakContext): number {
  const own = ctx.investigatorRemaining[target.tokenType];
  if (target.kind === 'investigator') {
    if (target.remaining <= 1) return -1000 + target.remaining;
    // Personal health/sanity is the scarcest resource (defeat = trauma + out of scenario); allies soak first.
    return [0, 0, 3, 10, 16, 22, 26, 28][Math.min(target.remaining, 7)];
  }
  if (target.remaining <= 0) return -50;
  if (target.remaining >= 2) return 30 + Math.min(target.remaining, 6);
  // Asset would be defeated by this token.
  if (target.valuable) return own >= SAFE_BUFFER ? 10 : 24;
  return 25;
}

export function rankSoak(targets: SoakTarget[], ctx: SoakContext) {
  return targets
    .map((t) => ({ target: t, score: scoreSoak(t, ctx) }))
    .sort((a, b) => b.score - a.score || a.target.answerIndex - b.target.answerIndex);
}
