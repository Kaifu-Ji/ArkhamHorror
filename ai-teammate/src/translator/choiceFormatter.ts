import type {
  AnswerPayload,
  ArkhamDBDecklist,
  RawAmountChoice,
  RawAmountTarget,
  RawCampaignStep,
  RawGame,
  RawInvestigator,
  RawMessage,
  RawPaymentAmountChoice,
  RawQuestion,
} from '../types/arkham.js';
import { CardDb, cleanCardText, normalizeCardCode, type CardEntry } from '../data/cardDb.js';
import { tokenCount } from './tokens.js';
import { enemyNumbers } from './enemyNumbers.js';
import { attackCapacity, attackRisk, baseActionOdds, enemyLocationId, investigatorLocationId, isEngaged, isInPlay, isLiveEnemy, locationPressure, testOdds, unwrapCardContents } from './tacticalSignals.js';

export type QuestionCategory =
  | 'deck'
  | 'campaign_continue'
  | 'story_read'
  | 'fast_window'
  | 'reaction_window'
  | 'skill_commit'
  | 'action_turn'
  | 'turn_order'
  | 'damage_horror'
  | 'mulligan'
  | 'amounts'
  | 'payment_amounts'
  | 'encounter_choice'
  | 'general'
  | 'unsupported';

export interface FormattedOption {
  /** Exact integer to send in Answer.contents.choice. */
  answerIndex: number;
  /** Concise English label fed into System 1 & System 2. */
  labelEn: string;
  /** Official English rules text / stats of the involved card/entity for AI reasoning. */
  detailEn?: string;
  /** Natural Chinese label shown to the user in UI / decision logs. */
  labelZh: string;
  /** Semantic hint for L0/L1/L2 routing. */
  kind:
    | 'pass'
    | 'end_turn'
    | 'start_test'
    | 'apply_results'
    | 'action'
    | 'fast_or_reaction'
    | 'commit'
    | 'uncommit'
    | 'assign_damage_horror'
    | 'auto_all'
    | 'other';
  rawTag: string;
  opportunityAttack?: boolean;
  lethalOpportunityAttack?: boolean;
  highConsequence?: boolean;
  earlyResign?: boolean;
  noBenefitCommit?: boolean;
  /** Scenario-advancing option (act objective / act ability / AdvanceAct); shared trigger owned by a human partner. */
  isActObjective?: boolean;
  /** Raw engine message behind this option (non-enumerable; not serialized into prompts). */
  raw?: RawMessage;
}

export interface FormattedChoiceQuestion {
  kind: 'choice';
  rawTag: string;
  category: QuestionCategory;
  promptEn: string;
  promptZh: string;
  sourceCardEn: string | null;
  options: FormattedOption[];
  isPlayerWindow: boolean;
  isWindow: boolean;
  selectCount: number | null;
  buildAnswer: (answerIndex: number) => AnswerPayload;
}

export interface FormattedDeckQuestion {
  kind: 'deck';
  rawTag: 'ChooseDeck' | 'ChooseJoinDeck';
  category: 'deck';
  promptEn: string;
  promptZh: string;
  usedInvestigators: string[];
  buildAnswer: (deckList: ArkhamDBDecklist) => AnswerPayload;
}

export interface AmountSlotInfo {
  choiceId: string;
  labelEn: string;
  labelZh: string;
  minBound: number;
  maxBound: number;
}

export interface FormattedAmountsQuestion {
  kind: 'amounts' | 'payment_amounts';
  rawTag: 'ChooseAmounts' | 'ChoosePaymentAmounts';
  category: 'amounts' | 'payment_amounts';
  promptEn: string;
  promptZh: string;
  target: RawAmountTarget | null;
  targetDescEn: string;
  targetDescZh: string;
  slots: AmountSlotInfo[];
  buildAnswer: (amounts: Record<string, number>) => AnswerPayload;
}

export interface FormattedUnsupportedQuestion {
  kind: 'unsupported';
  rawTag: string;
  category: 'unsupported';
  promptEn: string;
  promptZh: string;
  reasonZh: string;
}

export type FormattedQuestion =
  | FormattedChoiceQuestion
  | FormattedDeckQuestion
  | FormattedAmountsQuestion
  | FormattedUnsupportedQuestion;

const ACTION_ZH: Record<string, string> = {
  Investigate: '调查',
  Fight: '攻击',
  Evade: '躲避',
  Move: '移动',
  Engage: '交战',
  Play: '打出卡牌',
  Draw: '抽牌',
  Resource: '获取资源',
  Activate: '启动能力',
  Parley: '谈判',
  Resign: '撤退',
  Explore: '探索',
  Circle: '结阵',
};

const SKILL_EN: Record<string, string> = {
  SkillWillpower: 'Willpower',
  SkillIntellect: 'Intellect',
  SkillCombat: 'Combat',
  SkillAgility: 'Agility',
  SkillWild: 'Wild',
};

const SKILL_ZH: Record<string, string> = {
  SkillWillpower: '意志',
  SkillIntellect: '知识',
  SkillCombat: '战斗',
  SkillAgility: '敏捷',
  SkillWild: '任意',
};

const TOKEN_TYPE_EN: Record<string, string> = {
  ResourceToken: 'Gain 1 Resource',
  ClueToken: 'Clue',
  DamageToken: 'Assign 1 Damage',
  HorrorToken: 'Assign 1 Horror',
  DoomToken: 'Doom',
};

const TOKEN_TYPE_ZH: Record<string, string> = {
  ResourceToken: '获取1点资源',
  ClueToken: '线索',
  DamageToken: '分配1点伤害',
  HorrorToken: '分配1点恐惧',
  DoomToken: '毁灭标记',
};

const TOKEN_FACE_EN: Record<string, string> = {
  PlusOne: '+1',
  Zero: '0',
  MinusOne: '-1',
  MinusTwo: '-2',
  MinusThree: '-3',
  MinusFour: '-4',
  MinusFive: '-5',
  MinusSix: '-6',
  MinusSeven: '-7',
  MinusEight: '-8',
  Skull: 'Skull',
  Cultist: 'Cultist',
  Tablet: 'Tablet',
  ElderThing: 'ElderThing',
  AutoFail: 'AutoFail',
  ElderSign: 'ElderSign',
  BlessToken: 'Bless',
  CurseToken: 'Curse',
  FrostToken: 'Frost',
};

const TOKEN_FACE_ZH: Record<string, string> = {
  PlusOne: '+1',
  Zero: '0',
  MinusOne: '-1',
  MinusTwo: '-2',
  MinusThree: '-3',
  MinusFour: '-4',
  MinusFive: '-5',
  MinusSix: '-6',
  MinusSeven: '-7',
  MinusEight: '-8',
  Skull: '骷髅',
  Cultist: '异教徒',
  Tablet: '石碑',
  ElderThing: '古神',
  AutoFail: '触手',
  ElderSign: '旧印',
  BlessToken: '祝福',
  CurseToken: '诅咒',
  FrostToken: '霜冻',
};

export function amountTargetUnmet(target: RawAmountTarget | null | undefined, total: number): boolean {
  if (!target) return false;
  switch (target.tag) {
    case 'MaxAmountTarget':
      return target.contents ? total > target.contents : false;
    case 'MinAmountTarget':
      return target.contents ? total < target.contents : false;
    case 'TotalAmountTarget':
      return target.contents ? total !== target.contents : false;
    case 'AmountOneOf':
      return target.contents.length > 0 ? !target.contents.includes(total) : false;
    default:
      return false;
  }
}

export function describeAmountTargetEn(target: RawAmountTarget | null | undefined): string {
  if (!target) return 'No total constraint (choose within min/max per slot)';
  switch (target.tag) {
    case 'MaxAmountTarget':
      return `Total must be <= ${target.contents}`;
    case 'MinAmountTarget':
      return `Total must be >= ${target.contents}`;
    case 'TotalAmountTarget':
      return `Total must equal exactly ${target.contents}`;
    case 'AmountOneOf':
      return `Total must be one of [${target.contents.join(', ')}]`;
    default:
      return 'Allocate amounts within bounds';
  }
}

export function describeAmountTarget(target: RawAmountTarget | null | undefined): string {
  if (!target) return '无总数限制（各选项在最小/最大值间自选）';
  switch (target.tag) {
    case 'MaxAmountTarget':
      return `总数不超过 ${target.contents}`;
    case 'MinAmountTarget':
      return `总数不少于 ${target.contents}`;
    case 'TotalAmountTarget':
      return `总数必须恰好等于 ${target.contents}`;
    case 'AmountOneOf':
      return `总数必须为 [${target.contents.join(', ')}] 之一`;
    default:
      return '按要求分配数量';
  }
}

export function computeValidAmountsFallback(
  slots: AmountSlotInfo[],
  target: RawAmountTarget | null | undefined,
): Record<string, number> | null {
  const result: Record<string, number> = {};
  for (const s of slots) {
    result[s.choiceId] = s.minBound;
  }
  let total = Object.values(result).reduce((a, b) => a + b, 0);
  if (!amountTargetUnmet(target, total)) return result;

  let goal = total;
  if (target?.tag === 'TotalAmountTarget' || target?.tag === 'MinAmountTarget') {
    goal = target.contents;
  } else if (target?.tag === 'AmountOneOf' && target.contents.length > 0) {
    const sorted = [...target.contents].sort((a, b) => a - b);
    goal = sorted.find((v) => v >= total) ?? sorted[0];
  }

  for (const s of slots) {
    if (total >= goal) break;
    const add = Math.min(s.maxBound - result[s.choiceId], goal - total);
    if (add > 0) {
      result[s.choiceId] += add;
      total += add;
    }
  }

  return amountTargetUnmet(target, total) ? null : result;
}

export function validateAmountsSelection(
  slots: AmountSlotInfo[],
  target: RawAmountTarget | null | undefined,
  candidate: Record<string, number>,
): Record<string, number> | null {
  const out: Record<string, number> = {};
  let total = 0;
  for (const s of slots) {
    const raw = candidate[s.choiceId];
    const n = typeof raw === 'number' && Number.isInteger(raw) ? raw : s.minBound;
    if (n < s.minBound || n > s.maxBound) return null;
    out[s.choiceId] = n;
    total += n;
  }
  if (amountTargetUnmet(target, total)) return null;
  return out;
}

