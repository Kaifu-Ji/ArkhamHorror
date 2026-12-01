// 3-Layer Arkham Horror LCG Knowledge System (en_state_zh_chat)
// Layer 1: Permanent Veteran Tactical Guide in concise English (~1,600 chars)
// Layer 2: On-Demand English Keyword Glossary (injected only when keywords appear in active state)
// Layer 3: Live English card/scenario/agenda/act/chaos-token text + EN->ZH glossary from StateSerializer

export const PERMANENT_TACTICAL_GUIDE_EN = `## Arkham Horror LCG Veteran Co-op Guide
1. Action Economy & Tempo:
   - You have 3 actions per turn while the Mythos phase advances the Doom clock every round. Avoid wasting actions on raw "+1 resource" or "draw 1" unless stuck; prioritize high-value setup assets early (primary weapon, Dr. Milan Christopher, Magnifying Glass, Leo De Luca, Flashlight).
   - Opening Mulligan: Fighters aggressively mulligan for a reliable weapon (Machete / .45 Automatic / Roland's .38 / Shrivelling). Cluevers mulligan for investigation engines (Dr. Milan / Magnifying Glass / Flashlight / Old Book of Lore). Keep 1 economy card (Emergency Cache) for fast Turn-1 tempo.
2. Attack of Opportunity (Iron Rule):
   - While engaged with any READY enemy, any action EXCEPT Fight, Evade, Parley, or Resign (including Move, Investigate, playing non-Fast cards, Draw, Resource) immediately provokes an Attack of Opportunity!
   - Always defeat or evade engaged enemies first, or coordinate with the Fighter to engage/kill them before moving or investigating.
3. Chaos Bag Math:
   - On Standard difficulty, target skill value >= Difficulty +2 (~75-85% pass rate). For Boss fights, lethal treacheries, or high-value Deduction/Vicious Blow plays, push to +3 or +4. Do not burn cards on low-stakes tests with poor odds.
   - When Flashlight reduces Shroud to 0, every non-AutoFail token passes — never over-commit icons on Shroud 0!
4. 2-Player Fighter + Cluever Synergy:
   - Respect role division: Cluever focuses on clearing clues and advancing the Act; Fighter stays at the same or adjacent location to intercept and defeat enemies.
   - Strictly honor explicit agreements/directives from your human partner in Tactical Memory!
   - Turn order: Let whoever clears an obstacle or saves the partner go first (e.g., Fighter rescues engaged Cluever, or Cluever advances Act before spending extra actions).
5. Health/Sanity Soak & Survival:
   - Use allies (Beat Cop, Guard Dog) and soak assets to absorb damage/horror, but protect core economy engines (Dr. Milan) unless survival requires sacrificing them.
   - At <= 2 remaining Health or Sanity, switch to survival priority (Dodge, Ward of Protection, healing, evade).
6. Doom Clock & Victory Points:
   - Count TOTAL Doom across the Agenda, enemies, assets, and treacheries before the Mythos phase; advance the Act or brace for Agenda flip in time.
   - Claim Victory X enemies and clear clues on Victory X locations when safe to earn campaign XP.`;

export interface KeywordRule {
  id: string;
  name: string;
  patterns: RegExp[];
  ruleEn: string;
}

