import type { CardDb, CardEntry } from '../../data/cardDb.js';
import {
  collectMessageTags, computeValidAmountsFallback, extractAbilityActions, findCardCodeById,
  type FormattedAmountsQuestion, type FormattedChoiceQuestion, type FormattedOption, type FormattedQuestion,
} from '../../translator/choiceFormatter.js';
import { locationPressure, moveDistances } from '../../translator/tacticalSignals.js';
import { tokenCount } from '../../translator/tokens.js';
import type { AnswerPayload, RawGame, RawInvestigator, RawMessage } from '../../types/arkham.js';
import { evaluateL0Rule } from '../l0Rules.js';
import { SharedBlackboard } from './blackboard.js';
import {
  assetRemaining, cardText, cluesHeld, controlledAssets, engagedWith, enemiesAt, enemyStats, enemyThreat,
  extraDamageFromText, hasWeaponInPlay, incomingAttack, investigatorLocationId, isAlly, isEngaged, isValuableAsset,
  isWeapon, liveEnemies, locationClues, locationShroud, remainingHealth, remainingSanity, resources, shroudReductionFromText,
  skillBonusFromText, skillValue, teammates, type Skill,
} from './board.js';
import { buildHeatmap, fighterness, potential, type LocationHeat } from './heatmap.js';
import { breakdownProbability, buildTokenModel, chaosFaces, passProbability, type TokenModel } from './odds.js';
import { actObjective, type ActObjective } from './objective.js';
import { rankSoak, type SoakTarget } from './soak.js';

export type Ambiguity = 'none' | 'story' | 'encounter' | 'unknown_effect' | 'near_tie';

export interface HeuristicCandidate {
  answerIndex: number;
  score: number;
  label: string;
  why: string;
}

export interface HeuristicDecision {
  answerPayload: AnswerPayload;
  label: string;
  labelZh: string;
  reason: string;
  ranked: HeuristicCandidate[];
  ambiguity: Ambiguity;
  /** Score gap between the best and second-best candidate (Infinity when unique). */
  margin: number;
  /** Records blackboard side effects for the option actually submitted. */
  commit?: (answerIndex: number) => void;
}

export interface HeuristicInput {
  game: RawGame;
  playerId: string;
  question: FormattedQuestion;
  db: CardDb;
  blackboard?: SharedBlackboard;
  /** When false, the caller records the finally submitted option via HeuristicDecision.commit. */
  record?: boolean;
}

type Act =
  | 'fight' | 'evade' | 'engage' | 'investigate' | 'move' | 'draw' | 'resource' | 'play' | 'resign' | 'parley'
  | 'ability' | 'end_turn' | 'commit' | 'uncommit' | 'start_test' | 'pass' | 'assign' | 'auto_all' | 'discard' | 'other';

interface Info {
  opt: FormattedOption;
  act: Act;
  enemyId?: string;
  locationId?: string;
  investigatorId?: string;
  assetId?: string;
  cardCode?: string;
  cardId?: string;
  sourceTag?: string;
  abilityType?: string;
  isAct: boolean;
  tokenType?: 'damage' | 'horror';
}

interface Ctx {
  game: RawGame;
  db: CardDb;
  me: RawInvestigator;
  here: string | null;
  faces: string[];
  model: TokenModel;
  objective: ActObjective;
  bb: SharedBlackboard;
  heat: Map<string, LocationHeat>;
  fight: number;
}

const SKILL_TAGS: Record<string, Skill> = {
  SkillWillpower: 'willpower', SkillIntellect: 'intellect', SkillCombat: 'combat', SkillAgility: 'agility',
};