export function findCardCodeById(game: RawGame, id: string): string | null {
  if (game.cards?.[id]) {
    const cc = unwrapCardContents(game.cards[id]);
    if (!cc.facedown) return cc.cardCode;
  }
  if (game.assets[id]) return game.assets[id].cardCode;
  if (game.enemies[id]) return game.enemies[id].cardCode;
  if (game.locations[id]) return game.locations[id].cardCode;
  if (game.investigators[id]) return game.investigators[id].cardCode;
  if (game.treacheries?.[id]) return game.treacheries[id].cardCode;
  if (game.events?.[id]) return game.events[id].cardCode;
  if (game.skills?.[id]) return game.skills[id].cardCode;
  for (const cards of Object.values(game.skillTest?.committedCards ?? {})) {
    for (const card of cards) {
      const cc = unwrapCardContents(card);
      if (cc.id === id && !cc.facedown) return cc.cardCode;
    }
  }
  for (const inv of Object.values(game.investigators ?? {})) {
    for (const c of inv.hand ?? []) {
      const cc = unwrapCardContents(c);
      if (cc.id === id && !cc.facedown) return cc.cardCode;
    }
    for (const c of inv.discard ?? []) {
      if (c.id === id && !c.facedown) return c.cardCode;
    }
  }
  return null;
}

function resolveSourceCard(
  source: { tag: string; contents?: unknown } | null | undefined,
  game: RawGame,
  db: CardDb,
): { code: string | null; nameEn: string; nameZh: string; textEn: string } | null {
  if (!source) return null;
  const c = source.contents;
  let code: string | null = null;
  if (typeof c === 'string') {
    code = findCardCodeById(game, c) ?? (db.getCardEn(c) ? c : null);
  } else if (Array.isArray(c) && typeof c[0] === 'string') {
    code = findCardCodeById(game, c[0]) ?? (db.getCardEn(c[0]) ? c[0] : null);
  } else if (c && typeof c === 'object' && 'source' in (c as Record<string, unknown>)) {
    return resolveSourceCard((c as { source: { tag: string; contents?: unknown } }).source, game, db);
  }
  if (!code) return null;
  return {
    code,
    nameEn: db.getCardNameEn(code),
    nameZh: db.getCardNameZh(code),
    textEn: db.getCardTextEn(code),
  };
}

function extractFlavorText(flavor: unknown, db: CardDb, lang: 'en' | 'zh'): string {
  if (!flavor || typeof flavor !== 'object') return '';
  const f = flavor as { title?: string | null; body?: unknown[] };
  const parts: string[] = [];
  if (f.title) parts.push(db.translateI18n(f.title, lang));
  if (Array.isArray(f.body)) {
    for (const entry of f.body) {
      if (typeof entry === 'string') {
        parts.push(db.translateI18n(entry, lang));
      } else if (entry && typeof entry === 'object') {
        const e = entry as { tag?: string; contents?: unknown };
        if (typeof e.contents === 'string') {
          parts.push(db.translateI18n(e.contents, lang));
        } else if (e.tag === 'I18nEntry' && typeof e.contents === 'string') {
          parts.push(db.translateI18n(`$${e.contents}`, lang));
        }
      }
    }
  }
  return parts.filter(Boolean).join(' ').slice(0, 320);
}

export function extractAbilityActions(actions: unknown, lang: 'en' | 'zh'): string[] {
  if (!actions) return [];
  if (typeof actions === 'string') return [lang === 'zh' ? (ACTION_ZH[actions] ?? actions) : actions];
  if (Array.isArray(actions)) return actions.flatMap((a) => extractAbilityActions(a, lang));
  if (typeof actions === 'object') {
    const obj = actions as { tag?: string; contents?: unknown };
    if (obj.tag === 'SingleAction' && typeof obj.contents === 'string') {
      return [lang === 'zh' ? (ACTION_ZH[obj.contents] ?? obj.contents) : obj.contents];
    }
    if (obj.tag === 'AndActions' || obj.tag === 'OrActions') {
      return extractAbilityActions(obj.contents, lang);
    }
  }
  return [];
}

function describeCost(cost: unknown, lang: 'en' | 'zh', board?: { game: RawGame; db: CardDb }): string {
  if (!cost || typeof cost !== 'object') return '';
  const c = cost as { tag?: string; contents?: unknown };
  switch (c.tag) {
    case 'Free':
      return lang === 'zh' ? '免费' : 'Free';
    case 'ActionCost':
      return lang === 'zh' ? `${c.contents ?? 1}行动` : `${c.contents ?? 1} Action`;
    case 'ResourceCost':
      return lang === 'zh' ? `${c.contents ?? 1}资源` : `${c.contents ?? 1} Resource`;
    case 'ExhaustCost':
      return lang === 'zh' ? '横置' : 'Exhaust';
    case 'DiscardFromCost':
    case 'DiscardCost':
      return lang === 'zh' ? '弃置' : 'Discard';
    case 'UseCost': {
      if (board && Array.isArray(c.contents)) {
        const [matcher, use, amount] = c.contents;
        if (typeof use === 'string' && typeof amount === 'number') {
          const asset = matcher?.tag === 'AssetWithId' && typeof matcher.contents === 'string'
            ? board.game.assets?.[matcher.contents] : undefined;
          if (asset && !asset.flipped) {
            const name = lang === 'en' ? board.db.getCardNameEn(asset.cardCode) : board.db.getCardNameZh(asset.cardCode);
            return lang === 'zh' ? `消耗「${name}」上的 ${amount} ${use}（并非个人资源）`
              : `spend ${amount} ${use} token(s) from ${name} (not investigator resources)`;
          }
          return lang === 'zh' ? `消耗支援上的 ${amount} ${use}` : `spend ${amount} ${use} token(s) from an asset`;
        }
      }
      return lang === 'zh' ? '消耗充能/弹药' : 'Spend Use';
    }
    case 'UpTo': {
      if (!Array.isArray(c.contents) || !board) return '';
      const [limit, unit] = c.contents;
      const detail = describeCost(unit, lang, board);
      if (!detail) return '';
      const count = limit?.tag === 'Fixed' && typeof limit.contents === 'number' ? limit.contents : null;
      return lang === 'zh' ? `可选支付${count === null ? '' : `，最多 ${count} 次`}：${detail}`
        : `optional${count === null ? '' : `, up to ${count} time(s)`}: ${detail}`;
    }
    case 'ClueCost':
      return lang === 'zh' ? '花费线索' : 'Spend Clue';
    case 'Costs':
      return Array.isArray(c.contents)
        ? c.contents.map((x) => describeCost(x, lang, board)).filter(Boolean).join('+')
        : '';
    default:
      return '';
  }
}

export function collectMessageTags(value: unknown, tags: string[]) {
  if (Array.isArray(value)) {
    for (const item of value) collectMessageTags(item, tags);
  } else if (value && typeof value === 'object' && 'tag' in value && typeof value.tag === 'string') {
    tags.push(value.tag);
    if ('contents' in value) collectMessageTags(value.contents, tags);
  }
}

const skillIcons = [
  ['SkillWillpower', 'skill_willpower', 'Willpower', '意志'],
  ['SkillIntellect', 'skill_intellect', 'Intellect', '知识'],
  ['SkillCombat', 'skill_combat', 'Combat', '战斗'],
  ['SkillAgility', 'skill_agility', 'Agility', '敏捷'],
] as const;

function hasMarginPayoff(game: RawGame, db: CardDb) {
  const test = game.skillTest;
  const tester = test?.investigator ? game.investigators[test.investigator] : undefined;
  const cards = [
    tester?.cardCode,
    ...Object.values(game.assets).filter((asset) => !asset.flipped).map((asset) => asset.cardCode),
    ...Object.values(test?.committedCards ?? {}).flat().map((card) => unwrapCardContents(card).cardCode),
  ];
  return cards.some((code) => /\b(?:succeeds?|successful|fails?)\b[^.!?]{0,80}\bby\s+(?:(?:at least|exactly)\s+)?\d/i.test(db.getCardTextEn(code)));
}

function commitProjection(game: RawGame, card: CardEntry, db: CardDb) {
  const test = game.skillTest;
  if (!test) return;
  const testedSkill = test.type?.tag === 'SkillSkillTest' ? test.type.contents : undefined;
  const skill = skillIcons.find(([tag]) => tag === testedSkill);
  if (!test.iconValues && !skill) return;
  const bonus = test.iconValues
    ? test.iconValues.reduce((total, [icon, weight]) => {
        const field = icon.tag === 'WildIcon' ? 'skill_wild'
          : icon.tag === 'SkillIcon' ? skillIcons.find(([tag]) => tag === icon.contents)?.[1] : undefined;
        return total + (field ? card[field] ?? 0 : 0) * weight;
      }, 0)
    : (skill ? card[skill[1]] ?? 0 : 0) + (card.skill_wild ?? 0);
  const signed = bonus < 0 ? `${bonus}` : `+${bonus}`;
  const odds = test.valueBreakdown && testOdds(test.valueBreakdown, bonus);
  const before = test.valueBreakdown && testOdds(test.valueBreakdown);
  const rules = card.real_text ?? card.text;
  const noBenefitCommit = Boolean(
    (card.type_code === 'event' || card.type_code === 'asset') && rules && !/\bcommit(?:s|ted|ting)?\b/i.test(rules) &&
    odds && before && before.lower >= 0.88 && before.lower === before.upper && odds.lower === before.lower && odds.upper === before.upper &&
    !hasMarginPayoff(game, db),
  );
  return {
    en: ` [${signed} ${skill?.[2] ?? 'skill'} from printed icons${odds ? ` -> ${odds.label} pass` : ''}]`,
    zh: ` [印刷图标${skill?.[3] ?? '技能'}${signed}${odds ? ` → ${odds.label} 过检` : ''}]`,
    noBenefitCommit,
  };
}

