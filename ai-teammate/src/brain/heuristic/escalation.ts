import type { CardDb } from '../../data/cardDb.js';
import type { FormattedQuestion } from '../../translator/choiceFormatter.js';
import { modifierTypes, moveDistances } from '../../translator/tacticalSignals.js';
import { tokenCount } from '../../translator/tokens.js';
import type { RawEnemy, RawGame, RawInvestigator } from '../../types/arkham.js';
import {
  controlledAssets, assetRemaining, enemiesAt, enemyLocationId, enemyStats, hasWeaponInPlay, incomingAttack, investigatorLocationId,
  isAlly, isEngaged, isInPlay, liveEnemies, locationClues, locationShroud, remainingHealth, remainingSanity, resources, cluesHeld, skillValue,
} from './board.js';
import type { HeuristicDecision } from './heuristicEngine.js';
import { buildTokenModel, chaosFaces, passProbability } from './odds.js';

export type EscalationReason =
  | 'mulligan' | 'crisis' | 'scenario_advance' | 'boss_fight' | 'encounter' | 'story' | 'unknown_effect' | 'near_tie';

export interface Escalation {
  reason: EscalationReason;
  /** critical = survival or a key enemy engaged / at my location: bypasses per-scenario pacing (global ledger still applies). */
  priority: 'critical' | 'high' | 'low';
}

/** Generic "key enemy": Elite, 5+ health, carries doom, or worth victory points. */
export function isKeyEnemy(enemy: RawEnemy, db: CardDb) {
  const card = db.getCardEn(enemy.cardCode);
  const maxHp = enemy.modifiedHealth ?? enemy.printedHealth ?? card?.health ?? 0;
  return /\bElite\b/i.test(card?.traits ?? '') || maxHp >= 5 || tokenCount(enemy.tokens, 'Doom') > 0 || (card?.victory ?? 0) > 0;
}

/** Key enemies that matter now: engaged with someone, or at / adjacent to this investigator's location. */
export function keyEnemiesNear(game: RawGame, me: RawInvestigator, db: CardDb) {
  const here = investigatorLocationId(me);
  const dist = here ? moveDistances(game, here) : new Map<string, number>();
  return liveEnemies(game).filter((e) => {
    if (!isKeyEnemy(e, db)) return false;
    if (Object.values(game.investigators).some((i) => isInPlay(i) && isEngaged(e, i))) return true;
    const loc = enemyLocationId(game, e);
    return loc != null && (dist.get(loc) ?? Infinity) <= 1;
  });
}

function agendaNearlyDone(game: RawGame) {
  return Object.values(game.agendas).some((a) => {
    const threshold = a.modifiedDoomThreshold ?? a.printedDoomThreshold;
    return threshold != null && (a.doom ?? tokenCount(a.tokens, 'Doom')) >= threshold - 2;
  });
}

