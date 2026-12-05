import type { CardDb, CardEntry } from '../data/cardDb.js';
import type { RawCard, RawCardContents, RawEnemy, RawGame, RawInvestigator, RawSkillTestValueBreakdown } from '../types/arkham.js';
import { tokenCount } from './tokens.js';
import { enemyNumbers } from './enemyNumbers.js';

export function unwrapCardContents(card: RawCard): RawCardContents {
  if (!('contents' in card)) return card;
  return card.tag === 'VengeanceCard' ? unwrapCardContents(card.contents) : card.contents;
}

export function investigatorLocationId(inv: RawInvestigator | undefined | null): string | null {
  if (!inv) return null;
  return inv.location ?? (inv.placement?.tag === 'AtLocation' && typeof inv.placement.contents === 'string'
    ? inv.placement.contents : null);
}

export const isInPlay = (inv: RawInvestigator) => !inv.defeated && !inv.resigned && !inv.eliminated;
export const isLiveEnemy = (enemy: RawEnemy) => !enemy.defeated && !enemy.flipped &&
  !/^(?:OutOfPlay|OutOfGame|FacedownInThreatArea|StillInHand|HiddenInHand|OnTopOfDeck|StillInDiscard|StillInEncounterDiscard|Unplaced|Limbo)$/
    .test(enemy.placement?.tag ?? '');
export const isEngaged = (enemy: RawEnemy, inv: RawInvestigator) =>
  enemy.engagedInvestigators?.includes(inv.id) || inv.engagedEnemies?.includes(enemy.id) ||
  (enemy.placement?.tag === 'InThreatArea' && enemy.placement.contents === inv.id);

export function enemyLocationId(game: RawGame, enemy: RawEnemy): string | null {
  const { tag, contents } = enemy.placement ?? {};
  if (typeof contents !== 'string') return null;
  if (tag === 'AtLocation') return contents;
  if (tag === 'InThreatArea') return investigatorLocationId(game.investigators[contents]);
  return null;
}

export function modifierTypes(modifiers: unknown[] | undefined) {
  return (modifiers ?? []).flatMap((modifier) => {
    if (typeof modifier !== 'object' || !modifier) return [];
    const type = 'type' in modifier ? modifier.type : modifier;
    return typeof type === 'object' && type && 'tag' in type && typeof type.tag === 'string'
      ? [{ tag: type.tag, contents: 'contents' in type ? type.contents : undefined }] : [];
  });
}

export function moveDistances(game: RawGame, start: string, firstSteps?: string[]): Map<string, number> {
  const distances = new Map<string, number>();
  if (!game.locations[start]) return distances;
  distances.set(start, 0);
  for (const [id, distance] of distances) {
    const next = id === start && firstSteps ? firstSteps : game.locations[id].connectedLocations ?? [];
    for (const connected of next) {
      if (game.locations[connected] && !distances.has(connected)) distances.set(connected, distance + 1);
    }
  }
  return distances;
}

function controlledAssets(game: RawGame, inv: RawInvestigator) {
  return Object.values(game.assets).filter((a) => !a.flipped && (a.controller === inv.id ||
    (a.controller == null && inv.assets?.includes(a.id))));
}

function remaining(total: number, used: number) {
  return Math.max(0, total - used);
}

export function attackCapacity(game: RawGame, inv: RawInvestigator, db: CardDb) {
  const selfHealth = remaining(inv.health, tokenCount(inv.tokens, 'Damage') + (inv.assignedHealthDamage ?? 0));
  const selfSanity = remaining(inv.sanity, tokenCount(inv.tokens, 'Horror') + (inv.assignedSanityDamage ?? 0));
  let health = selfHealth, sanity = selfSanity;
  let uncertain = modifierTypes(inv.modifiers).some(({ tag }) => /^(?:HealthModifier|SanityModifier|DamageTaken|HorrorTaken|CannotBeDamaged|MayIgnoreAttacksOfOpportunity)/.test(tag))
    || inv.form?.tag === 'TransfiguredForm';
  for (const asset of controlledAssets(game, inv)) {
    const card = db.getCardEn(asset.cardCode);
    if (/\bdirect (?:damage|horror)\b|\bcannot be assigned\b/i.test(card?.text ?? '')) {
      uncertain = true;
      continue;
    }
    health += remaining(asset.modifiedHealth ?? asset.health ?? card?.health ?? 0, tokenCount(asset.tokens, 'Damage'));
    sanity += remaining(asset.modifiedSanity ?? asset.sanity ?? card?.sanity ?? 0, tokenCount(asset.tokens, 'Horror'));
  }
  return { selfHealth, selfSanity, health, sanity, uncertain };
}