function describeTarget(
  target: { tag: string; contents?: unknown; label?: string; innerTag?: string } | undefined,
  game: RawGame,
  db: CardDb,
  rawMessages?: unknown[],
): Pick<FormattedOption, 'labelEn' | 'labelZh' | 'detailEn' | 'kind' | 'noBenefitCommit'> {
  if (!target) return { labelEn: 'Select target', labelZh: '选择目标', kind: 'other' };

  const msgTags: string[] = [];
  collectMessageTags(rawMessages, msgTags);

  let prefixEn = '';
  let prefixZh = '';
  let kind: FormattedOption['kind'] = 'other';
  if (msgTags.some((t) => /^(?:SkillTest)?UncommitCard_?$/i.test(t))) {
    prefixEn = 'Uncommit ';
    prefixZh = '撤回已投入牌 ';
    kind = 'uncommit';
  } else if (msgTags.some((t) => /^(?:SkillTest)?CommitCard_?$/.test(t))) {
    prefixEn = 'Commit ';
    prefixZh = '投入技能牌 ';
    kind = 'commit';
  } else if (msgTags.some((t) => t.includes('PlayCard') || t.includes('InitiatePlayCard'))) {
    prefixEn = 'Play ';
    prefixZh = '打出 ';
    kind = 'action';
  } else if (msgTags.some((t) => t.includes('Move') && !t.includes('Remove'))) {
    prefixEn = 'Move to ';
    prefixZh = '移动至 ';
    kind = 'action';
  } else if (msgTags.some((t) => t.includes('Investigate'))) {
    prefixEn = 'Investigate ';
    prefixZh = '调查 ';
    kind = 'action';
  } else if (msgTags.some((t) => t.includes('Fight') || t.includes('Attack'))) {
    prefixEn = 'Fight ';
    prefixZh = '攻击 ';
    kind = 'action';
  } else if (msgTags.some((t) => t.includes('Evade'))) {
    prefixEn = 'Evade ';
    prefixZh = '躲避 ';
    kind = 'action';
  } else if (msgTags.some((t) => t.includes('Engage'))) {
    prefixEn = 'Engage ';
    prefixZh = '交战 ';
    kind = 'action';
  } else if (msgTags.some((t) => t.includes('Discard'))) {
    prefixEn = 'Discard / Mulligan ';
    prefixZh = '弃置/调度 ';
    kind = 'other';
  } else if (msgTags.some((t) => t.includes('Damage') || t.includes('Horror'))) {
    prefixEn = 'Assign damage/horror to ';
    prefixZh = '分配伤害/恐惧给 ';
    kind = 'assign_damage_horror';
  }

  const unwrapTarget = (t: { tag: string; contents?: unknown; label?: string; innerTag?: string }): { tag: string; contents?: unknown; label?: string } => {
    if (t.tag === 'LabeledTarget') {
      if (Array.isArray(t.contents) && t.contents.length === 2 && typeof t.contents[0] === 'string') {
        const inner = t.contents[1] as { tag: string; contents?: unknown };
        return { tag: inner.tag, contents: inner.contents, label: t.contents[0] };
      }
      return { tag: t.innerTag ?? 'Target', contents: t.contents, label: t.label };
    }
    if (t.tag === 'ProxyTarget' && Array.isArray(t.contents) && t.contents[0] && typeof t.contents[0] === 'object') {
      return unwrapTarget(t.contents[0] as { tag: string; contents?: unknown });
    }
    return t;
  };

  const t = unwrapTarget(target);
  const sufEn = (t.label ? ` (${db.translateI18nEn(t.label)})` : '') + (kind === 'uncommit' ? ' [already committed]' : '');
  const sufZh = t.label ? `（${db.translateI18nZh(t.label)}）` : '';

  switch (t.tag) {
    case 'CardIdTarget': {
      const id = String(t.contents ?? '');
      const code = findCardCodeById(game, id);
      if (code) {
        const card = db.getCardEn(code);
        const nameEn = db.getCardNameEn(code);
        const nameZh = db.getCardNameZh(code);
        const iconsEn = db.getCardIconsEn(code);
        const iconsZh = db.getCardIconsZh(code);
        const playCost = kind === 'commit' || kind === 'uncommit' ? undefined : card?.cost;
        const costEn = playCost != null ? `cost ${playCost}` : '';
        const costZh = playCost != null ? `${playCost}费` : '';
        const metaEn = [costEn, iconsEn].filter(Boolean).join(', ');
        const metaZh = [costZh, iconsZh].filter(Boolean).join('/');
        const projection = kind === 'commit' && card ? commitProjection(game, card, db) : undefined;
        return {
          labelEn: `${prefixEn}${nameEn}${metaEn ? ` [${metaEn}]` : ''}${sufEn}${projection?.en ?? ''}`,
          labelZh: `${prefixZh}${nameZh}${metaZh ? `[${metaZh}]` : ''}${sufZh}${projection?.zh ?? ''}`,
          detailEn: db.getCardTextEn(code) || undefined,
          noBenefitCommit: projection?.noBenefitCommit,
          kind,
        };
      }
      return {
        labelEn: `${prefixEn}Card(${id.slice(0, 8)})${sufEn}`,
        labelZh: `${prefixZh}卡牌(${id.slice(0, 8)})${sufZh}`,
        kind,
      };
    }
    case 'CardCodeTarget': {
      const code = String(t.contents ?? '');
      const card = db.getCardEn(code);
      const projection = kind === 'commit' && card ? commitProjection(game, card, db) : undefined;
      return {
        labelEn: `${prefixEn}${db.getCardNameEn(code)}${sufEn}${projection?.en ?? ''}`,
        labelZh: `${prefixZh}${db.getCardNameZh(code)}${sufZh}${projection?.zh ?? ''}`,
        detailEn: db.getCardTextEn(code) || undefined,
        noBenefitCommit: projection?.noBenefitCommit,
        kind,
      };
    }
    case 'LocationTarget': {
      const lid = String(t.contents ?? '');
      const loc = game.locations[lid];
      if (loc) {
        const nameEn = db.getCardNameEn(loc.cardCode, loc.label || lid);
        const nameZh = db.getCardNameZh(loc.cardCode, loc.label || lid);
        const shroudEn = loc.revealed ? `Shroud ${loc.modifiedShroud ?? loc.printedShroud ?? '?'}` : 'Unrevealed';
        const shroudZh = loc.revealed ? `隐藏${loc.modifiedShroud ?? loc.printedShroud ?? '?'}` : '未揭示';
        const clues = tokenCount(loc.tokens, 'Clue');
        const textEn = loc.revealed ? db.getCardTextEn(loc.cardCode, false) : db.getCardTextEn(loc.cardCode, true);
        return {
          labelEn: `${prefixEn}Location: ${nameEn} (${shroudEn}, Clues ${clues})${sufEn}`,
          labelZh: `${prefixZh}地点：${nameZh}（${shroudZh}, 线索${clues}）${sufZh}`,
          detailEn: textEn || undefined,
          kind,
        };
      }
      return {
        labelEn: `${prefixEn}Location(${lid.slice(0, 8)})${sufEn}`,
        labelZh: `${prefixZh}地点(${lid.slice(0, 8)})${sufZh}`,
        kind,
      };
    }
    case 'EnemyTarget': {
      const eid = String(t.contents ?? '');
      const e = game.enemies[eid];
      if (e) {
        const nameEn = db.getCardNameEn(e.cardCode);
        const nameZh = db.getCardNameZh(e.cardCode);
        const n = enemyNumbers(e, game, db);
        const hp = n.health ?? '?', dmg = n.damage, fv = n.fight ?? '?', ev = n.evade ?? '?';
        return {
          labelEn: `${prefixEn}Enemy: ${nameEn} (Fight ${fv}, Dmg ${dmg}/${hp}, Evade ${ev})${sufEn}`,
          labelZh: `${prefixZh}敌人：${nameZh}（攻${fv}/已伤${dmg}/${hp}/闪${ev}）${sufZh}`,
          detailEn: db.getCardTextEn(e.cardCode) || undefined,
          kind,
        };
      }
      return {
        labelEn: `${prefixEn}Enemy(${eid.slice(0, 8)})${sufEn}`,
        labelZh: `${prefixZh}敌人(${eid.slice(0, 8)})${sufZh}`,
        kind,
      };
    }
    case 'InvestigatorTarget':
    case 'InvestigatorHandTarget':
    case 'InvestigatorDiscardTarget': {
      const iid = String(t.contents ?? '');
      const inv = game.investigators[iid];
      const nameEn = inv ? db.getCardNameEn(inv.cardCode, inv.name?.title) : iid;
      const nameZh = inv ? db.getCardNameZh(inv.cardCode, inv.name?.title) : iid;
      return {
        labelEn: `${prefixEn}Investigator: ${nameEn}${sufEn}`,
        labelZh: `${prefixZh}调查员：${nameZh}${sufZh}`,
        kind,
      };
    }
    case 'AssetTarget': {
      const aid = String(t.contents ?? '');
      const asset = game.assets[aid];
      if (asset) {
        return {
          labelEn: `${prefixEn}Asset: ${db.getCardNameEn(asset.cardCode)}${sufEn}`,
          labelZh: `${prefixZh}支援：${db.getCardNameZh(asset.cardCode)}${sufZh}`,
          detailEn: db.getCardTextEn(asset.cardCode) || undefined,
          kind,
        };
      }
      return {
        labelEn: `${prefixEn}Asset(${aid.slice(0, 8)})${sufEn}`,
        labelZh: `${prefixZh}支援(${aid.slice(0, 8)})${sufZh}`,
        kind,
      };
    }
    case 'TreacheryTarget': {
      const tid = String(t.contents ?? '');
      const tr = game.treacheries?.[tid];
      return {
        labelEn: `${prefixEn}Treachery: ${tr ? db.getCardNameEn(tr.cardCode) : tid}${sufEn}`,
        labelZh: `${prefixZh}诡计：${tr ? db.getCardNameZh(tr.cardCode) : tid}${sufZh}`,
        detailEn: tr ? db.getCardTextEn(tr.cardCode) || undefined : undefined,
        kind,
      };
    }
    case 'ActTarget': {
      const aid = String(t.contents ?? '');
      return {
        labelEn: `${prefixEn}Act: ${db.getCardNameEn(aid)}${sufEn}`,
        labelZh: `${prefixZh}场景卡：${db.getCardNameZh(aid)}${sufZh}`,
        detailEn: db.getCardTextEn(aid) || undefined,
        kind,
      };
    }
    case 'AgendaTarget': {
      const aid = String(t.contents ?? '');
      return {
        labelEn: `${prefixEn}Agenda: ${db.getCardNameEn(aid)}${sufEn}`,
        labelZh: `${prefixZh}密谋卡：${db.getCardNameZh(aid)}${sufZh}`,
        detailEn: db.getCardTextEn(aid) || undefined,
        kind,
      };
    }
    case 'EncounterDeckTarget':
      return {
        labelEn: 'Draw top card of Encounter Deck',
        labelZh: '抽取遭遇牌库顶牌',
        kind: 'action',
      };
    case 'ChaosTokenTarget': {
      const obj = t.contents as { face?: string; chaosTokenFace?: string } | undefined;
      const face = obj?.face ?? obj?.chaosTokenFace ?? 'Unknown';
      return {
        labelEn: `Chaos Token: ${TOKEN_FACE_EN[face] ?? face}${sufEn}`,
        labelZh: `混乱标记：${TOKEN_FACE_ZH[face] ?? face}${sufZh}`,
        kind,
      };
    }
    default:
      return {
        labelEn: `${prefixEn}${t.tag}${typeof t.contents === 'string' ? `(${db.getCardNameEn(t.contents, t.contents)})` : ''}${sufEn}`,
        labelZh: `${prefixZh}${t.tag}${typeof t.contents === 'string' ? `(${db.getCardNameZh(t.contents, t.contents)})` : ''}${sufZh}`,
        kind,
      };
  }
}