/** Six generic high-value decision points for the inverted-pyramid hybrid. */
export function escalationTrigger(game: RawGame, me: RawInvestigator, question: FormattedQuestion, d: HeuristicDecision, db: CardDb): Escalation | null {
  if (question.kind !== 'choice' || question.options.length < 2 || d.ranked.length < 2) return null;
  const cat = question.category;
  const opts = question.options;
  const hasCommit = opts.some((o) => o.kind === 'commit');
  const churn = (why: string) => /churn|repeated from identical/.test(why);
  const realWindowChoice = (cat === 'reaction_window' || cat === 'fast_window') &&
    d.ranked.some((r) => opts.find((o) => o.answerIndex === r.answerIndex)?.kind !== 'pass' && !churn(r.why) && r.score > -5);
  const actionLike = cat === 'action_turn' || cat === 'general' || (cat === 'skill_commit' && hasCommit) || realWindowChoice;

  if (cat === 'mulligan') return { reason: 'mulligan', priority: 'high' };

  const incoming = incomingAttack(game, me, db);
  const resignOffered = opts.some((o) => o.earlyResign || /\bResign\b/.test(o.labelEn));
  const crisis = remainingHealth(me) <= 3 || remainingSanity(me) <= 2 || incoming.lethal || resignOffered && agendaNearlyDone(game);
  if (crisis && (actionLike || cat === 'encounter_choice')) return { reason: 'crisis', priority: 'critical' };

  if (cat === 'action_turn' && opts.some((o) => /ACT ABILITY|^\[Objective\]/.test(o.labelEn) ||
    o.kind === 'action' && /\bspend\b[^.]{0,40}\bclues?\b/i.test(`${o.labelEn} ${o.detailEn ?? ''}`) && /\[(?:Ability|Objective)\]|ACT/.test(o.labelEn))) {
    return { reason: 'scenario_advance', priority: 'high' };
  }

  const key = keyEnemiesNear(game, me, db);
  if ((actionLike || cat === 'turn_order') && key.length) {
    const here = investigatorLocationId(me);
    const close = key.some((e) => enemyLocationId(game, e) === here || Object.values(game.investigators).some((i) => isEngaged(e, i)));
    return { reason: 'boss_fight', priority: close ? 'critical' : 'high' };
  }

  if (d.ambiguity === 'encounter') return { reason: 'encounter', priority: 'high' };
  if (d.ambiguity === 'story') return { reason: 'story', priority: 'high' };
  if (d.ambiguity === 'unknown_effect') return { reason: 'unknown_effect', priority: 'low' };
  if (d.ambiguity === 'near_tie') return { reason: 'near_tie', priority: 'low' };
  return null;
}

function name(db: CardDb, code: string | undefined | null) {
  return db.getCardNameEn(code ?? '') || code || '?';
}

function modifierSummary(modifiers: unknown[] | undefined) {
  return modifierTypes(modifiers)
    .filter(({ tag }) => /Skill|Damage|Horror|Health|Sanity|Action|Fight|Evade|Investigat|Shroud|Attack|Engage/i.test(tag))
    .slice(0, 6)
    .map(({ tag, contents }) => contents === undefined ? tag : `${tag} ${JSON.stringify(contents).slice(0, 40)}`)
    .join(', ');
}

function enemyLine(game: RawGame, db: CardDb, e: RawEnemy) {
  const s = enemyStats(e, db, game);
  const kw = ['hunter', 'retaliate', 'alert', 'aloof', 'massive', 'elite'].filter((k) => s[k as keyof typeof s]).join('/');
  const loc = enemyLocationId(game, e);
  const engaged = Object.values(game.investigators).filter((i) => isEngaged(e, i)).map((i) => name(db, i.cardCode));
  const mods = modifierSummary(e.modifiers);
  return `${name(db, e.cardCode)} @${loc ? name(db, game.locations[loc]?.cardCode) : '?'}: fight ${s.fight}, evade ${s.evade}, HP left ${s.hp}, ` +
    `attack ${s.damage}dmg/${s.horror}hor${kw ? `, ${kw}` : ''}${tokenCount(e.tokens, 'Doom') ? `, doom ${tokenCount(e.tokens, 'Doom')}` : ''}` +
    `${e.exhausted ? ', exhausted' : ''}${engaged.length ? `, engaged with ${engaged.join('+')}` : ''}${mods ? `, mods: ${mods}` : ''}`;
}

/** What one attack from this enemy leaves each investigator with (engaging or staying engaged invites it). */
function survivalLine(game: RawGame, db: CardDb, e: RawEnemy) {
  const s = enemyStats(e, db, game);
  return Object.values(game.investigators).filter(isInPlay).map((i) => {
    const hp = remainingHealth(i) - s.damage, san = remainingSanity(i) - s.horror;
    return `if it attacks ${name(db, i.cardCode)}: HP ${hp} SAN ${san}${hp <= 0 || san <= 0 ? ' (DEFEATED unless soaked)' : hp <= 1 || san <= 1 ? ' (one more hit defeats)' : ''}`;
  }).join('; ');
}