export function attackRisk(game: RawGame, inv: RawInvestigator, db: CardDb, opportunity: boolean, action?: string) {
  const mods = modifierTypes(inv.modifiers);
  if (opportunity && mods.some(({ tag, contents }) => tag === 'IgnoreAttacksOfOpportunity' ||
      tag === 'ActionDoesNotCauseAttacksOfOpportunity' && typeof contents === 'string' && contents.toLowerCase() === action)) return null;
  const loc = investigatorLocationId(inv);
  let damage = 0, horror = 0, hunters = 0, count = 0;
  let uncertain = false;
  for (const enemy of Object.values(game.enemies)) {
    if (enemy.exhausted !== false || !isLiveEnemy(enemy)) continue;
    const enemyMods = modifierTypes(enemy.modifiers);
    if (enemyMods.some(({ tag }) => tag === 'CannotAttack' || opportunity && tag === 'CannotMakeAttacksOfOpportunity')) continue;
    const card = db.getCardEn(enemy.cardCode);
    const engaged = isEngaged(enemy, inv);
    const from = enemy.placement?.tag === 'AtLocation' && typeof enemy.placement.contents === 'string'
      ? enemy.placement.contents : null;
    const hunter = !opportunity && !engaged && !enemy.engagedInvestigators?.length && from && loc &&
      /\bHunter\b/i.test(card?.text?.split('\n')[0] ?? '') &&
      !/\bAloof\b/i.test(card?.text?.split('\n')[0] ?? '') &&
      moveDistances(game, from).get(loc) === 1;
    if (!engaged && !hunter) continue;
    if (hunter) { hunters++; uncertain = true; }
    count++;
    const d = enemy.healthDamage ?? card?.enemy_damage;
    const h = enemy.sanityDamage ?? card?.enemy_horror;
    damage += d ?? 0;
    horror += h ?? 0;
    uncertain ||= d == null || h == null || enemyMods.some(({ tag }) => /DamageDealt|HorrorDealt/.test(tag));
  }
  if (!count) return null;
  const { health, sanity, uncertain: uncertainSoak } = attackCapacity(game, inv, db);
  uncertain ||= uncertainSoak;
  const capacityReached = damage >= health || horror >= sanity;
  return { damage, horror, health, sanity, hunters, uncertain, capacityReached, lethal: !uncertain && capacityReached };
}

// Project one normal attack per ready enemy in that Enemy phase; movement, Prey,
// group targeting, and forced effects can change which ones actually land.
export function locationPressure(game: RawGame, inv: RawInvestigator, db: CardDb, destination: string) {
  const capacity = attackCapacity(game, inv, db);
  let damage = 0, horror = 0, possibleDamage = 0, possibleHorror = 0, count = 0, hunters = 0, unknown = 0;
  for (const enemy of Object.values(game.enemies)) {
    if (!isLiveEnemy(enemy) || enemy.exhausted !== false) continue;
    const mods = modifierTypes(enemy.modifiers);
    if (mods.some(({ tag }) => tag === 'CannotAttack')) continue;
    const card = db.getCardEn(enemy.cardCode);
    const keywords = (card?.text ?? '').split('\n', 1)[0];
    const from = enemyLocationId(game, enemy);
    const engaged = isEngaged(enemy, inv);
    const withOther = Object.values(game.investigators).some((other) =>
      other.id !== inv.id && isInPlay(other) && isEngaged(enemy, other));
    const hunter = !engaged && !withOther && !!from && from !== destination &&
      /\bHunter\b/i.test(keywords) && !!game.locations[from]?.connectedLocations?.includes(destination);
    if (!engaged && (withOther || from !== destination && !hunter || /\bAloof\b/i.test(keywords))) continue;
    count++;
    const d = enemy.healthDamage ?? card?.enemy_damage;
    const h = enemy.sanityDamage ?? card?.enemy_horror;
    if (d == null || h == null || mods.some(({ tag }) => /DamageDealt|HorrorDealt/.test(tag))) unknown++;
    if (engaged) {
      damage += d ?? 0;
      horror += h ?? 0;
    }
    if (hunter) hunters++;
    possibleDamage += d ?? 0;
    possibleHorror += h ?? 0;
  }
  const dangerous = count > 0 && (possibleDamage >= capacity.health || possibleHorror >= capacity.sanity);
  return { ...capacity, damage, horror, possibleDamage, possibleHorror, count, hunters, unknown, dangerous };
}