const exemptAction = /^(fight|evade|parley|resign)$/i;

function eventDesignator(msg: RawMessage, game: RawGame, db: CardDb) {
  const target = msg.target;
  const code = typeof target?.contents === 'string'
    ? target.tag === 'CardIdTarget' ? findCardCodeById(game, target.contents)
      : target.tag === 'CardCodeTarget' ? target.contents : null
    : null;
  const card = db.getCardEn(code);
  if (card?.type_code !== 'event') return undefined;
  return /^\s*<(b|strong)>\s*(Fight|Evade|Parley|Resign)(?:\.\s*<\/\1>|<\/\1>\s*\.)/i
    .exec(card.real_text || card.text || '')?.[2];
}

function provokingAction(msg: RawMessage, investigatorId: string, designator?: string): string | undefined {
  const actions = extractAbilityActions(msg.ability?.type?.actions, 'en').map((a) => a.toLowerCase());
  if (msg.ability?.type?.tag === 'ActionAbility' && !actions.some((a) => exemptAction.test(a))) {
    return actions[0] ?? 'ability';
  }
  for (const m of msg.messages ?? []) {
    if (!m || typeof m !== 'object' || !('tag' in m) || !('contents' in m)) continue;
    const data = m.contents;
    if (m.tag === 'Investigate' && data && typeof data === 'object' && 'investigateIsAction' in data &&
        data.investigateIsAction === true && 'investigateInvestigator' in data && data.investigateInvestigator === investigatorId) return 'investigate';
    if (!Array.isArray(data) || data[0] !== investigatorId) continue;
    if (m.tag === 'TakeResources' && data[3] === true) return 'resource';
    if (m.tag === 'DrawCards' && data[1]?.cardDrawAction === true) return 'draw';
    if (m.tag === 'MoveAction' && data[3] === true) return 'move';
    if (['InitiatePlayCard', 'InitiatePlayCardWithWindows'].includes(String(m.tag)) && data[5] === true && !designator) return 'play';
  }
  return undefined;
}

export function explicitActionCost(cost: unknown): number | undefined {
  if (!cost || typeof cost !== 'object' || !('tag' in cost)) return undefined;
  if (cost.tag === 'Free') return 0;
  if (!('contents' in cost)) return undefined;
  if (cost.tag === 'ActionCost' && typeof cost.contents === 'number') return cost.contents;
  if (cost.tag === 'Costs' && Array.isArray(cost.contents)) {
    const known = cost.contents.map(explicitActionCost).filter((n): n is number => n !== undefined);
    return known.length ? known.reduce((a, b) => a + b, 0) : undefined;
  }
  return undefined;
}

/** Act objectives and act abilities (not location/enemy abilities, investigations, moves or resigns). */
export function isActObjectiveMessage(msg: RawMessage, game: RawGame): boolean {
  const typeTag = msg.ability?.type?.tag ?? '';
  if (/Forced/.test(typeTag)) return false;
  const source = msg.ability?.source;
  if (msg.tag === 'AbilityLabel') {
    if (source?.tag === 'ActSource') return true;
    if (/Objective/.test(typeTag) && source?.tag !== 'LocationSource' && source?.tag !== 'EnemySource') return true;
    const code = msg.ability?.cardCode;
    if (code && Object.values(game.acts ?? {}).some((act) => normalizeCardCode(act.id) === normalizeCardCode(code))) return true;
  }
  const target = msg.target;
  if (target?.tag === 'ActTarget') return true;
  const tags: string[] = [];
  collectMessageTags(msg.messages, tags);
  return tags.some((t) => /^AdvanceAct/.test(t));
}

function annotateTactics(option: FormattedOption, msg: RawMessage, game: RawGame, inv: RawInvestigator, db: CardDb) {
  const add = (en: string, zh: string) => {
    option.labelEn += ` [${en}]`;
    option.labelZh += ` [${zh}]`;
  };
  const designator = eventDesignator(msg, game, db);
  const action = provokingAction(msg, inv.id, designator);
  if (action) {
    const risk = attackRisk(game, inv, db, true, action);
    if (risk) {
      option.opportunityAttack = true;
      option.lethalOpportunityAttack = risk.lethal;
      add(`${risk.lethal ? 'LETHAL AoO' : 'PROVOKES AoO'}: +${risk.damage} damage, +${risk.horror} horror${risk.uncertain ? ' (estimated)' : ''}`,
        `${risk.lethal ? '致命借机攻击' : '引发借机攻击'}：${risk.damage}伤害、${risk.horror}恐惧${risk.uncertain ? '（估算）' : ''}`);
    }
  }
  const actions = extractAbilityActions(msg.ability?.type?.actions, 'en').map((a) => a.toLowerCase());
  const source = msg.ability?.source;
  const selfLocation = investigatorLocationId(inv);
  const actionCost = explicitActionCost(msg.ability?.type?.cost);
  if ((actions.includes('resign') || designator?.toLowerCase() === 'resign') && Object.keys(game.acts).length) {
    option.earlyResign = true;
    add('EARLY RESIGN: ends your contribution before Act completion and may lose the scenario or campaign; prefer progress unless defeat is unavoidable or the clock is effectively out',
      '提前撤退：在场景目标完成前退出，可能导致剧本或战役败北；除非无法避免败退或时间已耗尽，否则优先推进');
  }
  const fight = actions.includes('fight') || designator?.toLowerCase() === 'fight' || /^FightLabel/.test(msg.tag) || /^Fight\b/.test(option.labelEn);
  const evade = actions.includes('evade') || designator?.toLowerCase() === 'evade' || /^EvadeLabel/.test(msg.tag);
  const engage = actions.includes('engage') || /^EngageLabel/.test(msg.tag);
  const move = actions.includes('move') || action === 'move';
  const locId = msg.target?.tag === 'LocationTarget' && typeof msg.target.contents === 'string'
    ? msg.target.contents : (move || actions.includes('investigate')) && source?.tag === 'LocationSource' && typeof source.contents === 'string'
      ? source.contents : selfLocation;
  const location = locId ? game.locations[locId] : undefined;
  const enemyTarget = msg.target ?? msg.ability?.target;
  const enemyId = msg.enemyId ?? (enemyTarget?.tag === 'EnemyTarget' && typeof enemyTarget.contents === 'string' ? enemyTarget.contents
    : source?.tag === 'EnemySource' && typeof source.contents === 'string' ? source.contents : undefined);
  const matchedEnemy = enemyId ? game.enemies[enemyId] : undefined;
  const enemy = matchedEnemy && isLiveEnemy(matchedEnemy) ? matchedEnemy : undefined;
  if (fight || evade || engage) {
    const local = enemy || !selfLocation ? [] : Object.values(game.enemies).filter((e) =>
      isLiveEnemy(e) && enemyLocationId(game, e) === selfLocation);
    if (!enemy) add(
      `target not yet locked; visible local enemies: ${local.map((e) => db.getCardNameEn(e.cardCode)).join(', ') || 'none'}; do not assume any other target unless the ability grants reach`,
      `目标尚未锁定；同格可见敌人：${local.map((e) => db.getCardNameZh(e.cardCode)).join('、') || '无'}；额外范围取决于能力`,
    );
    if (fight) {
      for (const target of enemy ? [enemy] : local) {
        const teammates = Object.values(game.investigators).filter((other) =>
          other.id !== inv.id && isInPlay(other) && isEngaged(target, other));
        if (!teammates.length) continue;
        const allies = teammates.map((other) => {
          const cap = attackCapacity(game, other, db);
          return `${db.getCardNameEn(other.cardCode)} (${cap.selfHealth} personal HP, up to ${cap.health} with soak)`;
        });
        option.highConsequence ||= Boolean(enemy || local.length === 1);
        add(`FRIENDLY FIRE ON MISS against ${db.getCardNameEn(target.cardCode)}: a missed attack can damage ${allies.join(', ')}; compare safe Engage, testless/ranged effects or a reliable kill`,
          `未命中 ${db.getCardNameZh(target.cardCode)} 可能误伤 ${teammates.map((other) => db.getCardNameZh(other.cardCode)).join('、')}；比较先接战、免检或可靠斩杀`);
      }
    }
  }
  if (move && locId && locId !== selfLocation && location) {
    const pressure = locationPressure(game, inv, db, locId);
    const remaining = actionCost === undefined ? undefined : Math.max(0, (inv.remainingActions ?? 0) - actionCost);
    const exit = location.revealed && /\bResign\./i.test(db.getCardTextEn(location.cardCode, false));
    if (pressure.count) {
      option.highConsequence ||= pressure.dangerous;
      add(`${pressure.dangerous ? 'POTENTIALLY LETHAL ENTRY' : 'Destination pressure'}: ${pressure.count} ready enemy(s)${pressure.hunters ? ` incl. ${pressure.hunters} possible Hunter(s)` : ''}; ${pressure.damage}/${pressure.horror} damage/horror from carried engagements, up to ${pressure.possibleDamage}/${pressure.possibleHorror} in Enemy phase if all attack${pressure.unknown ? ' before unknown attack values/modifiers' : ''}. Personal HP/sanity ${pressure.selfHealth}/${pressure.selfSanity} vs up to ${pressure.health}/${pressure.sanity} with assignable soak; no soak for direct harm`,
        `${pressure.dangerous ? '进场可能致命' : '目的地压力'}：${pressure.count} 只就绪敌人；若全部攻击，敌方阶段估计累计 ${pressure.possibleDamage} 伤害/${pressure.possibleHorror} 恐惧；本人余 ${pressure.selfHealth} 血/${pressure.selfSanity} 智`);
    }
    if (exit) {
          const short = remaining !== undefined && remaining < 1;
      add(`printed Resign here, not confirmed legal${remaining === undefined ? '' : `; ${remaining} actions after move at shown cost`}${short ? '; no action left for a normal Resign this turn' : ''}`,
        `该地点印有撤退，仍需引擎确认${remaining === undefined ? '' : `；移动后余 ${remaining} 动`}${short ? '，本回合无普通撤退动作' : ''}`);
    }
  }
  const investigate = action === 'investigate' || actions.includes('investigate') || /^Investigate(?:Label)?\b/.test(msg.tag)
    || /^(?:Investigate\b|\[Investigate\])/.test(option.labelEn);
  if (investigate && location?.revealed && tokenCount(location.tokens, 'Clue') === 0) {
    add('0 clues here: investigate only for a separate explicit effect', '此处无线索；仅在有其他明确收益时调查');
  }
  const skill = msg.skillType?.toLowerCase();
  const value = skill?.endsWith('willpower') ? inv.modifiedWillpower ?? inv.willpower
    : skill?.endsWith('intellect') || investigate ? inv.modifiedIntellect ?? inv.intellect
    : skill?.endsWith('agility') || evade ? inv.modifiedAgility ?? inv.agility
    : inv.modifiedCombat ?? inv.combat;
  const enemyN = enemy ? enemyNumbers(enemy, game, db) : undefined;
  const difficulty = fight ? enemyN?.fight
    : evade ? enemyN?.evade
    : investigate && location?.revealed ? location.modifiedShroud ?? location.printedShroud : null;
  if (difficulty != null) {
    const odds = baseActionOdds(game, value, difficulty);
    if (odds) add(`base pass ${odds.label}; before ability/test modifiers`, `基础过检 ${odds.label}，未计能力修正`);
  }
  if (enemy && (fight || evade)) {
    const text = db.getCardTextEn(enemy.cardCode, false);
    const keyword = fight ? 'Retaliate' : 'Alert';
    if (!enemy.exhausted && new RegExp(`\\b${keyword}\\b`, 'i').test(text.split('\n')[0])) {
      add(`${keyword}: failure can trigger an attack`, `${keyword}：检定失败可能受攻击`);
    }
  }
}