/** Compact English board brief for L2: effective stats incl. modifiers, soak, enemy-phase projection, key enemies, odds. */
export function tacticalBrief(game: RawGame, me: RawInvestigator, db: CardDb): string {
  const faces = chaosFaces(game);
  const model = buildTokenModel(game, db, me.cardCode);
  const lines: string[] = ['## Engine tactical brief (computed facts)'];
  for (const inv of Object.values(game.investigators).filter(isInPlay)) {
    const loc = investigatorLocationId(inv);
    const allies = controlledAssets(game, inv).filter((a) => isAlly(db.getCardEn(a.cardCode)))
      .map((a) => { const r = assetRemaining(a, db.getCardEn(a.cardCode)); return `${name(db, a.cardCode)} ${r.damage}hp/${r.horror}san`; });
    const gear = controlledAssets(game, inv).filter((a) => !isAlly(db.getCardEn(a.cardCode)))
      .map((a) => { const uses = tokenCount(a.tokens, 'Ammo', 'Charge', 'Supply', 'Secret', 'Resource'); return `${name(db, a.cardCode)}${uses ? `(${uses} uses)` : ''}`; });
    const inc = incomingAttack(game, inv, db);
    const mods = modifierSummary(inv.modifiers);
    lines.push(`- ${inv.id === me.id ? 'ME ' : ''}${name(db, inv.cardCode)} @${loc ? name(db, game.locations[loc]?.cardCode) : '?'}: ` +
      `effective will ${skillValue(inv, 'willpower')} int ${skillValue(inv, 'intellect')} com ${skillValue(inv, 'combat')} agi ${skillValue(inv, 'agility')}; ` +
      `HP ${remainingHealth(inv)}/${inv.health} SAN ${remainingSanity(inv)}/${inv.sanity}; res ${resources(inv)} clues ${cluesHeld(inv)} actions ${inv.remainingActions ?? 0}` +
      `${hasWeaponInPlay(game, inv, db) ? '; armed' : '; unarmed'}${gear.length ? `; gear: ${gear.join(', ')}` : ''}${allies.length ? `; allies: ${allies.join(', ')}` : ''}` +
      `${mods ? `; modifiers: ${mods}` : ''}; next enemy phase from ready engaged enemies: ${inc.damage}dmg/${inc.horror}hor${inc.lethal ? ' (LETHAL)' : ''}`);
  }
  const key = keyEnemiesNear(game, me, db);
  const here = investigatorLocationId(me);
  const local = enemiesAt(game, here).filter((e) => !key.includes(e));
  if (key.length) lines.push('Key enemies (Elite / 5+ HP / doom / victory):', ...key.map((e) => `- ${enemyLine(game, db, e)}\n  ${survivalLine(game, db, e)}`));
  if (local.length) lines.push('Other enemies at my location:', ...local.map((e) => `- ${enemyLine(game, db, e)}`));
  const odds: string[] = [];
  for (const e of [...key, ...local].slice(0, 4)) {
    const s = enemyStats(e, db, game);
    odds.push(`fight ${name(db, e.cardCode)} ${Math.round(100 * passProbability(faces, skillValue(me, 'combat'), s.fight, model))}% / evade ${Math.round(100 * passProbability(faces, skillValue(me, 'agility'), s.evade, model))}%`);
  }
  const loc = here ? game.locations[here] : undefined;
  if (loc && locationClues(loc)) odds.push(`investigate here ${Math.round(100 * passProbability(faces, skillValue(me, 'intellect'), locationShroud(loc, db), model))}% (${locationClues(loc)} clues)`);
  if (odds.length) lines.push(`My base pass odds (no commits): ${odds.join('; ')}`);
  const symbols = ['Skull', 'Cultist', 'Tablet', 'ElderThing', 'ElderSign'].filter((f) => faces.includes(f)).map((f) => `${f} ${model[f]}`);
  lines.push(`Chaos bag ${faces.length} tokens; symbol estimates: ${symbols.join(', ')}`);
  return lines.join('\n');
}