function str(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

function unwrapTarget(t: { tag: string; contents?: unknown } | undefined | null): { tag: string; contents?: unknown } | undefined {
  if (!t) return undefined;
  if (t.tag === 'LabeledTarget' && Array.isArray(t.contents) && t.contents[1] && typeof t.contents[1] === 'object') {
    return unwrapTarget(t.contents[1] as { tag: string; contents?: unknown });
  }
  if (t.tag === 'ProxyTarget' && Array.isArray(t.contents) && t.contents[0] && typeof t.contents[0] === 'object') {
    return unwrapTarget(t.contents[0] as { tag: string; contents?: unknown });
  }
  return t;
}

function codeFromSource(game: RawGame, src: { tag: string; contents?: unknown } | undefined) {
  const id = str(src?.contents) ?? (Array.isArray(src?.contents) ? str(src?.contents[0]) : undefined);
  if (!id) return undefined;
  return findCardCodeById(game, id) ?? game.locations[id]?.cardCode ?? (src?.tag === 'ActSource' || src?.tag === 'AgendaSource' ? id : undefined);
}

export function analyzeOption(opt: FormattedOption, game: RawGame): Info {
  const raw: RawMessage | undefined = opt.raw;
  const info: Info = { opt, act: 'other', isAct: false };
  const base: Partial<Record<FormattedOption['kind'], Act>> = {
    pass: 'pass', end_turn: 'end_turn', start_test: 'start_test', apply_results: 'start_test', commit: 'commit',
    uncommit: 'uncommit', assign_damage_horror: 'assign', auto_all: 'auto_all',
  };
  info.act = base[opt.kind] ?? 'other';
  if (!raw) return info;
  switch (raw.tag) {
    case 'FightLabel': case 'FightLabelWithSkill': info.act = 'fight'; info.enemyId = raw.enemyId; return info;
    case 'EvadeLabel': case 'EvadeLabelWithSkill': info.act = 'evade'; info.enemyId = raw.enemyId; return info;
    case 'EngageLabel': info.act = 'engage'; info.enemyId = raw.enemyId; return info;
    case 'ComponentLabel': case 'AuxiliaryComponentLabel': {
      const c = raw.component;
      if (c?.tag === 'InvestigatorDeckComponent') info.act = 'draw';
      else if (c?.tokenType === 'ResourceToken') info.act = 'resource';
      else if (c?.tokenType === 'DamageToken' || c?.tokenType === 'HorrorToken') {
        info.act = 'assign';
        info.tokenType = c.tokenType === 'DamageToken' ? 'damage' : 'horror';
        info.investigatorId = c.investigatorId;
        info.assetId = c.assetId;
      }
      return info;
    }
    case 'AbilityLabel': {
      const ab = raw.ability;
      const actions = extractAbilityActions(ab?.type?.actions, 'en').map((a) => a.toLowerCase());
      const src = ab?.source;
      info.sourceTag = src?.tag;
      info.abilityType = ab?.type?.tag;
      info.cardCode = ab?.cardCode ?? codeFromSource(game, src);
      const tgt = unwrapTarget(ab?.target ?? undefined);
      if (tgt?.tag === 'EnemyTarget') info.enemyId = str(tgt.contents);
      if (!info.enemyId && src?.tag === 'EnemySource') info.enemyId = str(src.contents);
      if (src?.tag === 'LocationSource') info.locationId = str(src.contents);
      if (tgt?.tag === 'LocationTarget') info.locationId = str(tgt.contents);
      info.isAct = src?.tag === 'ActSource' || /ACT ABILITY/.test(opt.labelEn) || (ab?.type?.tag ?? '').includes('Objective');
      const order: Act[] = ['fight', 'evade', 'engage', 'investigate', 'move', 'draw', 'resource', 'resign', 'parley', 'play'];
      info.act = order.find((a) => actions.includes(a)) ?? (opt.kind === 'fast_or_reaction' ? 'other' : 'ability');
      if (opt.kind === 'fast_or_reaction' && info.act === 'other') info.act = 'ability';
      return info;
    }
    case 'TargetLabel': {
      const t = unwrapTarget(raw.target);
      const id = str(t?.contents);
      if (t?.tag === 'CardIdTarget' && id) { info.cardId = id; info.cardCode = findCardCodeById(game, id) ?? undefined; }
      if (t?.tag === 'CardCodeTarget' && id) info.cardCode = id;
      if (t?.tag === 'LocationTarget') info.locationId = id;
      if (t?.tag === 'EnemyTarget') info.enemyId = id;
      if (t?.tag === 'InvestigatorTarget') info.investigatorId = id;
      if (t?.tag === 'AssetTarget') { info.assetId = id; info.cardCode = id ? game.assets[id]?.cardCode : undefined; }
      const label = opt.labelEn;
      const prefixes: [RegExp, Act][] = [
        [/^Uncommit /, 'uncommit'], [/^Commit /, 'commit'], [/^Play /, 'play'], [/^Move to /, 'move'],
        [/^Investigate /, 'investigate'], [/^Fight /, 'fight'], [/^Evade /, 'evade'], [/^Engage /, 'engage'],
        [/^Discard \/ Mulligan /, 'discard'], [/^Assign damage\/horror/, 'assign'],
      ];
      info.act = prefixes.find(([re]) => re.test(label))?.[1] ?? info.act;
      if (info.act === 'assign') {
        const tags: string[] = [];
        collectMessageTags(raw.messages, tags);
        info.tokenType = tags.some((x) => /Horror/.test(x)) && !tags.some((x) => /Damage/.test(x)) ? 'horror' : 'damage';
      }
      return info;
    }
    case 'CardLabel': info.cardCode = raw.cardCode; return info;
    case 'PortraitLabel': info.investigatorId = raw.investigatorId; return info;
    default: return info;
  }
}

function aooPenalty(opt: FormattedOption, me?: RawInvestigator) {
  if (opt.lethalOpportunityAttack) return -400;
  if (!opt.opportunityAttack) return 0;
  const m = opt.labelEn.match(/AoO: \+(\d+) damage, \+(\d+) horror/);
  if (!m) return -10;
  const dmg = Number(m[1]), hor = Number(m[2]);
  // Each point hurts more as the buffer shrinks; a near-defeat investigator should not trade health for tempo.
  const weight = (left: number, hit: number) => hit <= 0 ? 0 : left - hit <= 2 ? 12 : left - hit <= 4 ? 8 : 5;
  const hp = me ? remainingHealth(me) : 6, san = me ? remainingSanity(me) : 6;
  return -3 - dmg * weight(hp, dmg) - hor * weight(san, hor);
}

/** Keep value of a card in hand: higher = more worth keeping (used for mulligan/discard/commit cost). */
export function cardKeepValue(card: CardEntry | undefined, ctx: Pick<Ctx, 'game' | 'me' | 'db'>): number {
  if (!card) return 0;
  const text = card.text ?? '';
  if (/weakness/i.test(card.subtype_code ?? '') || card.type_code === 'treachery' || card.type_code === 'enemy') return -10;
  if (card.type_code === 'asset') {
    if (isWeapon(card)) return hasWeaponInPlay(ctx.game, ctx.me, ctx.db) ? 4 : 9;
    if (isAlly(card)) return controlledAssets(ctx.game, ctx.me).some((a) => isAlly(ctx.db.getCardEn(a.cardCode))) ? 4 : 8;
    if (/You get \+\d|\+\d \[/i.test(text)) return 7;
    return (card.cost ?? 0) >= 5 ? 3 : 5;
  }
  if (card.type_code === 'event') {
    if (/Discover \d+ clue/i.test(text)) return 6;
    if (/Gain \d+ resources/i.test(text)) return 5;
    if (/<b>Fight\.<\/b>/i.test(text)) return 5;
    if (/for a \[\[Weapon\]\]/i.test(text)) return hasWeaponInPlay(ctx.game, ctx.me, ctx.db) ? 1 : 6;
    if (/Cancel/i.test(text)) return 4;
    return 3;
  }
  if (card.type_code === 'skill') return 2 + (card.skill_wild ?? 0);
  return 3;
}

function genericTextScore(text: string, me?: RawInvestigator) {
  let s = 0;
  const hp = me ? remainingHealth(me) : 5, san = me ? remainingSanity(me) : 5;
  const harm = (left: number) => left <= 2 ? 12 : left <= 4 ? 5 : 3;
  for (const m of text.matchAll(/(\d+)\s+damage/gi)) s -= Number(m[1]) * harm(hp);
  for (const m of text.matchAll(/(\d+)\s+horror/gi)) s -= Number(m[1]) * harm(san);
  // Clues are scenario progress; giving them up costs more than a point of healthy damage.
  for (const m of text.matchAll(/(?:place|lose|spend|remove|discard)s?\s+(\d+|an?)\s+(?:of your\s+)?clues?/gi)) s -= (Number(m[1]) || 1) * 7;
  for (const m of text.matchAll(/(?:place|add)s?\s+(\d+)\s+doom/gi)) s -= Number(m[1]) * 10;
  for (const m of text.matchAll(/lose\s+(\d+)\s+resources?/gi)) s -= Number(m[1]) * 2;
  if (/lose (?:\d+|an?|all) actions?/i.test(text)) s -= 10;
  if (/\bdiscard/i.test(text)) s -= 3;
  if (/\bdefeated|\beliminat|\btrauma/i.test(text)) s -= 30;
  if (/\bresign|\bflee|\brun away/i.test(text)) s -= 15;
  if (/\b(?:gain|draw|heal|discover|cancel|search)\b/i.test(text)) s += 4;
  if (/automatically fail/i.test(text)) s -= 12;
  if (/automatically succeed/i.test(text)) s += 12;
  return s;
}

function rankChoice(scored: Array<{ opt: FormattedOption; score: number; why: string }>) {
  return scored
    .map(({ opt, score, why }) => ({ answerIndex: opt.answerIndex, score: Math.round(score * 100) / 100, label: opt.labelEn, why }))
    .sort((a, b) => b.score - a.score || a.answerIndex - b.answerIndex);
}

// ---------------------------------------------------------------------------------------------
// Action turn
// ---------------------------------------------------------------------------------------------

function fightValue(ctx: Ctx, enemyId: string, combatBonus: number, damageBonus: number, opts: { limited?: boolean; event?: boolean; skill?: Skill } = {}) {
  const enemy = ctx.game.enemies[enemyId];
  if (!enemy) return { score: -5, why: 'unknown enemy' };
  const s = enemyStats(enemy, ctx.db, ctx.game);
  const skill = skillValue(ctx.me, opts.skill ?? 'combat') + combatBonus;
  const p = passProbability(ctx.faces, skill, s.fight, ctx.model);
  const dmg = 1 + damageBonus;
  const kill = dmg >= s.hp;
  const threat = enemyThreat(enemy, ctx.db);
  const engagedMe = isEngaged(enemy, ctx.me);
  const engagedMate = teammates(ctx.game, ctx.me).some((m) => isEngaged(enemy, m));
  const avoid = engagedMe && !enemy.exhausted ? (s.damage + s.horror) * 3 : 0;
  const killValue = 10 + threat * 4 + avoid + (engagedMate ? 8 : 0) + (ctx.objective.enemies.has(enemyId) ? 25 : 0);
  let score = p * (kill ? killValue : killValue * Math.min(1, dmg / s.hp) * 0.6);
  if (engagedMe) score += 3;
  if (s.retaliate && !enemy.exhausted) score -= (1 - p) * (s.damage + s.horror) * 4;
  if (engagedMate && !engagedMe) score -= (1 - p) * 12;
  if (opts.limited) {
    score -= 2;
    const basic = passProbability(ctx.faces, skillValue(ctx.me, 'combat'), s.fight, ctx.model);
    if (s.hp <= 1 && basic >= 0.55) score -= 8;
  }
  if (opts.event) score -= 4;
  if (incomingAttack(ctx.game, ctx.me, ctx.db).lethal && engagedMe) score += 30 * p;
  return { score, why: `fight P=${p.toFixed(2)} dmg ${dmg} vs hp ${s.hp}${kill ? ' (kill)' : ''} threat ${threat}` };
}

function evadeValue(ctx: Ctx, enemyId: string, agilityBonus: number) {
  const enemy = ctx.game.enemies[enemyId];
  if (!enemy || !isEngaged(enemy, ctx.me)) return { score: -3, why: 'evade without engagement' };
  const s = enemyStats(enemy, ctx.db, ctx.game);
  const p = passProbability(ctx.faces, skillValue(ctx.me, 'agility') + agilityBonus, s.evade, ctx.model);
  const bestFight = passProbability(ctx.faces, skillValue(ctx.me, 'combat') + (hasWeaponInPlay(ctx.game, ctx.me, ctx.db) ? 1 : 0), s.fight, ctx.model);
  const threat = enemyThreat(enemy, ctx.db);
  const avoid = enemy.exhausted ? 0 : (s.damage + s.horror) * 3;
  let score = p * (avoid + 4 + threat * 0.5);
  if (bestFight < 0.4 || s.hp >= 4) score += p * 4;
  const here = ctx.here ? ctx.heat.get(ctx.here) : undefined;
  if (here && here.clues > 0 && ctx.fight < 0.8) score += p * 4;
  if (incomingAttack(ctx.game, ctx.me, ctx.db).lethal) score += p * 30;
  if (s.alert && !enemy.exhausted) score -= (1 - p) * (s.damage + s.horror) * 4;
  return { score, why: `evade P=${p.toFixed(2)} (fight P=${bestFight.toFixed(2)})` };
}

function engageValue(ctx: Ctx, enemyId: string) {
  const enemy = ctx.game.enemies[enemyId];
  if (!enemy) return { score: -3, why: 'unknown enemy' };
  if (enemy.exhausted) return { score: -4, why: 'exhausted enemy is harmless until it readies' };
  {
    // Never volunteer to take an attack that leaves us at or below one health/sanity.
    const s = enemyStats(enemy, ctx.db, ctx.game);
    if (remainingHealth(ctx.me) - s.damage <= 1 || remainingSanity(ctx.me) - s.horror <= 1) return { score: -25, why: 'engaging would leave me one hit from defeat' };
  }
  const mates = teammates(ctx.game, ctx.me).filter((m) => isEngaged(enemy, m));
  if (mates.length) {
    const better = mates.every((m) => skillValue(ctx.me, 'combat') > skillValue(m, 'combat') || remainingHealth(m) <= 2);
    return { score: better ? 22 : 3, why: better ? 'take enemy off weaker teammate' : 'teammate handles it' };
  }
  return { score: ctx.fight >= 1 ? 10 : 1, why: 'engage loose enemy' };
}

function investigateValue(ctx: Ctx, locationId: string | null | undefined, cardCode?: string, limited = false) {
  const loc = locationId ? ctx.game.locations[locationId] : undefined;
  if (!loc) return { score: 1, why: 'no location' };
  const clues = locationClues(loc);
  if (clues === 0) return { score: 0.5, why: 'no clues here' };
  if (ctx.me.cannotDiscoverClues?.length) return { score: 0, why: 'cannot discover clues' };
  const text = cardText(ctx.db, cardCode);
  let intellect = skillValue(ctx.me, 'intellect') + skillBonusFromText(text, 'intellect');
  for (const a of controlledAssets(ctx.game, ctx.me)) {
    const t = cardText(ctx.db, a.cardCode);
    if (/\+(\d+) \[intellect\] while investigating/i.test(t)) intellect += skillBonusFromText(t, 'intellect');
  }
  const shroud = Math.max(0, locationShroud(loc, ctx.db) - shroudReductionFromText(text));
  const p = passProbability(ctx.faces, intellect, shroud, ctx.model);
  const p2 = passProbability(ctx.faces, intellect, shroud, ctx.model, 2);
  const marginPayoff = /succeed[^.]*by 2 or more while investigating/i.test(cardText(ctx.db, ctx.me.cardCode));
  let score = p * (16 + 5 * Math.min(clues, 2)) + (marginPayoff ? p2 * 8 : 0);
  if (/discover 1 additional clue/i.test(text)) score += p * 8;
  if (limited) score -= 1.5;
  return { score, why: `investigate P=${p.toFixed(2)} shroud ${shroud} clues ${clues}` };
}

function bestTarget(ctx: Ctx): LocationHeat | undefined {
  if (!ctx.here) return undefined;
  const hereValue = ctx.heat.get(ctx.here)?.value ?? 0;
  let best: LocationHeat | undefined;
  let bestScore = hereValue;
  for (const [id, d] of moveDistances(ctx.game, ctx.here)) {
    const h = ctx.heat.get(id);
    if (!h || id === ctx.here || h.value <= 1) continue;
    const s = h.value * 0.85 ** d;
    if (s > bestScore) { best = h; bestScore = s; }
  }
  return best;
}

function moveValue(ctx: Ctx, dest: string | undefined, opt: FormattedOption) {
  if (!dest || !ctx.game.locations[dest]) return { score: 1, why: 'unknown destination' };
  if (dest === ctx.here) return { score: -5, why: 'already here' };
  const cur = ctx.here ? potential(ctx.game, ctx.heat, ctx.here) : 0;
  const next = potential(ctx.game, ctx.heat, dest);
  const h = ctx.heat.get(dest)!;
  let score = 2 + 2.5 * (next - cur) + (next > cur + 0.5 ? 4 : 0);
  // Path progress: stepping closer to the best reachable target (even 2+ moves away) is worth real tempo.
  const target = bestTarget(ctx);
  if (target && ctx.here) {
    const fromHere = moveDistances(ctx.game, ctx.here).get(target.id) ?? Infinity;
    const fromDest = moveDistances(ctx.game, dest).get(target.id) ?? Infinity;
    if (fromDest < fromHere) score += 6 + target.value * 0.8;
  }
  if (h.revealed && h.clues > 0) score += 3;
  if (!h.revealed) score += 2;
  // Hysteresis: only block bouncing back within the same round while the current spot still has value.
  const hereValue = ctx.here ? ctx.heat.get(ctx.here)?.value ?? 0 : 0;
  const movedThisRound = ctx.bb.movesThisRound(ctx.me.id) >= 1;
  if (movedThisRound && hereValue > 0.5 && ctx.bb.justLeft(ctx.me.id, dest)) score -= 8;
  if (danger(ctx) && (h.threat > 0 || h.hunterRisk > 0)) score -= 20;
  if (ctx.bb.movesThisRound(ctx.me.id) >= 3) score -= 4;
  const pressure = locationPressure(ctx.game, ctx.me, ctx.db, dest);
  const remainingAfter = Math.max(0, (ctx.me.remainingActions ?? 1) - 1);
  if (pressure.dangerous) score -= remainingAfter >= 1 && (ctx.fight >= 1 || target) ? 12 : 35;
  else if (pressure.count && ctx.fight < 0.8) score -= 3 * pressure.count;
  if (h.hunterRisk && ctx.fight < 0.8) score -= Math.min(6, h.hunterRisk);
  // Evacuation trap: entering a hot location with no action left to act there.
  if (h.threat > 0 && remainingAfter < 1 && ctx.fight < 1) score -= 8;
  if (h.teammates && h.clues <= 1 && h.enemyValue === 0) score -= 2;
  // Non-fighters step away from enemies (including ones just evaded) toward an enemy-free location.
  if (ctx.fight < 0.8 && enemiesAt(ctx.game, ctx.here).length && !enemiesAt(ctx.game, dest).length) score += 5;
  // After a successful evade the enemy readies and re-engages at upkeep if we stay: leave unless clues hold us here.
  const evadedHere = enemiesAt(ctx.game, ctx.here).some((e) => e.exhausted && !e.engagedInvestigators?.length && !isEngaged(e, ctx.me));
  const readyAtDest = enemiesAt(ctx.game, dest).some((e) => !e.exhausted);
  if (evadedHere && !readyAtDest) score += locationClues(ctx.game.locations[ctx.here ?? '']) > 0 && ctx.fight < 0.8 ? 4 : 9;
  if (opt.highConsequence) score -= 5;
  return { score, why: `move potential ${next.toFixed(1)} vs here ${cur.toFixed(1)}` };
}

function playValue(ctx: Ctx, info: Info): { score: number; why: string } {
  const card = ctx.db.getCardEn(info.cardCode);
  if (!card) return { score: 2, why: 'unknown card' };
  const text = card.text ?? '';
  const fast = /^Fast\./m.test(text) ? 2 : 0;
  const here = ctx.here;
  const enemiesHere = enemiesAt(ctx.game, here);
  if (card.type_code === 'asset') {
    const assets = controlledAssets(ctx.game, ctx.me);
    if (isWeapon(card)) {
      const armed = hasWeaponInPlay(ctx.game, ctx.me, ctx.db);
      return { score: armed ? 4 : 20 + (enemiesHere.length ? 14 : 6) + (ctx.me.combat >= 4 ? 8 : 0) + fast, why: armed ? 'already armed' : 'arm up' };
    }
    if (isAlly(card)) {
      const hasAlly = assets.some((a) => isAlly(ctx.db.getCardEn(a.cardCode)));
      return { score: hasAlly ? -10 : 28 + fast, why: hasAlly ? 'ally slot full' : 'ally: soak + bonus' };
    }
    if (/You get \+\d|\+\d \[\w+\]|maximum hand size|Draw \d cards/i.test(text)) return { score: 22 + fast - (card.cost ?? 0) * 0.5, why: 'engine asset' };
    if (/\bUses \(/i.test(text)) return { score: 20 + fast, why: 'tool asset' };
    return { score: 14 + fast - (card.cost ?? 0) * 0.5, why: 'asset' };
  }
  if (card.type_code === 'event') {
    if (/<b>Fight\.<\/b>/i.test(text)) {
      const skill: Skill = /Add your \[willpower\] value/i.test(text) ? 'willpower' : 'combat';
      const bonus = skill === 'willpower' ? skillValue(ctx.me, 'combat') : skillBonusFromText(text, 'combat');
      const targets = enemiesHere.length ? enemiesHere : [];
      if (!targets.length) return { score: -5, why: 'no fight target' };
      const best = targets.map((e) => fightValue(ctx, e.id, skill === 'willpower' ? 0 : bonus, extraDamageFromText(text), { event: true, skill }))
        .sort((a, b) => b.score - a.score)[0];
      return best;
    }
    if (/<b>Evade\.<\/b>/i.test(text)) {
      const engaged = engagedWith(ctx.game, ctx.me);
      return engaged.length ? evadeValue(ctx, engaged[0].id, skillBonusFromText(text, 'agility')) : { score: -5, why: 'nothing to evade' };
    }
    if (/Discover \d+ clues? at your location/i.test(text)) {
      const clues = locationClues(here ? ctx.game.locations[here] : undefined);
      return clues ? { score: 27 + fast, why: 'testless clue' } : { score: -10, why: 'no clue here' };
    }
    if (/Gain \d+ resources/i.test(text) && !/Choose another investigator/i.test(text)) {
      return { score: resources(ctx.me) < 4 ? 13 : 4, why: 'economy' };
    }
    if (/Choose another investigator at your location/i.test(text) && /resources/i.test(text)) {
      return { score: teammates(ctx.game, ctx.me).some((m) => investigatorLocationId(m) === here) ? 12 : -10, why: 'shared economy' };
    }
    if (/Draw X cards, where X is the number of clues/i.test(text)) {
      return { score: cluesHeld(ctx.me) >= 2 ? 10 : -4, why: 'clue-based draw' };
    }
    if (/Draw \d+ cards?/i.test(text)) return { score: (ctx.me.hand?.length ?? 0) <= 4 ? 11 : 3, why: 'card draw' };
    if (/for a \[\[Weapon\]\]/i.test(text)) {
      const handWeapon = (ctx.me.hand ?? []).some((c) => isWeapon(ctx.db.getCardEn('contents' in c ? (c.contents as { cardCode: string }).cardCode : c.cardCode)));
      return hasWeaponInPlay(ctx.game, ctx.me, ctx.db) || handWeapon ? { score: -5, why: 'weapon available' } : { score: 30, why: 'tutor weapon' };
    }
    if (/\bheals?\b/i.test(text)) {
      const hurt = ctx.me.health - remainingHealth(ctx.me) + ctx.me.sanity - remainingSanity(ctx.me);
      return { score: hurt >= 2 ? 14 : -5, why: 'healing' };
    }
    if (/Move that investigator to a connecting location/i.test(text)) {
      const best = Math.max(0, ...(ctx.game.locations[here ?? '']?.connectedLocations ?? []).map((d) => moveValue(ctx, d, info.opt).score));
      return { score: best - 2, why: 'free move' };
    }
    return { score: 3 + fast, why: 'event' };
  }
  return { score: 2, why: card.type_code ?? 'card' };
}

function resignValue(ctx: Ctx) {
  const incoming = incomingAttack(ctx.game, ctx.me, ctx.db);
  const agendas = Object.values(ctx.game.agendas);
  const clock = agendas.some((a) => {
    const threshold = a.modifiedDoomThreshold ?? a.printedDoomThreshold ?? 99;
    return (a.doom ?? tokenCount(a.tokens, 'Doom')) >= threshold - 1;
  });
  const scenario = ctx.game.scenario ?? ctx.game.mode?.These?.[1] ?? ctx.game.mode?.That;
  const stack = scenario?.agendaStack;
  const remainingAgendas = Array.isArray(stack) ? stack.reduce((n, [, cards]) => n + cards.length, 0)
    : stack ? Object.values(stack).reduce((n, cards) => n + cards.length, 0) : 1;
  const finalAgenda = remainingAgendas <= 1;
  if (incoming.lethal && (remainingHealth(ctx.me) <= 1 || remainingSanity(ctx.me) <= 1)) return { score: 45, why: 'resign to avoid defeat' };
  if (finalAgenda && clock) return { score: 60, why: 'final agenda about to advance' };
  return { score: -60, why: 'never resign early' };
}

function abilityValue(ctx: Ctx, info: Info) {
  if (info.isAct) return { score: 95, why: 'advance scenario' };
  const text = cardText(ctx.db, info.cardCode);
  if (info.sourceTag === 'TreacherySource' || ctx.db.getCardEn(info.cardCode)?.type_code === 'treachery') return { score: 14, why: 'clear treachery' };
  if (/Test \[(\w+)\] \((\d+)\)/i.test(text)) {
    const [, sk, diff] = text.match(/Test \[(\w+)\] \((\d+)\)/i)!;
    const p = passProbability(ctx.faces, skillValue(ctx.me, sk.toLowerCase() as Skill), Number(diff), ctx.model);
    return { score: p * 14, why: `ability test P=${p.toFixed(2)}` };
  }
  if (info.sourceTag === 'LocationSource') return { score: /clue/i.test(info.opt.labelEn) ? 2 : 4, why: 'location ability' };
  return { score: 5, why: 'ability' };
}

function danger(ctx: Ctx) {
  return remainingHealth(ctx.me) <= 2 || remainingSanity(ctx.me) <= 2;
}

function scoreActionTurn(ctx: Ctx, infos: Info[]) {
  const hand = ctx.me.hand?.length ?? 0;
  const res = resources(ctx.me);
  const fragile = danger(ctx);
  return infos.map((info) => {
    const { opt } = info;
    let r: { score: number; why: string };
    const text = cardText(ctx.db, info.cardCode);
    const limited = /\bUses \(/i.test(text);
    switch (info.act) {
      case 'fight': {
        const targets = info.enemyId ? [info.enemyId] : enemiesAt(ctx.game, ctx.here).map((e) => e.id);
        const cb = info.cardCode && info.opt.rawTag === 'AbilityLabel' ? skillBonusFromText(text, 'combat') : 0;
        const dmg = info.cardCode && info.opt.rawTag === 'AbilityLabel' ? extraDamageFromText(text) : 0;
        if (info.opt.rawTag === 'TargetLabel' && info.cardCode && ctx.db.getCardEn(info.cardCode)?.type_code === 'event') {
          r = playValue(ctx, info);
          break;
        }
        r = targets.length
          ? targets.map((id) => fightValue(ctx, id, cb, dmg, { limited })).sort((a, b) => b.score - a.score)[0]
          : { score: -5, why: 'no target' };
        break;
      }
      case 'evade': {
        const targets = info.enemyId ? [info.enemyId] : engagedWith(ctx.game, ctx.me).map((e) => e.id);
        r = targets.length ? evadeValue(ctx, targets[0], skillBonusFromText(text, 'agility')) : { score: -5, why: 'no target' };
        break;
      }
      case 'engage': r = info.enemyId ? engageValue(ctx, info.enemyId) : { score: 1, why: 'engage' }; break;
      case 'investigate': r = investigateValue(ctx, info.locationId ?? ctx.here, info.opt.rawTag === 'AbilityLabel' ? info.cardCode : undefined, limited); break;
      case 'move': r = moveValue(ctx, info.locationId, opt); break;
      case 'draw': r = { score: 5 + (hand <= 3 ? 4 : 0) - (hand >= 8 ? 6 : 0), why: 'draw' }; break;
      case 'resource': {
        const want = (ctx.me.hand ?? []).some((c) => {
          const card = ctx.db.getCardEn('contents' in c ? (c.contents as { cardCode: string }).cardCode : c.cardCode);
          return card?.type_code === 'asset' && (card.cost ?? 0) > res && cardKeepValue(card, ctx) >= 7;
        });
        r = { score: 4 + (res < 2 ? 2 : 0) + (want ? 4 : 0), why: 'resource' };
        break;
      }
      case 'play': r = playValue(ctx, info); break;
      case 'resign': r = resignValue(ctx); break;
      case 'parley': r = { score: 6, why: 'parley' }; break;
      case 'ability': r = abilityValue(ctx, info); break;
      case 'end_turn': r = { score: 0, why: 'end turn' }; break;
      case 'pass': r = { score: 0, why: 'pass' }; break;
      default: r = { score: opt.earlyResign ? -60 : 2, why: 'other' };
    }
    let score = r.score;
    if (fragile) {
      // Survival mode: shed engagements, add soak, never volunteer for more enemies.
      if (info.act === 'evade') score += 12;
      if (info.act === 'engage') score -= 20;
      if (info.act === 'play' && isAlly(ctx.db.getCardEn(info.cardCode)) && r.score > 0) score += 10;
    }
    if (opt.earlyResign && info.act !== 'resign') score = Math.min(score, resignValue(ctx).score);
    if (info.act !== 'fight' && info.act !== 'evade' && info.act !== 'resign' && info.act !== 'parley') score += aooPenalty(opt, ctx.me);
    return { opt, score, why: r.why };
  });
}

// ---------------------------------------------------------------------------------------------
// Skill commits
// ---------------------------------------------------------------------------------------------

function commitBonus(ctx: Ctx, card: CardEntry) {
  const test = ctx.game.skillTest;
  const tested = test?.type?.tag === 'SkillSkillTest' ? str(test.type.contents) : undefined;
  if (test?.iconValues?.length) {
    return test.iconValues.reduce((total, [icon, weight]) => {
      const skill = icon.tag === 'WildIcon' ? 'wild' : icon.tag === 'SkillIcon' ? SKILL_TAGS[icon.contents ?? ''] : undefined;
      const field = skill ? `skill_${skill}` as keyof CardEntry : undefined;
      return total + (field ? Number(card[field] ?? 0) : 0) * weight;
    }, 0);
  }
  const skill = tested ? SKILL_TAGS[tested] : undefined;
  return (skill ? Number(card[`skill_${skill}` as keyof CardEntry] ?? 0) : 0) + (card.skill_wild ?? 0);
}

function scoreSkillCommit(ctx: Ctx, infos: Info[]) {
  const test = ctx.game.skillTest;
  const bd = test?.valueBreakdown;
  const action = (test?.action ?? '').toLowerCase();
  const p0 = bd ? breakdownProbability(bd, 0, ctx.model) : 0.5;
  const mine = test?.investigator === ctx.me.id;
  const stake = action === 'investigate' ? 1.1 : action === 'fight' ? 1.2 : action === 'evade' ? 1.1 : 1.4;
  const marginPayoff = mine && action === 'investigate' && /by 2 or more while investigating/i.test(cardText(ctx.db, ctx.me.cardCode));
  return infos.map((info) => {
    const { opt } = info;
    if (info.act === 'start_test') return { opt, score: 0, why: `resolve test (P=${p0.toFixed(2)})` };
    if (info.act === 'uncommit') return { opt, score: -20, why: 'keep commits' };
    if (info.act === 'pass') return { opt, score: -0.5, why: 'pass' };
    const card = ctx.db.getCardEn(info.cardCode);
    if (info.act === 'commit' && card && bd) {
      const bonus = commitBonus(ctx, card);
      const p1 = breakdownProbability(bd, bonus, ctx.model);
      const text = card.text ?? '';
      let cost = card.type_code === 'skill' ? 0.06 : card.type_code === 'event' ? 0.2
        : isWeapon(card) ? 0.6 : isAlly(card) ? 0.5 : 0.35;
      if (card.type_code === 'skill') {
        if (action === 'fight' && /during an attack/i.test(text)) cost -= 0.08;
        if (action === 'investigate' && /while investigating/i.test(text)) cost -= 0.08;
        if (/draw 1 card/i.test(text)) cost -= 0.04;
      }
      let gain = (p1 - p0) * stake;
      if (marginPayoff) gain += (breakdownProbability(bd, bonus, ctx.model, 2) - breakdownProbability(bd, 0, ctx.model, 2)) * 0.3;
      if (p0 >= 0.92 || p1 < 0.2) gain = Math.min(gain, 0);
      return { opt, score: (gain - cost) * 50, why: `commit +${bonus}: P ${p0.toFixed(2)}→${p1.toFixed(2)}, cost ${cost.toFixed(2)}` };
    }
    if (info.act === 'ability' || opt.kind === 'fast_or_reaction') {
      const text = cardText(ctx.db, info.cardCode);
      const tested = test?.type?.tag === 'SkillSkillTest' ? SKILL_TAGS[str(test.type.contents) ?? ''] : undefined;
      const m = tested && /Spend 1 resource: You get \+1 \[(\w+)\] for this skill test/i.test(text) && text.includes(`[${tested}]`);
      if (m && bd && mine) {
        const p1 = breakdownProbability(bd, 1, ctx.model);
        return { opt, score: ((p1 - p0) * stake - 0.08) * 50, why: `pump +1: P→${p1.toFixed(2)}` };
      }
      return { opt, score: -1, why: 'ability during test' };
    }
    if (info.act === 'play') return { opt, score: p0 < 0.55 && mine ? 4 : -2, why: 'play during test' };
    return { opt, score: -1, why: 'other' };
  });
}

// ---------------------------------------------------------------------------------------------
// Windows, damage, mulligan, generic choices
// ---------------------------------------------------------------------------------------------

function scoreWindow(ctx: Ctx, infos: Info[]) {
  return infos.map((info) => {
    const { opt } = info;
    if (info.act === 'pass') return { opt, score: 0, why: 'pass' };
    const code = info.cardCode;
    const text = cardText(ctx.db, code);
    const reaction = (info.abilityType ?? '').includes('Reaction') || /^\[Reaction\]/.test(opt.labelEn);
    if (info.act === 'play' || opt.rawTag === 'TargetLabel') {
      if (/Discover \d+ clues? at your location/i.test(text)) {
        return { opt, score: locationClues(ctx.game.locations[ctx.here ?? '']) ? 14 : -5, why: 'clue event' };
      }
      if (/Cancel/i.test(text)) {
        const horrorCost = /take (\d+) horror/i.test(text) ? numberOr(text, /take (\d+) horror/i) : 0;
        return { opt, score: remainingSanity(ctx.me) > horrorCost + 1 ? 9 : -4, why: 'cancel effect' };
      }
      if (/considered to have drawn that encounter card/i.test(text)) return { opt, score: -2, why: 'take teammate encounter (situational)' };
      return { opt, score: -1, why: 'situational event' };
    }
    if (reaction) {
      if (/Deal \d+ damage/i.test(text) || /Gain \d+ resource|Draw \d+ card|Discover \d+ (?:additional )?clue/i.test(text)) {
        return { opt, score: 9, why: 'free positive reaction' };
      }
      if (/take \d+ (?:damage|horror)/i.test(text)) return { opt, score: -3, why: 'costly reaction' };
      return { opt, score: 4, why: 'reaction' };
    }
    if (/Discard [^:]+: Deal (\d+) damage to an enemy/i.test(text)) {
      const kill = enemiesAt(ctx.game, ctx.here).some((e) => enemyStats(e, ctx.db, ctx.game).hp <= 1);
      return { opt, score: kill || incomingAttack(ctx.game, ctx.me, ctx.db).lethal ? 10 : -3, why: 'sacrifice for damage' };
    }
    if (info.isAct) return { opt, score: 60, why: 'advance scenario' };
    if ((info.abilityType ?? '').includes('Forced')) return { opt, score: 5, why: 'forced' };
    return { opt, score: -1, why: 'optional fast effect' };
  });
}

function numberOr(text: string, re: RegExp) {
  const m = text.match(re);
  return m ? Number(m[1]) : 0;
}

function scoreDamage(ctx: Ctx, infos: Info[], promptEn: string) {
  const targets: SoakTarget[] = [];
  const victimOf = (info: Info) => (info.investigatorId ? ctx.game.investigators[info.investigatorId] : undefined) ?? ctx.me;
  const rest: Array<{ opt: FormattedOption; score: number; why: string }> = [];
  for (const info of infos) {
    if (info.act !== 'assign') { rest.push({ opt: info.opt, score: -5, why: 'not an assignment' }); continue; }
    const tokenType = info.tokenType ?? (/horror/i.test(info.opt.labelEn) && !/damage/i.test(info.opt.labelEn) ? 'horror'
      : /horror/i.test(promptEn) && !/damage/i.test(promptEn) ? 'horror' : 'damage');
    if (info.assetId && ctx.game.assets[info.assetId]) {
      const asset = ctx.game.assets[info.assetId];
      const card = ctx.db.getCardEn(asset.cardCode);
      targets.push({ answerIndex: info.opt.answerIndex, kind: 'asset', tokenType, remaining: assetRemaining(asset, card)[tokenType], valuable: isValuableAsset(card) });
    } else {
      const inv = victimOf(info);
      targets.push({ answerIndex: info.opt.answerIndex, kind: 'investigator', tokenType, remaining: tokenType === 'damage' ? remainingHealth(inv) : remainingSanity(inv) });
    }
  }
  const victim = infos.find((i) => i.investigatorId)?.investigatorId;
  const inv = (victim && ctx.game.investigators[victim]) || ctx.me;
  const ranked = rankSoak(targets, { investigatorRemaining: { damage: remainingHealth(inv), horror: remainingSanity(inv) } });
  return [
    ...ranked.map(({ target, score }) => ({
      opt: infos.find((i) => i.opt.answerIndex === target.answerIndex)!.opt,
      score, why: `soak ${target.tokenType} on ${target.kind} (rem ${target.remaining})`,
    })),
    ...rest,
  ];
}

function scoreMulligan(ctx: Ctx, infos: Info[], scope: string) {
  const hand = ctx.me.hand ?? [];
  const cards = hand.map((c) => ctx.db.getCardEn('contents' in c ? (c.contents as { cardCode: string }).cardCode : c.cardCode));
  const weapons = cards.filter((c) => c?.type_code === 'asset' && isWeapon(c)).length;
  const skills = cards.filter((c) => c?.type_code === 'skill').length;
  return infos.map((info) => {
    const { opt } = info;
    if (info.act === 'pass') return { opt, score: 0.5, why: 'keep the rest' };
    if (info.act !== 'discard' && opt.rawTag !== 'TargetLabel') return { opt, score: -1, why: 'other' };
    const key = info.cardId ?? opt.labelEn;
    if (ctx.bb.picked(scope, key)) return { opt, score: -20, why: 'already toggled' };
    const card = ctx.db.getCardEn(info.cardCode);
    if (!card) return { opt, score: -5, why: 'unknown' };
    let keep = cardKeepValue(card, ctx);
    if (card.type_code === 'asset' && isWeapon(card) && weapons > 1) keep -= 3;
    if (card.type_code === 'skill' && skills > 1) keep -= 1;
    if ((card.cost ?? 0) >= 4 && !isWeapon(card) && !isAlly(card)) keep -= 2;
    // Fighters without a weapon dig harder: keep only weapons, weapon tutors and one ally.
    const dig = ctx.me.combat >= 4 && weapons === 0 && !isWeapon(card) && !/for a \[\[Weapon\]\]/i.test(card.text ?? '');
    const threshold = dig ? 6 : 3;
    return { opt, score: keep <= threshold ? 7 - keep : -5, why: `keep value ${keep}${dig ? ' (digging for weapon)' : ''}` };
  });
}

function harmfulPrompt(text: string) {
  return /damage|horror|doom|discard|lose|attack|defeat|spawn|engage/i.test(text);
}

function scoreGeneric(ctx: Ctx, q: FormattedChoiceQuestion, infos: Info[]) {
  const prompt = `${q.promptEn} ${q.sourceCardEn ?? ''}`;
  const harmful = harmfulPrompt(q.promptEn) || /lead investigator/i.test(q.promptEn);
  const discardPrompt = /discard/i.test(q.promptEn) || ctx.game.phase === 'UpkeepPhase' && infos.some((i) => i.act === 'discard');
  return infos.map((info, idx) => {
    const { opt } = info;
    const order = -idx * 0.01;
    if (info.act === 'auto_all') return { opt, score: 10, why: 'resolve all' };
    if (info.investigatorId && (opt.rawTag === 'PortraitLabel' || /Investigator:/.test(opt.labelEn))) {
      const inv = ctx.game.investigators[info.investigatorId];
      if (!inv) return { opt, score: order, why: 'investigator' };
      const cap = remainingHealth(inv) + remainingSanity(inv);
      return harmful ? { opt, score: cap + order, why: `harm to sturdiest (cap ${cap})` }
        : { opt, score: (inv.id === ctx.me.id ? 3 : 0) + (inv.health + inv.sanity - cap) * 0.5 + order, why: 'benefit' };
    }
    if (info.enemyId && ctx.game.enemies[info.enemyId]) {
      const e = ctx.game.enemies[info.enemyId];
      const s = enemyStats(e, ctx.db, ctx.game);
      return { opt, score: (isEngaged(e, ctx.me) ? 10 : 0) + enemyThreat(e, ctx.db) - s.hp * 0.5 + order, why: 'enemy target' };
    }
    if (info.locationId && ctx.game.locations[info.locationId] && info.act !== 'move') {
      const h = ctx.heat.get(info.locationId);
      const v = h ? h.value : 0;
      return { opt, score: (/spawn|place.*enemy|move.*enemy/i.test(prompt) ? -v : v) + order, why: 'location target' };
    }
    if (info.act === 'move') return { opt, ...moveValue(ctx, info.locationId, opt) };
    if (info.act === 'discard' || discardPrompt && info.cardCode) {
      const keep = cardKeepValue(ctx.db.getCardEn(info.cardCode), ctx);
      return { opt, score: 10 - keep + order, why: `discard lowest keep value (${keep})` };
    }
    if (info.cardCode && (opt.rawTag === 'CardLabel' || opt.rawTag === 'CardCode' || opt.rawTag === 'TargetLabel')) {
      const keep = cardKeepValue(ctx.db.getCardEn(info.cardCode), ctx);
      return { opt, score: keep + order, why: `card value ${keep}` };
    }
    if (info.act === 'pass') return { opt, score: harmful ? 1 + order : order, why: 'decline' };
    const text = `${opt.labelEn} ${opt.detailEn ?? ''}`;
    if (opt.earlyResign || /^\[Resign\]|\bResign\b/.test(opt.labelEn)) return { opt, score: resignValue(ctx).score, why: 'resign' };
    return { opt, score: genericTextScore(text, ctx.me) + order, why: 'text heuristic' };
  });
}

// ---------------------------------------------------------------------------------------------
// Amount questions
// ---------------------------------------------------------------------------------------------

function decideAmounts(q: FormattedAmountsQuestion): Record<string, number> | null {
  const target = q.target;
  if (target?.tag === 'TotalAmountTarget') {
    // Spread a fixed total from the slots with the largest capacity first (e.g. group clue spends).
    const result: Record<string, number> = Object.fromEntries(q.slots.map((s) => [s.choiceId, s.minBound]));
    let remaining = target.contents - Object.values(result).reduce((a, b) => a + b, 0);
    const order = [...q.slots].sort((a, b) => (b.maxBound - b.minBound) - (a.maxBound - a.minBound));
    while (remaining > 0) {
      const slot = order.find((s) => result[s.choiceId] < s.maxBound);
      if (!slot) break;
      result[slot.choiceId]++;
      remaining--;
      order.push(order.splice(order.indexOf(slot), 1)[0]);
    }
    if (remaining === 0) return result;
  }
  return computeValidAmountsFallback(q.slots, q.target);
}

// ---------------------------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------------------------

function ambiguityOf(q: FormattedChoiceQuestion, ranked: HeuristicCandidate[], infos: Info[]): Ambiguity {
  const real = infos.filter((i) => i.act !== 'pass');
  if (q.category === 'story_read' && real.length > 1) return 'story';
  if ((q.category === 'encounter_choice' || q.category === 'general') && real.length > 1 &&
    infos.some((i) => i.act === 'other' && !i.investigatorId && !i.enemyId && !i.locationId && !i.cardCode)) {
    return q.category === 'encounter_choice' ? 'encounter' : 'unknown_effect';
  }
  if (q.category === 'action_turn' && ranked.length > 1) {
    const top = infos.find((i) => i.opt.answerIndex === ranked[0].answerIndex);
    if (top && (top.act === 'ability' && !top.isAct || top.act === 'other')) return 'unknown_effect';
    if (ranked[0].score > 5 && ranked[0].score - ranked[1].score < 1.5) return 'near_tie';
  }
  return 'none';
}

export function decideHeuristic(input: HeuristicInput): HeuristicDecision | null {
  const { game, playerId, question, db } = input;
  const bb = input.blackboard ?? new SharedBlackboard();
  if (question.kind === 'deck' || question.kind === 'unsupported') return null;
  if (question.kind !== 'choice') {
    const amounts = decideAmounts(question);
    if (!amounts) return null;
    return {
      answerPayload: question.buildAnswer(amounts), label: `Amounts ${JSON.stringify(amounts)}`, labelZh: `分配 ${JSON.stringify(amounts)}`,
      reason: 'minimal legal allocation', ranked: [], ambiguity: 'none', margin: Infinity,
    };
  }
  const l0 = evaluateL0Rule(question);
  const me = Object.values(game.investigators).find((i) => i.playerId === playerId);
  if (l0 || !me || question.options.length === 0) {
    if (l0) {
      const idx = l0.answerPayload.tag === 'Answer' ? l0.answerPayload.contents.choice : 0;
      const opt = question.options.find((o) => o.answerIndex === idx) ?? question.options[0];
      return { answerPayload: l0.answerPayload, label: opt?.labelEn ?? 'L0', labelZh: l0.selectedLabelZh, reason: 'trivial rule', ranked: [], ambiguity: 'none', margin: Infinity };
    }
    const opt = question.options[0];
    if (!opt) return null;
    return { answerPayload: question.buildAnswer(opt.answerIndex), label: opt.labelEn, labelZh: opt.labelZh, reason: 'no investigator context', ranked: [], ambiguity: 'none', margin: Infinity };
  }
  bb.observe(game);
  const faces = chaosFaces(game);
  const model = buildTokenModel(game, db, me.cardCode);
  const objective = actObjective(game, db);
  const ctx: Ctx = {
    game, db, me, here: investigatorLocationId(me), faces, model, objective, bb,
    heat: buildHeatmap(game, me, db, faces, model, objective), fight: fighterness(game, me, db),
  };
  const infos = question.options.map((o) => analyzeOption(o, game));
  let scored: Array<{ opt: FormattedOption; score: number; why: string }>;
  switch (question.category) {
    case 'action_turn': scored = scoreActionTurn(ctx, infos); break;
    case 'skill_commit': scored = scoreSkillCommit(ctx, infos); break;
    case 'fast_window': case 'reaction_window': scored = scoreWindow(ctx, infos); break;
    case 'damage_horror': scored = scoreDamage(ctx, infos, question.promptEn); break;
    case 'mulligan': scored = scoreMulligan(ctx, infos, `mulligan:${game.id}:${me.id}`); break;
    case 'campaign_continue': scored = infos.map((i, idx) => ({ opt: i.opt, score: -idx, why: 'continue' })); break;
    case 'turn_order': scored = infos.map((i, idx) => {
      const inv = i.investigatorId ? game.investigators[i.investigatorId] : undefined;
      return { opt: i.opt, score: (inv && engagedWith(game, inv).length ? 2 : 0) - idx * 0.01, why: 'turn order' };
    }); break;
    default: scored = scoreGeneric(ctx, question, infos);
  }
  const round = game.roundCount ?? -1;
  const sig = JSON.stringify([
    me.id, round, game.phase, me.remainingActions, resources(me), me.hand?.length, cluesHeld(me), ctx.here,
    remainingHealth(me), remainingSanity(me), controlledAssets(game, me).length, engagedWith(game, me).length,
  ]);
  scored = scored.map((s) => {
    const info = infos.find((i) => i.opt === s.opt)!;
    let { score, why } = s;
    // Free "return this asset to hand" abilities only churn state; never worth taking on their own.
    if (s.opt.rawTag === 'AbilityLabel' && /\breturn [^.]*to (?:your|its owner's) hand/i.test(cardText(db, info.cardCode)) &&
      !/\bdeal|discover|draw|heal|cancel/i.test(s.opt.labelEn)) {
      score = Math.min(score, -8);
      why = `${why}; churn (return to hand)`;
    }
    const exempt = ['damage_horror', 'story_read', 'campaign_continue', 'turn_order'].includes(question.category);
    const reps = exempt ? 0 : bb.repeats(`${sig}|${s.opt.labelEn}`);
    if (reps > 0 && s.opt.kind !== 'pass' && s.opt.kind !== 'end_turn' && s.opt.kind !== 'start_test' && s.opt.kind !== 'apply_results') {
      score -= 30 * reps;
      why = `${why}; repeated from identical state x${reps}`;
    }
    return { ...s, score, why };
  });
  const ranked = rankChoice(scored);
  const best = ranked[0];
  const opt = question.options.find((o) => o.answerIndex === best.answerIndex)!;
  // Blackboard side effects follow the option actually submitted (the engine's or an L2 override).
  const commit = (answerIndex: number) => {
    const chosen = infos.find((i) => i.opt.answerIndex === answerIndex);
    if (!chosen) return;
    bb.recordExecuted(`${sig}|${chosen.opt.labelEn}`);
    if (question.category === 'mulligan' && chosen.act !== 'pass') bb.pick(`mulligan:${game.id}:${me.id}`, chosen.cardId ?? chosen.opt.labelEn);
    if (question.category === 'action_turn' && chosen.enemyId && (chosen.act === 'fight' || chosen.act === 'engage')) bb.claimEnemy(chosen.enemyId, me.id);
  };
  if (input.record !== false) commit(best.answerIndex);
  return {
    commit,
    answerPayload: question.buildAnswer(best.answerIndex),
    label: opt.labelEn,
    labelZh: opt.labelZh,
    reason: best.why,
    ranked,
    ambiguity: ambiguityOf(question, ranked, infos),
    margin: ranked.length > 1 ? best.score - ranked[1].score : Infinity,
  };
}

export { liveEnemies };