function formatMessageOption(
  msg: RawMessage,
  answerIndex: number,
  game: RawGame,
  db: CardDb,
): FormattedOption | null {
  if (!msg || typeof msg !== 'object') return null;

  if (msg.tag === 'InvalidLabel' || msg.tag === 'Info') {
    return null;
  }

  switch (msg.tag) {
    case 'SkipTriggersButton':
      return {
        answerIndex,
        labelEn: 'Skip triggers / Pass fast or reaction window',
        labelZh: '跳过触发窗口 / 不触发任何快速或反应能力',
        kind: 'pass',
        rawTag: msg.tag,
      };

    case 'Done': {
      const en = db.translateI18nEn(msg.label) || 'Done / Pass';
      const zh = db.translateI18nZh(msg.label) || '完成 / 跳过';
      return {
        answerIndex,
        labelEn: `Done: ${en}`,
        labelZh: `完成：${zh}`,
        kind: 'pass',
        rawTag: msg.tag,
      };
    }

    case 'EndTurnButton': {
      const inv = msg.investigatorId ? game.investigators[msg.investigatorId] : null;
      const nameEn = inv ? db.getCardNameEn(inv.cardCode) : '';
      const nameZh = inv ? db.getCardNameZh(inv.cardCode) : '';
      return {
        answerIndex,
        labelEn: `End Turn${nameEn ? ` (${nameEn})` : ''}`,
        labelZh: `结束回合${nameZh ? `（${nameZh}）` : ''}`,
        kind: 'end_turn',
        rawTag: msg.tag,
      };
    }

    case 'StartSkillTestButton':
      return {
        answerIndex,
        labelEn: 'Stop committing and reveal Chaos Token to resolve skill test',
        labelZh: '停止投入，立即抽取混乱标记结算技能检定',
        kind: 'start_test',
        rawTag: msg.tag,
      };

    case 'SkillTestApplyResultsButton':
      return {
        answerIndex,
        labelEn: 'Apply Skill Test Results',
        labelZh: '应用技能检定结果',
        kind: 'apply_results',
        rawTag: msg.tag,
      };

    case 'Label': {
      const en = db.translateI18nEn(msg.label) || msg.label || 'Confirm';
      const zh = db.translateI18nZh(msg.label) || en;
      const isPass =
        /^(done|skip|pass|continue|do nothing|cancel|no|confirm)/i.test(en) ||
        /^(完成|跳过|不|取消|结束|继续|什么都不做)/.test(zh) ||
        Boolean(msg.label?.includes('doneCommitting')) ||
        Boolean(msg.label?.includes('doNothing'));
      return {
        answerIndex,
        labelEn: en,
        labelZh: zh,
        kind: isPass ? 'pass' : 'other',
        rawTag: msg.tag,
      };
    }

    case 'TooltipLabel': {
      const en = db.translateI18nEn(msg.label) || msg.label || 'Choose';
      const zh = db.translateI18nZh(msg.label) || en;
      const tipEn = db.translateI18nEn(msg.tooltip);
      return {
        answerIndex,
        labelEn: en,
        labelZh: zh,
        detailEn: tipEn || undefined,
        kind: 'other',
        rawTag: msg.tag,
      };
    }

    case 'CostLabel':
      return {
        answerIndex,
        labelEn: `Pay cost: ${describeCost(msg.cost, 'en') || JSON.stringify(msg.cost)}`,
        labelZh: `支付费用：${describeCost(msg.cost, 'zh') || JSON.stringify(msg.cost)}`,
        kind: 'other',
        rawTag: msg.tag,
      };

    case 'SkillLabel':
      return {
        answerIndex,
        labelEn: `Choose skill: ${SKILL_EN[msg.skillType ?? ''] ?? msg.skillType ?? 'Unknown'}`,
        labelZh: `选择技能：${SKILL_ZH[msg.skillType ?? ''] ?? msg.skillType ?? '未知'}`,
        kind: 'other',
        rawTag: msg.tag,
      };

    case 'SkillLabelWithLabel':
      return {
        answerIndex,
        labelEn: `${db.translateI18nEn(msg.label)} (${SKILL_EN[msg.skillType ?? ''] ?? msg.skillType ?? ''})`,
        labelZh: `${db.translateI18nZh(msg.label)}（${SKILL_ZH[msg.skillType ?? ''] ?? msg.skillType ?? ''}）`,
        kind: 'other',
        rawTag: msg.tag,
      };

    case 'CardLabel':
      return {
        answerIndex,
        labelEn: `Choose card: ${db.getCardNameEn(msg.cardCode)}`,
        labelZh: `选择卡牌：${db.getCardNameZh(msg.cardCode)}`,
        detailEn: db.getCardTextEn(msg.cardCode) || undefined,
        kind: 'other',
        rawTag: msg.tag,
      };

    case 'PortraitLabel': {
      const inv = msg.investigatorId ? game.investigators[msg.investigatorId] : null;
      const nameEn = inv ? db.getCardNameEn(inv.cardCode, inv.name?.title) : db.getCardNameEn(msg.investigatorId);
      const nameZh = inv ? db.getCardNameZh(inv.cardCode, inv.name?.title) : db.getCardNameZh(msg.investigatorId);
      return {
        answerIndex,
        labelEn: `Choose investigator: ${nameEn}`,
        labelZh: `选择调查员：${nameZh}`,
        kind: 'other',
        rawTag: msg.tag,
      };
    }

    case 'ChaosTokenLabel':
      return {
        answerIndex,
        labelEn: `Choose chaos token: ${TOKEN_FACE_EN[msg.face ?? ''] ?? msg.face ?? 'Unknown'}`,
        labelZh: `选择混乱标记：${TOKEN_FACE_ZH[msg.face ?? ''] ?? msg.face ?? '未知'}`,
        kind: 'other',
        rawTag: msg.tag,
      };

    case 'FightLabel':
    case 'FightLabelWithSkill': {
      const e = msg.enemyId ? game.enemies[msg.enemyId] : null;
      const nameEn = e ? db.getCardNameEn(e.cardCode) : msg.enemyId ?? 'Enemy';
      const nameZh = e ? db.getCardNameZh(e.cardCode) : msg.enemyId ?? '敌人';
      const skillEn = msg.skillType ? ` using ${SKILL_EN[msg.skillType] ?? msg.skillType}` : '';
      const skillZh = msg.skillType ? `（用${SKILL_ZH[msg.skillType] ?? msg.skillType}）` : '';
      const n = e ? enemyNumbers(e, game, db) : undefined;
      const remHp = n?.remaining ?? '?';
      return {
        answerIndex,
        labelEn: `Fight ${nameEn}${e ? ` [Fight ${n?.fight ?? '?'}, RemHP ${remHp}]` : ''}${skillEn}`,
        labelZh: `攻击敌人：${nameZh}${e ? `[攻${n?.fight ?? '?'}/剩血${remHp}]` : ''}${skillZh}`,
        detailEn: e ? db.getCardTextEn(e.cardCode) || undefined : undefined,
        kind: 'action',
        rawTag: msg.tag,
      };
    }

    case 'EvadeLabel':
    case 'EvadeLabelWithSkill': {
      const e = msg.enemyId ? game.enemies[msg.enemyId] : null;
      const nameEn = e ? db.getCardNameEn(e.cardCode) : msg.enemyId ?? 'Enemy';
      const nameZh = e ? db.getCardNameZh(e.cardCode) : msg.enemyId ?? '敌人';
      const skillEn = msg.skillType ? ` using ${SKILL_EN[msg.skillType] ?? msg.skillType}` : '';
      const skillZh = msg.skillType ? `（用${SKILL_ZH[msg.skillType] ?? msg.skillType}）` : '';
      return {
        answerIndex,
        labelEn: `Evade ${nameEn}${e ? ` [Evade ${enemyNumbers(e, game, db).evade ?? '?'}]` : ''}${skillEn}`,
        labelZh: `躲避敌人：${nameZh}${e ? `[闪${enemyNumbers(e, game, db).evade ?? '?'}]` : ''}${skillZh}`,
        detailEn: e ? db.getCardTextEn(e.cardCode) || undefined : undefined,
        kind: 'action',
        rawTag: msg.tag,
      };
    }

    case 'EngageLabel': {
      const e = msg.enemyId ? game.enemies[msg.enemyId] : null;
      const nameEn = e ? db.getCardNameEn(e.cardCode) : msg.enemyId ?? 'Enemy';
      const nameZh = e ? db.getCardNameZh(e.cardCode) : msg.enemyId ?? '敌人';
      return {
        answerIndex,
        labelEn: `Engage ${nameEn}`,
        labelZh: `与敌人交战：${nameZh}`,
        detailEn: e ? db.getCardTextEn(e.cardCode) || undefined : undefined,
        kind: 'action',
        rawTag: msg.tag,
      };
    }

    case 'ComponentLabel':
    case 'AuxiliaryComponentLabel': {
      const comp = msg.component;
      if (!comp) return { answerIndex, labelEn: 'Select component', labelZh: '选择组件', kind: 'other', rawTag: msg.tag };
      if (comp.tag === 'InvestigatorDeckComponent') {
        return {
          answerIndex,
          labelEn: 'Action: Draw 1 card from deck',
          labelZh: '消耗1行动：从牌库抽1张牌',
          kind: 'action',
          rawTag: msg.tag,
        };
      }
      if (comp.tag === 'InvestigatorComponent') {
        const inv = comp.investigatorId ? game.investigators[comp.investigatorId] : null;
        const nameEn = inv ? db.getCardNameEn(inv.cardCode) : 'Investigator';
        const nameZh = inv ? db.getCardNameZh(inv.cardCode) : '调查员';
        const tt = comp.tokenType ?? '';
        if (tt === 'ResourceToken') {
          return {
            answerIndex,
            labelEn: `Action: Gain 1 resource (${nameEn})`,
            labelZh: `消耗1行动：${nameZh}获取1点资源`,
            kind: 'action',
            rawTag: msg.tag,
          };
        }
        const isDmgHor = tt === 'DamageToken' || tt === 'HorrorToken';
        return {
          answerIndex,
          labelEn: `${TOKEN_TYPE_EN[tt] ?? tt} -> ${nameEn}`,
          labelZh: `${TOKEN_TYPE_ZH[tt] ?? tt} -> ${nameZh}`,
          kind: isDmgHor ? 'assign_damage_horror' : 'other',
          rawTag: msg.tag,
        };
      }
      if (comp.tag === 'AssetComponent') {
        const asset = comp.assetId ? game.assets[comp.assetId] : null;
        const nameEn = asset ? db.getCardNameEn(asset.cardCode) : 'Asset';
        const nameZh = asset ? db.getCardNameZh(asset.cardCode) : '支援';
        const tt = comp.tokenType ?? '';
        const isDmgHor = tt === 'DamageToken' || tt === 'HorrorToken';
        const hp = asset?.modifiedHealth ?? asset?.health;
        const san = asset?.modifiedSanity ?? asset?.sanity;
        const remHp = hp != null ? hp - tokenCount(asset?.tokens, 'Damage') : null;
        const remSan = san != null ? san - tokenCount(asset?.tokens, 'Horror') : null;
        const soakEn = remHp !== null || remSan !== null ? ` (rem HP ${remHp ?? '-'}/San ${remSan ?? '-'})` : '';
        const soakZh = remHp !== null || remSan !== null ? `（剩余血${remHp ?? '-'}/智${remSan ?? '-'}）` : '';
        return {
          answerIndex,
          labelEn: `${TOKEN_TYPE_EN[tt] ?? tt} -> Asset: ${nameEn}${soakEn}`,
          labelZh: `${TOKEN_TYPE_ZH[tt] ?? tt} -> 支援：${nameZh}${soakZh}`,
          detailEn: asset ? db.getCardTextEn(asset.cardCode) || undefined : undefined,
          kind: isDmgHor ? 'assign_damage_horror' : 'other',
          rawTag: msg.tag,
        };
      }
      return {
        answerIndex,
        labelEn: `Component: ${comp.tag}`,
        labelZh: `组件：${comp.tag}`,
        kind: 'other',
        rawTag: msg.tag,
      };
    }

    case 'AbilityLabel': {
      const ab = msg.ability;
      const srcInfo = ab?.cardCode
        ? {
            code: ab.cardCode,
            nameEn: db.getCardNameEn(ab.cardCode),
            nameZh: db.getCardNameZh(ab.cardCode),
            textEn: db.getCardTextEn(ab.cardCode),
          }
        : resolveSourceCard(ab?.source, game, db);
      const abTypeTag = ab?.type?.tag ?? 'Ability';
      const isFastOrReaction = abTypeTag.includes('Fast') || abTypeTag.includes('Reaction');
      const actionsEn = extractAbilityActions(ab?.type?.actions, 'en');
      const actionsZh = extractAbilityActions(ab?.type?.actions, 'zh');
      const costEn = describeCost(ab?.type?.cost, 'en');
      const costZh = describeCost(ab?.type?.cost, 'zh');
      const tipEn = ab?.tooltip ? db.translateI18nEn(ab.tooltip) : '';
      const tipZh = ab?.tooltip ? db.translateI18nZh(ab.tooltip) : '';
      const prefixEn = abTypeTag.includes('Fast')
        ? '[Fast]'
        : abTypeTag.includes('Reaction')
          ? '[Reaction]'
          : abTypeTag.includes('Forced')
            ? '[Forced]'
            : abTypeTag.includes('Objective')
              ? '[Objective]'
              : actionsEn.length
                ? `[${actionsEn.join('/')}]`
                : '[Ability]';
      const prefixZh = abTypeTag.includes('Fast')
        ? '[快速]'
        : abTypeTag.includes('Reaction')
          ? '[反应]'
          : abTypeTag.includes('Forced')
            ? '[强制]'
            : abTypeTag.includes('Objective')
              ? '[目标]'
              : actionsZh.length
                ? `[${actionsZh.join('/')}]`
                : '[能力]';
      const cardEn = srcInfo?.nameEn ?? 'Ability';
      const cardZh = srcInfo?.nameZh ?? '能力';
      const activeAct = (ab?.source?.tag === 'ActSource' || ab?.cardCode && Object.values(game.acts).some((act) =>
        normalizeCardCode(act.id) === normalizeCardCode(ab.cardCode))) && !abTypeTag.includes('Forced');
      return {
        answerIndex,
        labelEn: `${prefixEn} ${cardEn}${costEn ? ` (${costEn})` : ''}${tipEn ? `: ${tipEn}` : ''}${activeAct ? ' [ACT ABILITY: engine offers it now]' : ''}`,
        labelZh: `${prefixZh} ${cardZh}${costZh ? `(${costZh})` : ''}${tipZh ? `：${tipZh}` : ''}${activeAct ? ' [当前场景能力可选]' : ''}`,
        detailEn: srcInfo?.textEn || undefined,
        kind: isFastOrReaction ? 'fast_or_reaction' : 'action',
        rawTag: msg.tag,
      };
    }

    case 'TargetLabel': {
      const desc = describeTarget(msg.target, game, db, msg.messages);
      return {
        answerIndex,
        labelEn: desc.labelEn,
        labelZh: desc.labelZh,
        detailEn: desc.detailEn,
        noBenefitCommit: desc.noBenefitCommit,
        kind: desc.kind,
        rawTag: msg.tag,
      };
    }

    case 'EffectActionButton':
      return {
        answerIndex,
        labelEn: `Effect Action: ${db.translateI18nEn(msg.tooltip) || msg.tooltip || 'Trigger effect'}`,
        labelZh: `效果行动：${db.translateI18nZh(msg.tooltip) || msg.tooltip || '触发效果'}`,
        kind: 'action',
        rawTag: msg.tag,
      };

    case 'ConnectionLabel':
      return {
        answerIndex,
        labelEn: `Connection: ${db.getCardNameEn(msg.connection, msg.connection)}`,
        labelZh: `连接：${db.getCardNameZh(msg.connection, msg.connection)}`,
        kind: 'action',
        rawTag: msg.tag,
      };

    case 'GridLabel':
      return {
        answerIndex,
        labelEn: `Grid: ${msg.gridLabel ?? ''}`,
        labelZh: `网格位置：${msg.gridLabel ?? ''}`,
        kind: 'other',
        rawTag: msg.tag,
      };

    case 'ScenarioLabel':
      return {
        answerIndex,
        labelEn: `Scenario option: ${db.translateI18nEn(msg.label) || msg.label || ''}`,
        labelZh: `剧本选项：${db.translateI18nZh(msg.label) || msg.label || ''}`,
        kind: 'other',
        rawTag: msg.tag,
      };

    case 'KeyLabel':
      return {
        answerIndex,
        labelEn: `Choose key: ${JSON.stringify(msg.key)}`,
        labelZh: `选择钥匙：${JSON.stringify(msg.key)}`,
        kind: 'other',
        rawTag: msg.tag,
      };

    case 'ChaosTokenGroupChoice':
      return {
        answerIndex,
        labelEn: 'Choose this chaos token group',
        labelZh: '选择此组混乱标记结算',
        kind: 'other',
        rawTag: msg.tag,
      };

    case 'CardPile': {
      const namesEn = (msg.pile ?? [])
        .map((p) => {
          const code = findCardCodeById(game, p.cardId);
          return code ? db.getCardNameEn(code) : p.cardId.slice(0, 6);
        })
        .join(', ');
      const namesZh = (msg.pile ?? [])
        .map((p) => {
          const code = findCardCodeById(game, p.cardId);
          return code ? db.getCardNameZh(code) : p.cardId.slice(0, 6);
        })
        .join('、');
      return {
        answerIndex,
        labelEn: `Choose card pile: ${namesEn || 'Empty'}`,
        labelZh: `选择牌堆：${namesZh || '空牌堆'}`,
        kind: 'other',
        rawTag: msg.tag,
      };
    }

    default: {
      const en = msg.label ? db.translateI18nEn(msg.label) : `Option(${msg.tag})`;
      const zh = msg.label ? db.translateI18nZh(msg.label) : `选项(${msg.tag})`;
      return {
        answerIndex,
        labelEn: en,
        labelZh: zh,
        kind: 'other',
        rawTag: msg.tag,
      };
    }
  }
}