const numericFaces: Record<string, number> = {
  PlusTwo: 2, PlusOne: 1, Zero: 0, MinusOne: -1, MinusTwo: -2, MinusThree: -3, MinusFour: -4,
  MinusFive: -5, MinusSix: -6, MinusSeven: -7, MinusEight: -8,
};

function percent(fraction: number) { return `${Math.round(100 * fraction)}%`; }

export function testOdds(bd: RawSkillTestValueBreakdown, bonus = 0) {
  let total = 0, passed = 0, unresolved = 0;
  for (const entry of bd.tokens) {
    const n = Math.max(0, entry.count);
    total += n;
    if (entry.autoFail) continue;
    if (entry.revealsAnother || (!entry.autoSuccess && entry.value == null)) { unresolved += n; continue; }
    const diff = Math.max(0, bd.skillValue + bonus + (entry.value ?? 0)) - bd.difficulty;
    if (entry.autoSuccess || (bd.failTies ? diff > 0 : diff >= 0) &&
      !bd.autoFailIfSucceedByAtLeast?.some((threshold) => diff >= threshold)) passed += n;
  }
  if (!total) return null;
  const lower = passed / total, upper = (passed + unresolved) / total;
  return { lower, upper, label: unresolved ? `${percent(lower)}–${percent(upper)} (unresolved symbols/redraws)` : percent(lower) };
}

export function baseActionOdds(game: RawGame, skillValue: number, difficulty: number) {
  const scenario = game.scenario ?? game.mode?.These?.[1] ?? game.mode?.That;
  const campaign = game.campaign ?? game.mode?.These?.[0] ?? game.mode?.This;
  const live = scenario?.chaosBag?.chaosTokens?.map((t) => t.face ?? t.chaosTokenFace ?? '');
  const faces = live ?? campaign?.chaosBag;
  if (!faces?.length) return null;
  return testOdds({
    skillValue, difficulty, failTies: false,
    tokens: faces.map((face) => ({
      face, count: 1, value: numericFaces[face] ?? null, autoFail: face === 'AutoFail', autoSuccess: false,
      revealsAnother: /^(Bless|Curse|Frost)(Token)?$/.test(face),
    })),
  });
}

export function totalBoardDoom(game: RawGame) {
  return game.totalDoom ??
    Object.values(game.agendas).reduce((sum, a) => sum + (a.doom ?? tokenCount(a.tokens, 'Doom')), 0) +
    [game.enemies, game.assets, game.locations, game.treacheries, game.investigators, game.acts, game.events]
      .flatMap((entities) => Object.values(entities ?? {})).reduce((sum, entity) => sum + tokenCount(entity.tokens, 'Doom'), 0);
}

const weapon = (card: CardEntry | undefined) => /\bWeapon\b/i.test(card?.traits ?? '') ||
  /\bFight\./i.test(card?.text ?? '') && /\bdeal\b[^.\n]*\bdamage\b/i.test(card?.text ?? '');
const engine = (card: CardEntry | undefined) => card?.type_code === 'asset' &&
  /\binvestigat|\bshroud\b|\bdiscover\b[^.\n]*\bclue|\bgain\b[^.\n]*\bresource|\+\d+ \[intellect\]/i.test(card.text ?? '');

