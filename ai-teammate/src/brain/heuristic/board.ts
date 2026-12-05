import type { CardDb, CardEntry } from '../../data/cardDb.js';
import { tokenCount } from '../../translator/tokens.js';
import { enemyNumbers } from '../../translator/enemyNumbers.js';
import { enemyLocationId, investigatorLocationId, isEngaged, isInPlay, isLiveEnemy } from '../../translator/tacticalSignals.js';
import type { RawAsset, RawEnemy, RawGame, RawInvestigator, RawLocation } from '../../types/arkham.js';

export type Skill = 'willpower' | 'intellect' | 'combat' | 'agility';

export function skillValue(inv: RawInvestigator, skill: Skill): number {
  switch (skill) {
    case 'willpower': return inv.modifiedWillpower ?? inv.willpower;
    case 'intellect': return inv.modifiedIntellect ?? inv.intellect;
    case 'combat': return inv.modifiedCombat ?? inv.combat;
    case 'agility': return inv.modifiedAgility ?? inv.agility;
  }
}

export function remainingHealth(inv: RawInvestigator) {
  return Math.max(0, inv.health - tokenCount(inv.tokens, 'Damage') - (inv.assignedHealthDamage ?? 0));
}

export function remainingSanity(inv: RawInvestigator) {
  return Math.max(0, inv.sanity - tokenCount(inv.tokens, 'Horror') - (inv.assignedSanityDamage ?? 0));
}

export function resources(inv: RawInvestigator) {
  return tokenCount(inv.tokens, 'Resource');
}

export function cluesHeld(inv: RawInvestigator) {
  return tokenCount(inv.tokens, 'Clue');
}

export function controlledAssets(game: RawGame, inv: RawInvestigator): RawAsset[] {
  return Object.values(game.assets).filter((a) => !a.flipped && (a.controller === inv.id ||
    (a.controller == null && inv.assets?.includes(a.id))));
}

export function assetRemaining(asset: RawAsset, card: CardEntry | undefined) {
  const hp = asset.modifiedHealth ?? asset.health ?? card?.health ?? null;
  const san = asset.modifiedSanity ?? asset.sanity ?? card?.sanity ?? null;
  return {
    damage: hp == null ? 0 : Math.max(0, hp - tokenCount(asset.tokens, 'Damage')),
    horror: san == null ? 0 : Math.max(0, san - tokenCount(asset.tokens, 'Horror')),
  };
}

export const isWeapon = (card: CardEntry | undefined) => /\bWeapon\b/i.test(card?.traits ?? '');
export const isAlly = (card: CardEntry | undefined) => /\bAlly\b/i.test(card?.traits ?? '') || card?.subtype_code === 'ally';