function classifyQuestionCategory(
  innerTag: string,
  options: FormattedOption[],
  promptEn: string,
  game: RawGame,
): QuestionCategory {
  if (innerTag === 'Read') return 'story_read';
  if (innerTag === 'PlayerWindowChooseOne') {
    const hasEndTurn = options.some((o) => o.kind === 'end_turn');
    if (hasEndTurn) return 'action_turn';
    if (game.skillTest && options.some((o) => o.kind === 'start_test' || o.kind === 'commit' || o.kind === 'uncommit')) {
      return 'skill_commit';
    }
    return 'fast_window';
  }
  if (innerTag === 'WindowChooseOne') return 'reaction_window';
  if (options.some((o) => o.kind === 'assign_damage_horror')) return 'damage_horror';
  if (options.some((o) => o.kind === 'start_test' || o.kind === 'commit' || o.kind === 'uncommit')) return 'skill_commit';
  if (options.some((o) => o.kind === 'end_turn')) return 'action_turn';
  if (game.phase === 'UpkeepPhase' && options.some((o) => /^Discard \/ Mulligan /i.test(o.labelEn))) return 'general';
  if (game.inSetup && (
    /mulligan|opening hand|replace.*cards|discard.*hand/i.test(promptEn) ||
    options.some((o) => /mulligan/i.test(o.labelEn))
  )) {
    return 'mulligan';
  }
  if (game.phase === 'MythosPhase' || game.activeCard) return 'encounter_choice';
  return 'general';
}

