import type { CardDb } from '../data/cardDb.js';
import type { RawEnemy, RawGame } from '../types/arkham.js';
import { tokenCount } from './tokens.js';

/** Resolves an engine GameValue ({Static|PerPlayer|StaticWithPerPlayer|ByPlayerCount}) or a plain number. */
export function gameValue(value: unknown, playerCount: number): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (!value || typeof value !== 'object' || !('tag' in value) || !('contents' in value)) return;
  const n = value.contents;
  if (typeof n === 'number' && value.tag === 'Static') return n;
  if (typeof n === 'number' && value.tag === 'PerPlayer') return n * playerCount;
  if (Array.isArray(n) && value.tag === 'StaticWithPerPlayer') return n[0] + n[1] * playerCount;
  if (Array.isArray(n) && value.tag === 'ByPlayerCount') return n[Math.min(n.length, playerCount) - 1];
}

export function playerCountOf(game: RawGame) {
  return game.playerCount ?? Math.max(1, Object.keys(game.investigators ?? {}).length);
}

/**
 * Fight / evade / max health / damage for an enemy. Web snapshots carry modified* values; LAN OnlineView
 * projections may only carry raw GameValues, so fall back to those and finally to the printed card
 * (health scaled per investigator when the card says so).
 */
export function enemyNumbers(enemy: RawEnemy, game: RawGame, db: CardDb) {
  const players = playerCountOf(game);
  const raw = enemy as RawEnemy & { fight?: unknown; evade?: unknown; health?: unknown; damage?: unknown; assignedDamage?: unknown };
  const card = db.getCardEn(enemy.cardCode);
  const printedHealth = card?.health == null ? undefined : card.health * (card.health_per_investigator ? players : 1);
  const fight = enemy.modifiedFight ?? gameValue(raw.fight, players) ?? enemy.printedFight ?? card?.enemy_fight ?? undefined;
  const evade = enemy.modifiedEvade ?? gameValue(raw.evade, players) ?? enemy.printedEvade ?? card?.enemy_evade ?? undefined;
  const health = enemy.modifiedHealth ?? gameValue(raw.health, players) ?? enemy.printedHealth ?? printedHealth;
  const tokenDamage = tokenCount(enemy.tokens, 'Damage');
  const damage = tokenDamage || (typeof raw.damage === 'number' ? raw.damage : 0);
  return {
    fight: fight ?? null,
    evade: evade ?? null,
    health: health ?? null,
    damage,
    remaining: health == null ? null : Math.max(0, health - damage),
  };
}
