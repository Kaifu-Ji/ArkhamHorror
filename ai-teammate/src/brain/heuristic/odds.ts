import type { CardDb } from '../../data/cardDb.js';
import { normalizeCardCode } from '../../data/cardDb.js';
import type { RawGame, RawSkillTestValueBreakdown } from '../../types/arkham.js';

const NUMERIC: Record<string, number> = {
  PlusTwo: 2, PlusOne: 1, Zero: 0, MinusOne: -1, MinusTwo: -2, MinusThree: -3, MinusFour: -4,
  MinusFive: -5, MinusSix: -6, MinusSeven: -7, MinusEight: -8,
};

export type DifficultyTier = 'Easy' | 'Standard' | 'Hard' | 'Expert';
/** Expected modifier per symbol face; 'fail' = automatic failure. */
export type TokenModel = Record<string, number | 'fail'>;

const SYMBOLS: Record<string, string> = { skull: 'Skull', cultist: 'Cultist', tablet: 'Tablet', elder_thing: 'ElderThing' };

export function defaultTokenModel(tier: DifficultyTier): TokenModel {
  const hard = tier === 'Hard' || tier === 'Expert';
  return {
    AutoFail: 'fail', ElderSign: 1,
    Skull: hard ? -3 : -2, Cultist: hard ? -3 : -2, Tablet: hard ? -4 : -3, ElderThing: hard ? -4 : -3,
    BlessToken: 2, Bless: 2, CurseToken: -2, Curse: -2, FrostToken: -1, Frost: -1,
  };
}

/**
 * Generic token model: reads the scenario reference card (front = Easy/Standard, back = Hard/Expert)
 * and the investigator's printed elder sign effect. Variable "-X" symbols are estimated.
 */
export function buildTokenModel(game: RawGame, db: CardDb, investigatorCode?: string): TokenModel {
  const tier = difficultyTier(game);
  const hard = tier === 'Hard' || tier === 'Expert';
  const model = defaultTokenModel(tier);
  const scenario = game.scenario ?? game.mode?.These?.[1] ?? game.mode?.That;
  const card = db.getCardEn(normalizeCardCode(scenario?.reference ?? scenario?.id));
  const text = (hard ? card?.back_text : card?.text) ?? '';
  for (const m of text.matchAll(/\[(skull|cultist|tablet|elder_thing)\]:?\s*(-X|[-+]?\d+|Reveal another token)/gi)) {
    const face = SYMBOLS[m[1].toLowerCase()];
    const v = m[2];
    model[face] = /^-X$/i.test(v) ? (hard ? -2.5 : -1.5) : /reveal/i.test(v) ? (hard ? -3 : -2) : Number(v);
  }
  const elder = db.getCardEn(investigatorCode)?.text?.match(/\[elder_sign\] effect: \+(\d+)/i);
  if (elder) model.ElderSign = Number(elder[1]);
  return model;
}

export function difficultyTier(game: RawGame): DifficultyTier {
  const scenario = game.scenario ?? game.mode?.These?.[1] ?? game.mode?.That;
  const campaign = game.campaign ?? game.mode?.These?.[0] ?? game.mode?.This;
  const raw = scenario?.difficulty ?? campaign?.difficulty ?? 'Standard';
  return (['Easy', 'Standard', 'Hard', 'Expert'] as const).find((d) => d === raw) ?? 'Standard';
}

export function chaosFaces(game: RawGame): string[] {
  const scenario = game.scenario ?? game.mode?.These?.[1] ?? game.mode?.That;
  const campaign = game.campaign ?? game.mode?.These?.[0] ?? game.mode?.This;
  const live = scenario?.chaosBag?.chaosTokens?.map((t) => t.face ?? t.chaosTokenFace ?? '').filter(Boolean);
  if (live?.length) return live;
  if (campaign?.chaosBag?.length) return campaign.chaosBag;
  return ['PlusOne', 'Zero', 'Zero', 'MinusOne', 'MinusOne', 'MinusOne', 'MinusTwo', 'MinusTwo', 'MinusThree', 'MinusFour',
    'Skull', 'Skull', 'Cultist', 'Tablet', 'AutoFail', 'ElderSign'];
}

function faceValue(face: string, model: TokenModel): number | 'fail' {
  if (face in NUMERIC) return NUMERIC[face];
  return model[face] ?? -2;
}

/** P(skill + token >= difficulty + margin) across the bag. */
export function passProbability(faces: string[], skill: number, difficulty: number, model: TokenModel, margin = 0): number {
  if (!faces.length) return 0;
  let pass = 0;
  for (const face of faces) {
    const v = faceValue(face, model);
    if (v === 'fail') continue;
    if (Math.max(0, skill + v) - difficulty >= margin) pass++;
  }
  return pass / faces.length;
}

/** Same as passProbability, driven by the engine's live skill-test breakdown. */
export function breakdownProbability(bd: RawSkillTestValueBreakdown, bonus: number, model: TokenModel, margin = 0): number {
  let total = 0, pass = 0;
  for (const entry of bd.tokens) {
    const n = Math.max(0, entry.count);
    total += n;
    if (entry.autoFail) continue;
    if (entry.autoSuccess) { pass += n; continue; }
    const raw = entry.value ?? faceValue(entry.face, model);
    if (raw === 'fail') continue;
    const diff = Math.max(0, bd.skillValue + bonus + raw) - bd.difficulty;
    const ok = bd.failTies ? diff > 0 && diff >= margin : diff >= margin;
    if (ok && !bd.autoFailIfSucceedByAtLeast?.some((t) => diff >= t)) pass += n;
  }
  return total ? pass / total : 0;
}