export function formatQuestion(
  question: RawQuestion,
  game: RawGame,
  aiPlayerId: string,
  db: CardDb,
): FormattedQuestion {
  const promptEnParts: string[] = [];
  const promptZhParts: string[] = [];
  let sourceCardEn: string | null = null;
  let turnOrder = false;
  let curr: RawQuestion = question;

  for (let depth = 0; depth < 8; depth++) {
    if (curr.tag === 'QuestionLabel' && curr.question) {
      if (curr.label) {
        turnOrder ||= curr.label === '$label.choosePlayerToTakeTurn';
        promptEnParts.push(db.translateI18nEn(curr.label));
        promptZhParts.push(db.translateI18nZh(curr.label));
      }
      const cards = curr.labelCards ?? curr.cards ?? (curr.card ? [curr.card] : []);
      if (cards.length > 0) {
        const desc = cards
          .map((c) => `${db.getCardNameEn(c)}${db.getCardTextEn(c) ? ` (${db.getCardTextEn(c)})` : ''}`)
          .join('; ');
        sourceCardEn = sourceCardEn ? `${sourceCardEn}; ${desc}` : desc;
      }
      curr = curr.question;
      continue;
    }
    if (curr.tag === 'QuestionWithSource' && curr.question) {
      if (curr.tooltip) {
        promptEnParts.push(db.translateI18nEn(curr.tooltip));
        promptZhParts.push(db.translateI18nZh(curr.tooltip));
      }
      const src = resolveSourceCard(curr.source, game, db);
      if (src) {
        const desc = `${src.nameEn}${src.textEn ? ` (${src.textEn})` : ''}`;
        sourceCardEn = sourceCardEn ? `${sourceCardEn}; ${desc}` : desc;
      }
      curr = curr.question;
      continue;
    }
    if (curr.tag === 'PayCostQuestion' && curr.question) {
      const cEn = describeCost(curr.cost, 'en', { game, db });
      const cZh = describeCost(curr.cost, 'zh', { game, db });
      if (cEn) promptEnParts.push(`Pay cost: ${cEn}`);
      if (cZh) promptZhParts.push(`支付费用：${cZh}`);
      curr = curr.question;
      continue;
    }
    break;
  }

  const questionVersion = game.scenarioSteps;
  const inv = Object.values(game.investigators).find((i) => i.playerId === aiPlayerId);
  const formatChoice = (msg: RawMessage, index: number) => {
    const option = formatMessageOption(msg, index, game, db);
    if (option) {
      Object.defineProperty(option, 'raw', { value: msg, enumerable: false, configurable: true });
      if (isActObjectiveMessage(msg, game)) option.isActObjective = true;
    }
    if (option && inv && game.phase === 'InvestigationPhase' && !game.skillTest && !game.inSetup) {
      annotateTactics(option, msg, game, inv, db);
    }
    return option;
  };
  const makeIndexAnswer = (choice: number): AnswerPayload => ({
    tag: 'Answer',
    contents: { choice, playerId: aiPlayerId, questionVersion },
  });

  if (curr.tag === 'ChooseDeck' || curr.tag === 'ChooseJoinDeck') {
    return {
      kind: 'deck',
      rawTag: curr.tag,
      category: 'deck',
      promptEn: promptEnParts.join(' — ') || 'Choose AI investigator deck',
      promptZh: promptZhParts.join(' — ') || '请选择 AI 队友的调查员牌组',
      usedInvestigators: curr.usedInvestigators ?? [],
      buildAnswer: (deckList) => ({
        tag: 'DeckListAnswer',
        deckList,
        playerId: aiPlayerId,
      }),
    };
  }

  if (curr.tag === 'ChooseAmounts') {
    const slots: AmountSlotInfo[] = (curr.amountChoices ?? []).map((c: RawAmountChoice) => ({
      choiceId: c.choiceId,
      labelEn: db.translateI18nEn(c.label) || c.label,
      labelZh: db.translateI18nZh(c.label) || c.label,
      minBound: c.minBound,
      maxBound: c.maxBound,
    }));
    const target = curr.amountTargetValue ?? null;
    const lblEn = curr.label ? db.translateI18nEn(curr.label) : 'Allocate amounts';
    const lblZh = curr.label ? db.translateI18nZh(curr.label) : '分配数量';
    return {
      kind: 'amounts',
      rawTag: 'ChooseAmounts',
      category: 'amounts',
      promptEn: [...promptEnParts, lblEn].filter(Boolean).join(' — '),
      promptZh: [...promptZhParts, lblZh].filter(Boolean).join(' — '),
      target,
      targetDescEn: describeAmountTargetEn(target),
      targetDescZh: describeAmountTarget(target),
      slots,
      buildAnswer: (amounts) => ({
        tag: 'AmountsAnswer',
        contents: { amounts, questionVersion, playerId: aiPlayerId },
      }),
    };
  }

  if (curr.tag === 'ChoosePaymentAmounts') {
    const slots: AmountSlotInfo[] = (curr.paymentAmountChoices ?? []).map(
      (c: RawPaymentAmountChoice) => {
        const cost = c.message?.tag === 'PayCost' && Array.isArray(c.message.contents) ? c.message.contents[3] : undefined;
        return {
          choiceId: c.choiceId,
          labelEn: [db.translateI18nEn(c.title) || c.title, describeCost(cost, 'en', { game, db })].filter(Boolean).join(' — '),
          labelZh: [db.translateI18nZh(c.title) || c.title, describeCost(cost, 'zh', { game, db })].filter(Boolean).join(' — '),
          minBound: c.minBound,
          maxBound: c.maxBound,
        };
      },
    );
    const target = curr.paymentAmountTargetValue ?? null;
    const lblEn = curr.label ? db.translateI18nEn(curr.label) : 'Allocate payment amounts';
    const lblZh = curr.label ? db.translateI18nZh(curr.label) : '支付数量分配';
    return {
      kind: 'payment_amounts',
      rawTag: 'ChoosePaymentAmounts',
      category: 'payment_amounts',
      promptEn: [...promptEnParts, lblEn].filter(Boolean).join(' — '),
      promptZh: [...promptZhParts, lblZh].filter(Boolean).join(' — '),
      target,
      targetDescEn: describeAmountTargetEn(target),
      targetDescZh: describeAmountTarget(target),
      slots,
      buildAnswer: (amounts) => ({
        tag: 'PaymentAmountsAnswer',
        contents: { amounts, questionVersion, playerId: aiPlayerId },
      }),
    };
  }

  if (
    curr.tag === 'ChooseOne' ||
    curr.tag === 'PlayerWindowChooseOne' ||
    curr.tag === 'WindowChooseOne' ||
    curr.tag === 'ChooseN' ||
    curr.tag === 'ChooseUpToN' ||
    curr.tag === 'ChooseSome' ||
    curr.tag === 'ChooseSome1' ||
    curr.tag === 'ChooseOneAtATime' ||
    curr.tag === 'PickSupplies'
  ) {
    const rawChoices = curr.choices ?? [];
    const options = rawChoices
      .map(formatChoice)
      .filter((o): o is FormattedOption => o !== null);
    if (curr.tag === 'ChooseN' && curr.amount) {
      promptEnParts.push(`Choose ${curr.amount} (one at a time)`);
      promptZhParts.push(`需选择 ${curr.amount} 项（逐项确认）`);
    } else if (curr.tag === 'ChooseUpToN' && curr.amount) {
      promptEnParts.push(`Choose up to ${curr.amount}`);
      promptZhParts.push(`最多选择 ${curr.amount} 项`);
    } else if (curr.tag === 'ChooseOneAtATime') {
      promptEnParts.push('Resolve one at a time');
      promptZhParts.push('按顺序逐项结算');
    } else if (curr.tag === 'PickSupplies') {
      promptEnParts.push(`Pick expedition supplies (points remaining: ${curr.pointsRemaining ?? '?'})`);
      promptZhParts.push(`选择远征补给（剩余点数：${curr.pointsRemaining ?? '?'}）`);
    }
    const promptEn = promptEnParts.join(' — ') || (curr.tag === 'PlayerWindowChooseOne' ? 'Player Action / Fast Window' : 'Choose an option');
    const promptZh = promptZhParts.join(' — ') || (curr.tag === 'PlayerWindowChooseOne' ? '玩家行动/快速窗口' : '请做出选择');
    return {
      kind: 'choice',
      rawTag: curr.tag,
      category: turnOrder ? 'turn_order' : classifyQuestionCategory(curr.tag, options, promptEn, game),
      promptEn,
      promptZh,
      sourceCardEn,
      options,
      isPlayerWindow: curr.tag === 'PlayerWindowChooseOne',
      isWindow: curr.tag === 'WindowChooseOne',
      selectCount: curr.amount ?? null,
      buildAnswer: makeIndexAnswer,
    };
  }

  if (curr.tag === 'ChooseOneAtATimeWithAuto') {
    const autoEn = db.translateI18nEn(curr.label) || 'Resolve all remaining automatically';
    const autoZh = db.translateI18nZh(curr.label) || '自动按顺序处理全部';
    const rawChoices = curr.choices ?? [];
    const options: FormattedOption[] = [
      {
        answerIndex: 0,
        labelEn: `[Auto All] ${autoEn}`,
        labelZh: `[自动全部] ${autoZh}`,
        kind: 'auto_all',
        rawTag: 'AutoAll',
      },
      ...rawChoices
        .map((m, idx) => formatChoice(m, idx + 1))
        .filter((o): o is FormattedOption => o !== null),
    ];
    return {
      kind: 'choice',
      rawTag: curr.tag,
      category: 'general',
      promptEn: [...promptEnParts, 'Resolve one at a time (or 0 for auto-all)'].join(' — '),
      promptZh: [...promptZhParts, '逐项结算（或选择0自动全部处理）'].join(' — '),
      sourceCardEn,
      options,
      isPlayerWindow: false,
      isWindow: false,
      selectCount: null,
      buildAnswer: makeIndexAnswer,
    };
  }

  if (curr.tag === 'ChooseOneFromEach') {
    const rawGroups = Array.isArray(curr.choices)
      ? curr.choices.every((x) => Array.isArray(x))
        ? (curr.choices as unknown as RawMessage[][]).flat()
        : (curr.choices as RawMessage[])
      : [];
    const options = rawGroups
      .map(formatChoice)
      .filter((o): o is FormattedOption => o !== null);
    return {
      kind: 'choice',
      rawTag: curr.tag,
      category: 'general',
      promptEn: [...promptEnParts, 'Choose one from each group'].join(' — '),
      promptZh: [...promptZhParts, '从每组中各选一项'].join(' — '),
      sourceCardEn,
      options,
      isPlayerWindow: false,
      isWindow: false,
      selectCount: null,
      buildAnswer: makeIndexAnswer,
    };
  }

  if (curr.tag === 'Read') {
    const rc = curr.readChoices;
    let rawChoices: RawMessage[] = [];
    if (rc) {
      if (rc.tag === 'BasicReadChoices' || rc.tag === 'LeadInvestigatorMustDecide') {
        rawChoices = Array.isArray(rc.contents) ? (rc.contents as RawMessage[]) : [];
      } else if (
        (rc.tag === 'BasicReadChoicesN' || rc.tag === 'BasicReadChoicesUpToN') &&
        Array.isArray(rc.contents) &&
        Array.isArray(rc.contents[1])
      ) {
        rawChoices = rc.contents[1] as RawMessage[];
      }
    }
    const storyEn = extractFlavorText(curr.flavorText, db, 'en');
    const storyZh = extractFlavorText(curr.flavorText, db, 'zh');
    const options = rawChoices
      .map(formatChoice)
      .filter((o): o is FormattedOption => o !== null);
    return {
      kind: 'choice',
      rawTag: 'Read',
      category: 'story_read',
      promptEn: [...promptEnParts, storyEn ? `Story: ${storyEn}` : 'Story passage'].filter(Boolean).join(' — '),
      promptZh: [...promptZhParts, storyZh ? `剧本故事：${storyZh}` : '剧本故事段落'].filter(Boolean).join(' — '),
      sourceCardEn,
      options,
      isPlayerWindow: false,
      isWindow: false,
      selectCount: null,
      buildAnswer: makeIndexAnswer,
    };
  }

  if (curr.tag === 'DropDown') {
    const rawOpts = curr.options ?? [];
    const options: FormattedOption[] = rawOpts.map((item, idx) => {
      const text = Array.isArray(item) ? String(item[0]) : String(item);
      return {
        answerIndex: idx,
        labelEn: db.translateI18nEn(text) || cleanCardText(text, 'en'),
        labelZh: db.translateI18nZh(text) || cleanCardText(text, 'zh'),
        kind: 'other',
        rawTag: 'DropDownOption',
      };
    });
    return {
      kind: 'choice',
      rawTag: 'DropDown',
      category: 'general',
      promptEn: promptEnParts.join(' — ') || 'Select from dropdown',
      promptZh: promptZhParts.join(' — ') || '下拉选择一项',
      sourceCardEn,
      options,
      isPlayerWindow: false,
      isWindow: false,
      selectCount: null,
      buildAnswer: makeIndexAnswer,
    };
  }

  if (curr.tag === 'ChooseFromCollection') {
    const codes = curr.cardCodes ?? [];
    const options: FormattedOption[] = codes.map((code, idx) => ({
      answerIndex: idx,
      labelEn: `Choose card: ${db.getCardNameEn(code)}`,
      labelZh: `选择卡牌：${db.getCardNameZh(code)}`,
      detailEn: db.getCardTextEn(code) || undefined,
      kind: 'other',
      rawTag: 'CardCode',
    }));
    return {
      kind: 'choice',
      rawTag: 'ChooseFromCollection',
      category: 'general',
      promptEn: promptEnParts.join(' — ') || 'Choose a card from collection',
      promptZh: promptZhParts.join(' — ') || '从卡牌收藏中选择一张',
      sourceCardEn,
      options,
      isPlayerWindow: false,
      isWindow: false,
      selectCount: null,
      buildAnswer: makeIndexAnswer,
    };
  }

  if (curr.tag === 'ChooseOneWizard') {
    const wChoices = curr.wizardChoices ?? [];
    const options: FormattedOption[] = wChoices.map((wc, idx) => ({
      answerIndex: idx,
      labelEn: db.translateI18nEn(wc.label) || wc.label,
      labelZh: db.translateI18nZh(wc.label) || wc.label,
      detailEn: extractFlavorText(wc.flavorText, db, 'en') || undefined,
      kind: 'other',
      rawTag: 'WizardChoice',
    }));
    return {
      kind: 'choice',
      rawTag: 'ChooseOneWizard',
      category: 'story_read',
      promptEn: promptEnParts.join(' — ') || 'Scenario branch choice',
      promptZh: promptZhParts.join(' — ') || '剧本分支选择',
      sourceCardEn,
      options,
      isPlayerWindow: false,
      isWindow: false,
      selectCount: null,
      buildAnswer: makeIndexAnswer,
    };
  }

  if (curr.tag === 'ContinueCampaign') {
    const resolved = resolveContinueCampaignStep(game, db);
    if (resolved) {
      return {
        kind: 'choice',
        rawTag: 'ContinueCampaign',
        category: 'campaign_continue',
        promptEn: [...promptEnParts, 'Continue campaign'].filter(Boolean).join(' — '),
        promptZh: [...promptZhParts, '继续战役 / 进入下一剧本'].filter(Boolean).join(' — '),
        sourceCardEn,
        options: [
          {
            answerIndex: 0,
            labelEn: resolved.labelEn,
            labelZh: resolved.labelZh,
            kind: 'pass',
            rawTag: 'ContinueCampaign',
          },
        ],
        isPlayerWindow: false,
        isWindow: false,
        selectCount: null,
        buildAnswer: () => ({
          tag: 'CampaignStepAnswer',
          contents: resolved.step,
        }),
      };
    }
  }

  return {
    kind: 'unsupported',
    rawTag: curr.tag,
    category: 'unsupported',
    promptEn: promptEnParts.join(' — ') || `Unsupported UI prompt: ${curr.tag}`,
    promptZh: promptZhParts.join(' — ') || `特殊界面交互：${curr.tag}`,
    reasonZh: `当前遇到特殊交互界面（${curr.tag}），为避免误操作或卡死，AI 已自动暂停自动操作，请玩家查看或切换手动处理后再恢复。`,
  };
}