export function tacticalHighlights(game: RawGame, self: RawInvestigator, db: CardDb): string[] {
  if (!isInPlay(self) || game.inSetup || game.gameState.tag !== 'IsActive') return [];
  const loc = investigatorLocationId(self);
  const distances = loc ? moveDistances(game, loc, self.connectedLocations) : new Map<string, number>();
  const lines: string[] = [];
  const destinations = [...distances].sort((a, b) => a[1] - b[1]).flatMap(([id, distance]) => {
    const place = game.locations[id];
    if (!place.revealed) return [`${place.label ?? 'unrevealed location'}: ${distance} moves (unrevealed)`];
    const clues = tokenCount(place.tokens, 'Clue');
    const victory = db.getCardEn(place.cardCode)?.victory;
    const resign = /\bResign\./i.test(db.getCardTextEn(place.cardCode, false));
    if (!clues && !victory && !resign) return [];
    return [`${db.getCardNameEn(place.cardCode)}: ${distance} moves (${[clues ? `${clues} clues` : '',
      victory ? `Victory ${victory}` : '', resign ? 'printed Resign; check legality' : ''].filter(Boolean).join(', ')})`];
  });
  if (destinations.length) lines.push(`Map distances (public connections; restrictions may apply): ${destinations.join('; ')}`);
  for (const inv of Object.values(game.investigators).filter(isInPlay)) {
    const risk = attackRisk(game, inv, db, false);
    if (!risk) continue;
    const name = db.getCardNameEn(inv.cardCode, inv.name?.title);
    const distance = distances.get(investigatorLocationId(inv) ?? '');
    lines.push(`${name}${distance == null ? '' : ` (${distance} moves)`}: ${risk.lethal ? 'LETHAL ' : risk.capacityReached ? 'POTENTIALLY LETHAL ' : ''}enemy-phase threat ${risk.damage} damage/${risk.horror} horror vs capacity ${risk.health}/${risk.sanity}${risk.hunters ? ` (includes ${risk.hunters} possible Hunter attacks)` : ''}${risk.uncertain ? ' (targeting/modifiers/soak may change this)' : ''}`);
  }
  const resources = tokenCount(self.tokens, 'Resource');
  const assets = controlledAssets(game, self).map((a) => ({ asset: a, card: db.getCardEn(a.cardCode) }));
  const hand = (self.hand ?? []).map(unwrapCardContents).flatMap((c) => c.facedown ? [] : [db.getCardEn(c.cardCode)]);
  const setup = (test: (card: CardEntry | undefined) => boolean) => {
    const equipped = assets.filter(({ card }) => test(card)).map(({ asset, card }) => {
      const exhausted = asset.exhausted ? ' (exhausted)' : '';
      return `${card?.name}${exhausted}`;
    });
    const ready = hand.filter((c): c is CardEntry => Boolean(c && test(c))).map((c) =>
      `${c.name} (${typeof c.cost === 'number' && c.cost >= 0 ? `${Math.max(0, c.cost - resources)} resource gap at printed cost` : 'variable cost'})`);
    return `in play: ${equipped.join(', ') || 'none'}; in hand: ${ready.join(', ') || 'none'}`;
  };
  lines.push(`Setup: Weapon ${setup(weapon)} | Clue/economy engine ${setup(engine)} | Hand ${(self.hand ?? []).length}/${self.handSizeLimit ?? '8 base'}`);
  const engaged = Object.values(game.enemies).filter((e) => isLiveEnemy(e) && isEngaged(e, self));
  const attacks = assets.flatMap(({ asset, card }) => {
    if (!weapon(card) || asset.exhausted) return [];
    const text = db.getCardTextEn(asset.cardCode, false);
    const fight = text.match(/\bFight\.\s*([^\n]*)/i)?.[1];
    if (!fight) return [];
    const bonus = fight.match(/\b(?:deal(?:s)?\s+)?\+(\d+)\s+damage\b/i);
    if (!bonus) return [];
    const damage = 1 + Number(bonus[1]);
    if (/\b(?:if|for each|instead|may|up to|or)\b/i.test(fight)) return [`${card?.name}: up to ${damage} printed damage/hit; check its conditions`];
    const kills = engaged.flatMap((e) => {
      const left = enemyNumbers(e, game, db).remaining;
      return left == null ? [] : [`${db.getCardNameEn(e.cardCode)} ${Math.ceil(left / damage)} hits`];
    });
    return [`${card?.name}: ${damage} damage/hit before modifiers${kills.length ? ` (${kills.join(', ')})` : ''}`];
  });
  if (attacks.length) lines.push(`Printed weapon math (check uses and legal ability): ${attacks.join('; ')}`);
  return lines;
}
