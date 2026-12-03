import type { RawGame } from '../../types/arkham.js';
import { investigatorLocationId, isInPlay } from './board.js';

/**
 * Shared two-seat blackboard. Engine truth is always re-read from the board; the blackboard only
 * carries coordination claims and short-term movement memory used for hysteresis.
 */
export class SharedBlackboard {
  private trails = new Map<string, string[]>();
  private enemyClaims = new Map<string, string>();
  private picks = new Map<string, Set<string>>();
  private round = -1;
  private moveCount = new Map<string, number>();

  observe(game: RawGame) {
    const round = game.roundCount ?? -1;
    if (round !== this.round) {
      this.round = round;
      this.moveCount.clear();
    }
    for (const inv of Object.values(game.investigators)) {
      if (!isInPlay(inv)) {
        this.releaseAll(inv.id);
        continue;
      }
      const loc = investigatorLocationId(inv);
      if (!loc) continue;
      const trail = this.trails.get(inv.id) ?? [];
      if (trail[trail.length - 1] !== loc) {
        trail.push(loc);
        if (trail.length > 6) trail.shift();
        this.trails.set(inv.id, trail);
        this.moveCount.set(inv.id, (this.moveCount.get(inv.id) ?? 0) + 1);
      }
    }
    for (const [enemyId, investigatorId] of this.enemyClaims) {
      if (!game.enemies[enemyId] || !game.investigators[investigatorId] || !isInPlay(game.investigators[investigatorId])) {
        this.enemyClaims.delete(enemyId);
      }
    }
  }

  /** True when `locationId` is where the investigator just came from (anti ping-pong). */
  justLeft(investigatorId: string, locationId: string) {
    const trail = this.trails.get(investigatorId) ?? [];
    return trail.length >= 2 && trail[trail.length - 2] === locationId;
  }

  visitedRecently(investigatorId: string, locationId: string, depth = 4) {
    const trail = this.trails.get(investigatorId) ?? [];
    return trail.slice(-depth - 1, -1).includes(locationId);
  }

  movesThisRound(investigatorId: string) {
    return this.moveCount.get(investigatorId) ?? 0;
  }

  claimEnemy(enemyId: string, investigatorId: string) {
    this.enemyClaims.set(enemyId, investigatorId);
  }

  enemyClaimant(enemyId: string) {
    return this.enemyClaims.get(enemyId);
  }

  releaseAll(investigatorId: string) {
    for (const [enemyId, owner] of this.enemyClaims) if (owner === investigatorId) this.enemyClaims.delete(enemyId);
  }

  /** One-shot picks (e.g. mulligan discards) so toggling prompts never loop. */
  picked(scope: string, key: string) {
    return this.picks.get(scope)?.has(key) ?? false;
  }

  pick(scope: string, key: string) {
    const set = this.picks.get(scope) ?? new Set<string>();
    set.add(key);
    this.picks.set(scope, set);
  }

  private executed = new Map<string, number>();

  /** Times this exact action label was already taken from this exact investigator state (anti-cycle). */
  repeats(key: string) {
    return this.executed.get(key) ?? 0;
  }

  recordExecuted(key: string) {
    this.executed.set(key, (this.executed.get(key) ?? 0) + 1);
    if (this.executed.size > 4000) this.executed.clear();
  }
}
