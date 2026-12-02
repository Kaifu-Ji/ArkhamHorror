import type { ArkhamDBDecklist } from '../types/arkham.js';
import { normalizeCardCode, type CardDb } from './cardDb.js';
import { COMMUNITY_PARTNER_DECKS } from './partnerDecks.js';

export type UpgradePurchase = readonly [from: string | null, to: string, xp: number, copies?: number];
type UpgradeStep = UpgradePurchase | { together: readonly UpgradePurchase[] };

export interface PresetDeck {
  id: string;
  investigatorCode: string;
  investigatorNameZh: string;
  investigatorNameEn: string;
  role: 'fighter' | 'cluever' | 'flex' | 'evader';
  roleLabelZh: string;
  summaryZh: string;
  decklist: ArkhamDBDecklist;
  upgrades?: readonly UpgradeStep[];
  pilotingGuideEn?: string;
}

export const PRESET_DECKS: PresetDeck[] = [
  {
    id: 'roland-guardian',
    investigatorCode: '01001',
    investigatorNameZh: '罗兰·班克斯',
    investigatorNameEn: 'Roland Banks',
    role: 'fighter',
    roleLabelZh: '主力战斗 / 副线索',
    summaryZh: '大砍刀 + .45手枪 + 巡警 + 推理/放大镜，保护队友清怪并顺手拿线索（经典双人搭档首选）。',
    upgrades: [
      ['01018', '01028', 2], // Beat Cop (2)
      ['01025', '02299', 2], // Vicious Blow (2)
    ],
    decklist: {
      id: 'ai-preset-roland-01001',
      name: 'AI 队友：罗兰·班克斯（经典战斗/副线索）',
      url: null,
      investigator_code: '01001',
      investigator_name: 'Roland Banks',
      slots: {
        '01006': 1, // Roland's .38 Special
        '01007': 1, // Cover Up
        '01000': 1, // Random Basic Weakness
        '01020': 2, // Machete
        '01016': 2, // .45 Automatic
        '01018': 2, // Beat Cop
        '01021': 2, // Guard Dog
        '01022': 2, // Evidence!
        '01023': 2, // Dodge
        '01025': 2, // Vicious Blow
        '01030': 2, // Magnifying Glass
        '01037': 2, // Working a Hunch
        '01039': 2, // Deduction
        '01087': 2, // Flashlight
        '01088': 2, // Emergency Cache
        '01089': 2, // Guts
        '01091': 2, // Overpower
        '01093': 2, // Unexpected Courage
      },
      sideSlots: {},
      meta: JSON.stringify({ card_pool: 'core' }),
      taboo_id: null,
    },
  },
  {
    id: 'daisy-seeker',
    investigatorCode: '01002',
    investigatorNameZh: '黛西·沃克',
    investigatorNameEn: 'Daisy Walker',
    role: 'cluever',
    roleLabelZh: '核心线索手',
    summaryZh: '米兰博士 + 放大镜 + 智慧古籍 + 推理 + 守护结界，高速扫线索并提供抽滤与抗遭遇支援。',
    upgrades: [
      ['01039', '02150', 2], // Deduction (2)
      ['01030', '01040', 1], // Magnifying Glass (1)
      ['01035', '02108', 1], // Pathfinder (1) for Medical Texts
      ['01065', '03270', 2], // Ward of Protection (2) to protect either investigator
    ],
    decklist: {
      id: 'ai-preset-daisy-01002',
      name: 'AI 队友：黛西·沃克（经典高速线索手）',
      url: null,
      investigator_code: '01002',
      investigator_name: 'Daisy Walker',
      slots: {
        '01008': 1, // Daisy's Tote Bag
        '01009': 1, // The Necronomicon
        '01000': 1, // Random Basic Weakness
        '01030': 2, // Magnifying Glass
        '01031': 2, // Old Book of Lore
        '01032': 2, // Research Librarian
        '01033': 2, // Dr. Milan Christopher
        '01035': 2, // Medical Texts
        '01036': 2, // Mind over Matter
        '01037': 2, // Working a Hunch
        '01039': 2, // Deduction
        '01059': 2, // Holy Rosary
        '01060': 2, // Shrivelling
        '01064': 2, // Drawn to the Flame
        '01065': 2, // Ward of Protection
        '01087': 2, // Flashlight
        '01088': 2, // Emergency Cache
        '01090': 2, // Perception
      },
      sideSlots: {},
      meta: JSON.stringify({ card_pool: 'core' }),
      taboo_id: null,
    },
  },
  {
    id: 'zoey-guardian',
    investigatorCode: '02001',
    investigatorNameZh: '佐伊·萨马拉斯',
    investigatorNameEn: 'Zoey Samaras',
    role: 'fighter',
    roleLabelZh: '主力战斗 / 队友保护',
    summaryZh: '大砍刀 + .45 手枪 + 有备无患，稳定找武器；靠嘲讽和十字架接怪清场，用闪避保护队友、幸运补救检定。',
    upgrades: [
      ['01018', '01028', 2], // Beat Cop (2)
      ['01025', '02299', 2], // Vicious Blow (2)
      ['01016', '03190', 2], // .45 Automatic (2)
    ],
    decklist: {
      id: 'ai-preset-zoey-02001',
      name: 'AI 队友：佐伊·萨马拉斯（主力战斗/队友保护）',
      url: null,
      investigator_code: '02001',
      investigator_name: 'Zoey Samaras',
      slots: {
        '02006': 1, // Zoey's Cross
        '02007': 1, // Smite the Wicked
        '01000': 1, // Random Basic Weakness
        '01020': 2, // Machete
        '01016': 2, // .45 Automatic
        '02184': 2, // Prepared for the Worst
        '01018': 2, // Beat Cop
        '01021': 2, // Guard Dog
        '02017': 2, // Taunt
        '01023': 2, // Dodge
        '01025': 2, // Vicious Blow
        '01022': 2, // Evidence!
        '01080': 2, // Lucky!
        '01087': 2, // Flashlight
        '01088': 2, // Emergency Cache
        '01089': 2, // Guts
        '01091': 2, // Overpower
        '01093': 2, // Unexpected Courage
      },
      sideSlots: {},
      meta: JSON.stringify({ card_pool: 'all' }),
      taboo_id: null,
    },
  },
  {
    id: 'agnes-mystic',
    investigatorCode: '01004',
    investigatorNameZh: '阿格妮丝·贝克',
    investigatorNameEn: 'Agnes Baker',
    role: 'flex',
    roleLabelZh: '全能法术输出 / 控场',
    summaryZh: '枯萎术 + 圣玫瑰经 + 飞蛾扑火 + 幸运 + 守护结界，能打怪能拿线索，高意志稳扛神话阶段。',
    decklist: {
      id: 'ai-preset-agnes-01004',
      name: 'AI 队友：阿格妮丝·贝克（全能神秘学者）',
      url: null,
      investigator_code: '01004',
      investigator_name: 'Agnes Baker',
      slots: {
        '01012': 1, // Heirloom of Hyperborea
        '01013': 1, // Dark Memory
        '01000': 1, // Random Basic Weakness
        '01058': 2, // Forbidden Knowledge
        '01059': 2, // Holy Rosary
        '01060': 2, // Shrivelling
        '01062': 2, // Arcane Studies
        '01063': 2, // Arcane Initiate
        '01064': 2, // Drawn to the Flame
        '01065': 2, // Ward of Protection
        '01066': 2, // Blinding Light
        '01067': 2, // Fearless
        '01075': 2, // Rabbit's Foot
        '01079': 2, // "Look what I found!"
        '01080': 2, // Lucky!
        '01087': 2, // Flashlight
        '01088': 2, // Emergency Cache
        '01089': 2, // Guts
      },
      sideSlots: {},
      meta: JSON.stringify({ card_pool: 'core' }),
      taboo_id: null,
    },
  },
  {
    id: 'wendy-survivor',
    investigatorCode: '01005',
    investigatorNameZh: '温蒂·亚当斯',
    investigatorNameEn: 'Wendy Adams',
    role: 'evader',
    roleLabelZh: '高敏捷闪避 / 探索',
    summaryZh: '利奥·德·卢卡 + 幸运 + 棒球棍 + 快看我发现了什么，高容错重抽与灵活控怪。',
    decklist: {
      id: 'ai-preset-wendy-01005',
      name: 'AI 队友：温蒂·亚当斯（灵活闪避/探索）',
      url: null,
      investigator_code: '01005',
      investigator_name: 'Wendy Adams',
      slots: {
        '01014': 1, // Wendy's Amulet
        '01015': 1, // Abandoned and Alone
        '01000': 1, // Random Basic Weakness
        '01072': 2, // Leather Coat
        '01073': 2, // Scavenging
        '01074': 2, // Baseball Bat
        '01075': 2, // Rabbit's Foot
        '01076': 2, // Stray Cat
        '01078': 2, // Cunning Distraction
        '01079': 2, // "Look what I found!"
        '01080': 2, // Lucky!
        '01081': 2, // Survival Instinct
        '01046': 2, // Pickpocketing
        '01048': 2, // Leo De Luca
        '01050': 2, // Elusive
        '01087': 2, // Flashlight
        '01088': 2, // Emergency Cache
        '01093': 2, // Unexpected Courage
      },
      sideSlots: {},
      meta: JSON.stringify({ card_pool: 'core' }),
      taboo_id: null,
    },
  },
];