export const KEYWORD_GLOSSARY: KeywordRule[] = [
  {
    id: 'peril',
    name: 'Peril',
    patterns: [/\bperil\b/i, /危机/],
    ruleEn: 'Peril: While resolving this card, other investigators cannot commit cards, trigger abilities, or make decisions for you.',
  },
  {
    id: 'hunter',
    name: 'Hunter',
    patterns: [/\bhunter\b/i, /猎手/],
    ruleEn: 'Hunter: During the Enemy phase, ready unengaged Hunter enemies move 1 step toward the nearest investigator. Evading/exhausting prevents Hunter movement this round.',
  },
  {
    id: 'aloof',
    name: 'Aloof',
    patterns: [/\baloof\b/i, /冷漠/],
    ruleEn: 'Aloof: Does not automatically engage investigators. You must spend an Engage action first before attacking it (unless an effect deals direct/unengaged damage).',
  },
  {
    id: 'retaliate',
    name: 'Retaliate',
    patterns: [/\bretaliate\b/i, /反击/],
    ruleEn: 'Retaliate: If you fail a Fight check against a ready Retaliate enemy, it immediately attacks you! Commit enough Combat or evade it first.',
  },
  {
    id: 'alert',
    name: 'Alert',
    patterns: [/\balert\b/i, /警觉/],
    ruleEn: 'Alert: If you fail an Evade check against a ready Alert enemy, it immediately attacks you!',
  },
  {
    id: 'massive',
    name: 'Massive',
    patterns: [/\bmassive\b/i, /庞大/],
    ruleEn: 'Massive: While ready, considered engaged with every investigator at its location (attacks all of them in Enemy phase). Evading exhausts it for everyone this round.',
  },
  {
    id: 'prey',
    name: 'Prey',
    patterns: [/\bprey\b/i, /猎物/],
    ruleEn: 'Prey: Breaks ties for spawn/engagement/Hunter movement; "Prey — X only" means it ONLY engages/hunts matching investigators.',
  },
  {
    id: 'victory',
    name: 'Victory',
    patterns: [/\bvictory\s*\d/i, /胜利\s*\d/],
    ruleEn: 'Victory X: Defeating the enemy or clearing all clues from the location sends it to the Victory Display for X XP at scenario end.',
  },
  {
    id: 'surge',
    name: 'Surge',
    patterns: [/\bsurge\b/i, /涌动/],
    ruleEn: 'Surge: After resolving this encounter card, immediately draw another encounter card.',
  },
  {
    id: 'patrol',
    name: 'Patrol',
    patterns: [/\bpatrol\b/i, /巡逻/],
    ruleEn: 'Patrol: Ready unengaged Patrol enemies move 1 step toward their specified patrol target location during the Enemy phase.',
  },
  {
    id: 'flooded',
    name: 'Flooded',
    patterns: [/\bflooded\b/i, /PartiallyFlooded|FullyFlooded/i, /淹没/],
    ruleEn: 'Flooded: Partially or Fully Flooded locations restrict air/movement or intensify treachery effects.',
  },
  {
    id: 'concealed',
    name: 'Concealed',
    patterns: [/\bconcealed\b/i, /隐蔽/],
    ruleEn: 'Concealed: Mini-cards lurk facedown in shadows; expose them via Fight/Evade/Investigate actions to uncover real enemies vs decoys.',
  },
  {
    id: 'bless_curse',
    name: 'Bless / Curse',
    patterns: [/\b(bless|curse)\b/i, /BlessToken|CurseToken/, /祝福|诅咒/],
    ruleEn: 'Bless (+2, draw another) and Curse (-2, draw another) tokens chain draws and are normally removed from the chaos bag after resolution.',
  },
  {
    id: 'swarming',
    name: 'Swarming',
    patterns: [/\bswarming\b/i, /群集/],
    ruleEn: 'Swarming: Host enemy has facedown swarm cards beneath it; defeat swarm cards before damaging the host (excess damage spills over).',
  },
  {
    id: 'elusive',
    name: 'Elusive',
    patterns: [/\belusive\b/i, /遁逃/],
    ruleEn: 'Elusive: After taking damage without being defeated, disengages and moves to a connected location with no investigators.',
  },
  {
    id: 'haunted',
    name: 'Haunted',
    patterns: [/\bhaunted\b/i, /闹鬼/],
    ruleEn: 'Haunted: Failing an investigation at this location triggers its Haunted penalty.',
  },
  {
    id: 'vengeance',
    name: 'Vengeance',
    patterns: [/\bvengeance\s*\d/i, /复仇\s*\d/],
    ruleEn: 'Vengeance X: Defeating a Vengeance enemy adds Vengeance to the display, escalating later scenario threats; prefer evading over killing when possible.',
  },
];

export function selectRelevantKeywords(activeTextCorpus: string): KeywordRule[] {
  if (!activeTextCorpus) return [];
  const matched: KeywordRule[] = [];
  for (const kw of KEYWORD_GLOSSARY) {
    if (kw.patterns.some((re) => re.test(activeTextCorpus))) {
      matched.push(kw);
    }
  }
  return matched;
}

export function formatKeywordGlossaryEn(keywords: KeywordRule[]): string {
  if (keywords.length === 0) return '';
  return `## Active Keyword Glossary\n${keywords.map((k) => `- ${k.ruleEn}`).join('\n')}`;
}