function unwrapContinueStep(step: RawCampaignStep | null | undefined): RawCampaignStep | null {
  if (!step || typeof step !== 'object' || !step.tag) return null;
  if (step.tag === 'ContinueCampaignStep') {
    const next = (step.contents as { nextStep?: RawCampaignStep } | undefined)?.nextStep;
    return next && typeof next === 'object' && next.tag ? next : null;
  }
  if (step.tag === 'StandaloneScenarioStep' && Array.isArray(step.contents)) {
    const inner = step.contents[1] as RawCampaignStep | undefined;
    if (inner?.tag === 'ContinueCampaignStep') {
      return unwrapContinueStep(inner);
    }
  }
  return null;
}

function describeCampaignStep(
  step: RawCampaignStep,
  db: CardDb,
): { labelEn: string; labelZh: string } {
  switch (step.tag) {
    case 'PrologueStep':
      return {
        labelEn: 'Continue campaign: Start Prologue',
        labelZh: '继续战役：进入序幕 / 引导故事',
      };
    case 'ScenarioStep':
    case 'ScenarioStepWithOptions':
    case 'StandaloneScenarioStep':
    case 'StandaloneScenarioStepWithOptions': {
      const rawId =
        typeof step.contents === 'string'
          ? step.contents
          : Array.isArray(step.contents) && typeof step.contents[0] === 'string'
            ? step.contents[0]
            : null;
      const scenEn = rawId ? db.getCardNameEn(rawId, rawId) : '';
      const scenZh = rawId ? db.getCardNameZh(rawId, rawId) : '';
      return {
        labelEn: `Continue campaign: Next scenario${scenEn ? ` (${scenEn})` : ''}`,
        labelZh: `继续战役 / 进入下一剧本${scenZh && scenZh !== rawId ? `（${scenZh}）` : ''}`,
      };
    }
    case 'InterludeStep':
    case 'InterludeStepPart':
      return {
        labelEn: 'Continue campaign: Interlude',
        labelZh: '继续战役：进入幕间故事',
      };
    case 'EpilogueStep':
      return {
        labelEn: 'Continue campaign: Epilogue',
        labelZh: '继续战役：进入尾声',
      };
    case 'ResupplyPoint':
      return {
        labelEn: 'Continue campaign: Resupply Point',
        labelZh: '继续战役：进入补给点',
      };
    case 'CheckpointStep':
      return {
        labelEn: 'Continue campaign: Checkpoint',
        labelZh: '继续战役：进入检查点',
      };
    case 'UpgradeDeckStep':
      return {
        labelEn: 'Continue campaign: Upgrade Decks',
        labelZh: '继续战役：卡组升级阶段',
      };
    default:
      return {
        labelEn: `Continue campaign (${step.tag})`,
        labelZh: '继续战役 / 进入下一剧本',
      };
  }
}

/**
 * Mirrors backend `Entity/Answer.hs` (`CampaignStepAnswer`) & `Campaign.vue`:
 * resolves scenario-level continuation first (`These c s` / `That s`), then campaign-level (`This c` / `These c s`).
 */
export function resolveContinueCampaignStep(
  game: RawGame,
  db: CardDb,
): { step: RawCampaignStep; labelEn: string; labelZh: string } | null {
  const scenario = game.scenario ?? game.mode?.That ?? game.mode?.These?.[1] ?? null;
  const scenStep = scenario?.campaignStep ?? scenario?.step ?? null;

  if (scenStep) {
    const unwrappedScen = unwrapContinueStep(scenStep);
    if (unwrappedScen) {
      return { step: unwrappedScen, ...describeCampaignStep(unwrappedScen, db) };
    }
    if (scenStep.tag === 'ScenarioStepWithOptions' || scenStep.tag === 'ScenarioStep') {
      return { step: scenStep, ...describeCampaignStep(scenStep, db) };
    }
  }

  const campaign = game.campaign ?? game.mode?.This ?? game.mode?.These?.[0] ?? null;
  const campStep = campaign?.step ?? null;
  const unwrappedCamp = unwrapContinueStep(campStep);
  if (unwrappedCamp) {
    return { step: unwrappedCamp, ...describeCampaignStep(unwrappedCamp, db) };
  }

  return null;
}