PRESET_DECKS.push(...COMMUNITY_PARTNER_DECKS);

export function getPresetDeck(idOrCode?: string | null): PresetDeck {
  if (!idOrCode) return PRESET_DECKS[0];
  const found = PRESET_DECKS.find(
    (d) => d.id === idOrCode || d.investigatorCode === idOrCode,
  );
  return found ?? PRESET_DECKS[0];
}

export function presetForDeck(deck: ArkhamDBDecklist): PresetDeck | undefined {
  return PRESET_DECKS.find((preset) => preset.decklist.id === deck.id &&
    preset.investigatorCode === normalizeCardCode(deck.investigator_code));
}

export function planUpgrade(deck: ArkhamDBDecklist, availableXp: number) {
  let slots = { ...deck.slots };
  const upgrades = presetForDeck(deck)?.upgrades ?? [];
  const added: string[] = [];
  let spent = 0;
  const buy = (into: typeof slots, [from, to, , limit = from === null ? 1 : 2]: UpgradePurchase) => {
    if ((into[to] ?? 0) >= limit || (from !== null && (into[from] ?? 0) <= 0)) return false;
    if (from !== null && --into[from] === 0) delete into[from];
    into[to] = (into[to] ?? 0) + 1;
    return true;
  };
  for (const step of upgrades) {
    if ('together' in step) {
      const next = { ...slots };
      if (!step.together.every((purchase) => buy(next, purchase))) continue;
      const xp = step.together.reduce((sum, purchase) => sum + purchase[2], 0);
      if (spent + xp > availableXp) break;
      slots = next;
      spent += xp;
      added.push(...step.together.map((purchase) => purchase[1]));
      continue;
    }
    while (spent + step[2] <= availableXp && buy(slots, step)) {
      spent += step[2];
      added.push(step[1]);
    }
  }
  return { deck: { ...deck, slots }, added, spent };
}

