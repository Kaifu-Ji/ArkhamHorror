import type { CardDb } from '../../data/cardDb.js';
import { moveDistances } from '../../translator/tacticalSignals.js';
import type { RawGame, RawInvestigator } from '../../types/arkham.js';
import {
  enemiesAt, enemyLocationId, enemyStats, liveEnemies, enemyThreat, hasWeaponInPlay, investigatorLocationId, isEngaged, locationClues,
  locationShroud, remainingHealth, remainingSanity, skillValue, teammates,
} from './board.js';
import { passProbability, type TokenModel } from './odds.js';
import { tokenCount } from '../../translator/tokens.js';
import type { ActObjective } from './objective.js';

export interface LocationHeat {
  id: string;
  revealed: boolean;
  clues: number;
  shroud: number;
  investigateOdds: number;
  /** Ready enemy pressure for this investigator if they end up here. */
  threat: number;
  /** Ready Hunter enemies one step away. */
  hunterRisk: number;
  teammates: number;
  distance: number;
  clueValue: number;
  enemyValue: number;
  value: number;
}

export const DECAY = 0.6;

/** 0 = pure investigator (combat 2), 1 = combat 4+, +0.5 when armed. */
export function fighterness(game: RawGame, me: RawInvestigator, db: CardDb) {
  return Math.max(0, Math.min(1, (skillValue(me, 'combat') - 2) / 2)) + (hasWeaponInPlay(game, me, db) ? 0.5 : 0);
}

export function buildHeatmap(game: RawGame, me: RawInvestigator, db: CardDb, faces: string[], model: TokenModel, objective?: ActObjective) {
  const here = investigatorLocationId(me);
  const dist = here ? moveDistances(game, here) : new Map<string, number>();
  const fight = fighterness(game, me, db);
  const intellect = skillValue(me, 'intellect');
  const mates = teammates(game, me);
  const enemiesOnBoard = liveEnemies(game).filter((e) => enemyLocationId(game, e)).length;
  const heat = new Map<string, LocationHeat>();
  for (const loc of Object.values(game.locations)) {
    const clues = locationClues(loc);
    const shroud = locationShroud(loc, db);
    const investigateOdds = passProbability(faces, intellect, shroud, model);
    let threat = 0, enemyValue = 0;
    for (const enemy of enemiesAt(game, loc.id)) {
      const s = enemyStats(enemy, db, game);
      const t = enemyThreat(enemy, db);
      const engagedMate = mates.some((m) => isEngaged(enemy, m));
      if (isEngaged(enemy, me)) continue;
      if (!enemy.exhausted && !s.aloof && !engagedMate) threat += s.damage + s.horror;
      // Rescue: pulling enemies off a teammate is high value for anyone who can fight.
      if (engagedMate) enemyValue += t * (fight >= 0.8 ? 2.5 : 0.6);
      else if (!s.aloof) enemyValue += t * (fight >= 0.8 ? 1.2 : 0);
      if (objective?.enemies.has(enemy.id)) enemyValue += fight >= 0.8 ? 12 : 4;
      // Doom on an enemy is agenda clock: hunting it down is worth a detour for anyone who can fight.
      const doom = tokenCount(enemy.tokens, 'Doom');
      if (doom > 0 && !s.aloof) enemyValue += doom * (fight >= 0.8 ? 5 : 1.5);
    }
    let hunterRisk = 0;
    for (const connected of loc.connectedLocations ?? []) {
      for (const enemy of enemiesAt(game, connected)) {
        const s = enemyStats(enemy, db, game);
        if (s.hunter && !enemy.exhausted && !enemy.engagedInvestigators?.length) hunterRisk += s.damage + s.horror;
      }
    }
    // Unrevealed locations: estimate from the printed clue value/shroud of the location card.
    const printed = db.getCardEn(loc.cardCode);
    const players = Object.values(game.investigators).filter((i) => !i.defeated && !i.resigned).length || 1;
    const expectedClues = printed?.clues != null ? printed.clues * (printed.clues_fixed ? 1 : players) : 1;
    const expectedOdds = passProbability(faces, intellect, printed?.shroud ?? shroud, model);
    const clueValue = loc.revealed ? (clues > 0 ? Math.min(clues, 3) * investigateOdds : 0)
      : Math.max(0.6, Math.min(expectedClues, 3) * expectedOdds);
    const penalty = threat * Math.max(0, 1 - Math.min(1, fight)) * 0.8 + hunterRisk * 0.3;
    // Cohesion: fighters escort clue-gatherers; clue-gatherers like a bodyguard nearby. Matters only with enemies around.
    const enemyPressure = Math.min(1, 0.3 + 0.35 * enemiesOnBoard);
    let escort = 0;
    for (const mate of mates) {
      if (investigatorLocationId(mate) !== loc.id) continue;
      const mateFight = fighterness(game, mate, db);
      if (fight >= 0.8 && mateFight < 0.8) escort += (4 + (remainingHealth(mate) <= 3 || remainingSanity(mate) <= 3 ? 3 : 0)) * enemyPressure;
      else if (fight < 0.8 && mateFight >= 0.8) escort += 1.5 * enemyPressure;
    }
    heat.set(loc.id, {
      id: loc.id, revealed: loc.revealed, clues, shroud, investigateOdds, threat, hunterRisk,
      teammates: mates.filter((m) => investigatorLocationId(m) === loc.id).length,
      distance: dist.get(loc.id) ?? Infinity,
      clueValue, enemyValue,
      value: clueValue * (objective?.cluesReady ? 2.5 : 5) + enemyValue - penalty + escort +
        (objective?.locations.has(loc.id) && (objective.cluesNeeded === 0 || objective.cluesReady) ? 15 : 0),
    });
  }
  return heat;
}

/** Best reachable location value from `from`, discounted per move step. */
export function potential(game: RawGame, heat: Map<string, LocationHeat>, from: string, exclude?: string) {
  let best = 0;
  for (const [id, d] of moveDistances(game, from)) {
    if (id === exclude) continue;
    const h = heat.get(id);
    if (h) best = Math.max(best, h.value * DECAY ** d);
  }
  return best;
}
