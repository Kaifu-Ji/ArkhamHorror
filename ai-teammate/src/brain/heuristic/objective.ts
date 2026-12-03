import type { CardDb } from '../../data/cardDb.js';
import { normalizeCardCode } from '../../data/cardDb.js';
import type { RawGame } from '../../types/arkham.js';
import { cluesHeld, isInPlay, liveEnemies } from './board.js';

export interface ActObjective {
  /** Locations named by the current act's text (e.g. "investigators in the X may spend..."). */
  locations: Set<string>;
  /** Enemies named by the current act's text (e.g. "If X is defeated, advance"). */
  enemies: Set<string>;
  cluesNeeded: number;
  cluesHeld: number;
  /** Enough clues are held to satisfy the printed clue requirement. */
  cluesReady: boolean;
}

function mentions(text: string, name: string) {
  if (!name || name.length < 3) return false;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`\\b${escaped}\\b`, 'i').test(text);
}

/** Reads the current act card generically: printed clue threshold plus any board entity it names. */
export function actObjective(game: RawGame, db: CardDb): ActObjective {
  const players = Object.values(game.investigators).filter(isInPlay).length || 1;
  const objective: ActObjective = { locations: new Set(), enemies: new Set(), cluesNeeded: 0, cluesHeld: 0, cluesReady: false };
  objective.cluesHeld = Object.values(game.investigators).filter(isInPlay).reduce((sum, i) => sum + cluesHeld(i), 0);
  for (const act of Object.values(game.acts)) {
    const card = db.getCardEn(normalizeCardCode(act.id));
    if (!card) continue;
    const text = card.text ?? '';
    if (card.clues) objective.cluesNeeded += card.clues_fixed ? card.clues : card.clues * players;
    for (const loc of Object.values(game.locations)) {
      if (mentions(text, db.getCardNameEn(loc.cardCode))) objective.locations.add(loc.id);
    }
    for (const enemy of liveEnemies(game)) {
      const ecard = db.getCardEn(enemy.cardCode);
      if (mentions(text, db.getCardNameEn(enemy.cardCode))) objective.enemies.add(enemy.id);
      // Act text that names an enemy trait (e.g. "[[Trait]] enemies") makes every such enemy an objective.
      for (const m of text.matchAll(/\[\[([^\]]+)\]\]\s+enem/gi)) {
        if (new RegExp(`\\b${m[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(ecard?.traits ?? '')) objective.enemies.add(enemy.id);
      }
    }
  }
  objective.cluesReady = objective.cluesNeeded > 0 && objective.cluesHeld >= objective.cluesNeeded;
  return objective;
}