export interface PartnerInvestigatorHint {
  cardCode: string;
  classSymbol?: string | null;
  combat?: number | null;
  intellect?: number | null;
}

export function recommendPartnerDeck(
  existingInvestigatorCodes: string[],
  options?: {
    partners?: PartnerInvestigatorHint[];
    cardDb?: CardDb;
  },
): PresetDeck {
  const taken = new Set(existingInvestigatorCodes.map((c) => c.replace(/^c/, '')));
  const partners: PartnerInvestigatorHint[] =
    options?.partners && options.partners.length > 0
      ? options.partners
      : existingInvestigatorCodes.map((cardCode) => ({ cardCode }));

  const cardDb = options?.cardDb;
  let hasFighter = false;
  let hasCluever = false;

  for (const p of partners) {
    const code = p.cardCode.replace(/^c/, '');
    const card = cardDb?.getCardEn(code);
    const faction = (p.classSymbol || card?.faction_code || '').toLowerCase();
    const combat = p.combat ?? card?.skill_combat ?? null;
    const intellect = p.intellect ?? card?.skill_intellect ?? null;

    if (faction === 'guardian') {
      hasFighter = true;
    } else if (faction === 'seeker') {
      hasCluever = true;
    } else if (combat !== null && intellect !== null) {
      if (combat >= 4 || combat > intellect) {
        hasFighter = true;
      } else if (intellect >= 4 || intellect > combat) {
        hasCluever = true;
      }
    } else if (code === '01001' || code === '02001') {
      hasFighter = true;
    } else if (code === '01002') {
      hasCluever = true;
    }
  }

  // Guardian / combat-leaning partner -> pair with Seeker cluever (Daisy Walker)
  if (hasFighter && !hasCluever && !taken.has('01002')) {
    return getPresetDeck('daisy-seeker');
  }
  // Seeker / clue-leaning partner -> pair with Guardian fighter (Roland Banks)
  if (hasCluever && !hasFighter && !taken.has('01001')) {
    return getPresetDeck('roland-guardian');
  }

  const firstAvailable = PRESET_DECKS.find((d) => !taken.has(d.investigatorCode));
  return firstAvailable ?? PRESET_DECKS[0];
}