/** Asset whose value goes beyond a pure damage/horror sponge. */
export function isValuableAsset(card: CardEntry | undefined) {
  const text = card?.text ?? '';
  return /\[(?:action|reaction|fast|free)\]|You get \+|maximum hand size|\bUses \(/i.test(text);
}

export function hasWeaponInPlay(game: RawGame, inv: RawInvestigator, db: CardDb) {
  return controlledAssets(game, inv).some((a) => isWeapon(db.getCardEn(a.cardCode)));
}

export function cardText(db: CardDb, code: string | null | undefined) {
  return db.getCardEn(code)?.text ?? '';
}

export function keywords(db: CardDb, code: string) {
  return (cardText(db, code).split('\n', 1)[0] ?? '');
}

export function enemyRemainingHp(enemy: RawEnemy, db: CardDb, game?: RawGame) {
  if (game) return Math.max(1, enemyNumbers(enemy, game, db).remaining ?? 3);
  const card = db.getCardEn(enemy.cardCode);
  const hp = enemy.modifiedHealth ?? enemy.printedHealth ?? card?.health ?? 3;
  return Math.max(1, hp - tokenCount(enemy.tokens, 'Damage'));
}

export function enemyStats(enemy: RawEnemy, db: CardDb, game?: RawGame) {
  const card = db.getCardEn(enemy.cardCode);
  const n = game ? enemyNumbers(enemy, game, db) : undefined;
  const kw = keywords(db, enemy.cardCode);
  const text = card?.text ?? '';
  return {
    fight: n?.fight ?? enemy.modifiedFight ?? enemy.printedFight ?? card?.enemy_fight ?? 3,
    evade: n?.evade ?? enemy.modifiedEvade ?? enemy.printedEvade ?? card?.enemy_evade ?? 3,
    damage: enemy.healthDamage ?? card?.enemy_damage ?? 1,
    horror: enemy.sanityDamage ?? card?.enemy_horror ?? 1,
    hp: enemyRemainingHp(enemy, db, game),
    hunter: /\bHunter\b/i.test(kw),
    retaliate: /\bRetaliate\b/i.test(kw),
    alert: /\bAlert\b/i.test(kw),
    aloof: /\bAloof\b/i.test(kw),
    massive: /\bMassive\b/i.test(kw),
    doomBearer: tokenCount(enemy.tokens, 'Doom') > 0 || /\bdoom\b/i.test(text),
    elite: /\bElite\b/i.test(card?.traits ?? ''),
  };
}

/** Generic threat units: attack size, plus pressure for hunting, doom and elite enemies. */
export function enemyThreat(enemy: RawEnemy, db: CardDb) {
  const s = enemyStats(enemy, db);
  return s.damage + s.horror + (s.hunter ? 1 : 0) + (s.doomBearer ? 2 : 0) + tokenCount(enemy.tokens, 'Doom') * 2;
}

export function liveEnemies(game: RawGame) {
  return Object.values(game.enemies).filter(isLiveEnemy);
}

export function enemiesAt(game: RawGame, locationId: string | null) {
  if (!locationId) return [];
  return liveEnemies(game).filter((e) => enemyLocationId(game, e) === locationId);
}

export function engagedWith(game: RawGame, inv: RawInvestigator) {
  return liveEnemies(game).filter((e) => isEngaged(e, inv));
}

export function teammates(game: RawGame, me: RawInvestigator) {
  return Object.values(game.investigators).filter((i) => i.id !== me.id && isInPlay(i));
}

export function locationClues(loc: RawLocation | undefined) {
  return loc ? tokenCount(loc.tokens, 'Clue') : 0;
}

export function locationShroud(loc: RawLocation, db: CardDb) {
  const s = loc.modifiedShroud ?? loc.printedShroud ?? (typeof loc.shroud === 'number' ? loc.shroud : loc.shroud?.contents);
  return s ?? db.getCardEn(loc.cardCode)?.shroud ?? 2;
}

/** Ready engaged attacks expected during the next enemy phase vs. personal remaining health/sanity. */
export function incomingAttack(game: RawGame, inv: RawInvestigator, db: CardDb) {
  let damage = 0, horror = 0;
  for (const enemy of engagedWith(game, inv)) {
    if (enemy.exhausted) continue;
    const s = enemyStats(enemy, db, game);
    damage += s.damage;
    horror += s.horror;
  }
  const health = remainingHealth(inv), sanity = remainingSanity(inv);
  return { damage, horror, health, sanity, lethal: damage > 0 && damage >= health || horror > 0 && horror >= sanity };
}

export { enemyLocationId, investigatorLocationId, isEngaged, isInPlay, isLiveEnemy };

export function numberFrom(text: string, re: RegExp) {
  const m = text.match(re);
  return m ? Number(m[1]) : 0;
}

export function skillBonusFromText(text: string, skill: Skill) {
  return numberFrom(text, new RegExp(`\\+(\\d+) \\[${skill}\\]`, 'i'));
}

export function extraDamageFromText(text: string) {
  return numberFrom(text, /deals? \+(\d+) damage/i);
}

export function shroudReductionFromText(text: string) {
  return numberFrom(text, /-(\d+) shroud/i);
}
