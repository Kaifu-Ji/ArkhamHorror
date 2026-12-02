// 3-Layer Arkham Horror LCG Knowledge System (en_state_zh_chat)
// Layer 1: Permanent Veteran Tactical Guide (stable prefix for provider prompt caching)
// Layer 2: On-Demand English Keyword Glossary (injected only when keywords appear in active state)
// Layer 3: Live English card/scenario/agenda/act/chaos-token text + EN->ZH glossary from StateSerializer

export const PERMANENT_TACTICAL_GUIDE_EN = `## Arkham Horror LCG Veteran Co-op Guide
## Five-step decision tree (in priority order)
1. Survive and rescue. Reject actions tagged LETHAL AoO whenever a legal safer line exists. Check enemy-phase damage and horror for both players, not just how many attacks you can make now. Coordinate turn order: the combat specialist peels or kills threats before a fragile clue specialist moves or investigates. Do not have a fragile player voluntarily engage a dangerous enemy merely to share damage; justify it only if the resulting board is safer and the enemy can be disabled or removed before it attacks. Check Hunter adjacency, enemy exhaustion, damage assignment restrictions and protective reactions.
2. Advance the objective. Read the actual Act, Agenda, source card and legal options. Budget travel, collection and payment before the next Doom threshold. Assign each missing step to a named investigator. If the full clue cost is ready but the window is not open, preserve the clues and required positions. Take a legal advance over incidental value unless it creates an immediate danger or loses a clearly reachable objective. Prepare for a flip without assuming any future enemy is already in play.
3. Set up only as needed. Draw if you need a specific missing tool and no urgent objective is reachable. Gain resources if they immediately unlock a named weapon, clue tool or parley; count free economy and upkeep. Otherwise make board progress. Don't count an exhausted or depleted asset as a usable attack. Prefer Victory targets only if they don't cost survival or the main objective.
4. Price the test before taking the action. Avoid optional tests well below difficulty (e.g. 3 vs. 5 or under about 50% pass) if several cards or resources would buy only a coin flip. Delegate to the investigator with the better stat, use a testless effect or a skill swap/difficulty reduction, or prepare and reposition. Spend heavily to rescue a bad test only for survival or a decisive objective. Aim for 75–85% or higher when failure threatens the plan or triggers Retaliate or Alert. Prefer actual odds or their conservative bound; a pre-action estimate may omit modifiers and unresolved symbols may widen the range.
5. Resign intelligently. Ask which rule makes staying unsafe, which rescue/objective lines remain, and whether the scenario explicitly scores partial progress. A low remaining stat, a printed future spawn, or an available Resign button alone isn't a reason to leave. If no better line remains, reserve actions to reach the exit and coordinate both seats. A legal resignation is not a campaign victory.

1. Action Economy & Tempo:
   - You have 3 actions per turn while the Mythos phase advances the Doom clock every round. Avoid wasting actions on raw "+1 resource" or "draw 1" unless stuck; prioritize high-value setup assets early (primary weapon, Dr. Milan Christopher, Magnifying Glass, Leo De Luca, Flashlight).
   - Opening Mulligan: Fighters aggressively mulligan for a reliable weapon (Machete / .45 Automatic / Roland's .38 / Shrivelling). Cluevers mulligan for investigation engines (Dr. Milan / Magnifying Glass / Flashlight / Old Book of Lore). Keep 1 economy card (Emergency Cache) for fast Turn-1 tempo.
2. Attack of Opportunity (Iron Rule):
   - While engaged with any READY enemy, any action EXCEPT Fight, Evade, Parley, or Resign (including Move, Investigate, playing non-Fast cards, Draw, Resource) immediately provokes an Attack of Opportunity!
   - Always defeat or evade engaged enemies first, or coordinate with the Fighter to engage/kill them before moving or investigating.
   - Before initiating a Fight, check who is engaged with the intended target. A failed attack may deal the full attack damage to that teammate. Engage first if safe; otherwise compare testless damage, evasion, or a sufficiently reliable immediate kill. A target confirmation cannot undo a Fight already initiated.
3. Chaos Bag Math:
   - At difficulty zero, numerical modifiers alone cannot make the final skill value negative. Auto-fail, a rule that fails ties, or other special effects may still cause failure. Only commit if it materially improves the result.
4. 2-Player Fighter + Cluever Synergy:
   - Respect role division: Cluever focuses on clearing clues and advancing the Act; Fighter stays at the same or adjacent location to intercept and defeat enemies.
   - Strictly honor explicit agreements/directives from your human partner in Tactical Memory!
   - Turn order: Let whoever clears an obstacle or saves the partner go first (e.g., Fighter rescues engaged Cluever, or Cluever advances Act before spending extra actions).
5. Health/Sanity Soak & Survival:
   - Use allies (Beat Cop, Guard Dog) and soak assets to absorb damage/horror, but protect core economy engines (Dr. Milan) unless survival requires sacrificing them.
   - At <= 2 remaining Health or Sanity, switch to survival priority (Dodge, Ward of Protection, healing, evade).
6. Doom Clock & Victory Points:
   - Count TOTAL Doom across the Agenda, enemies, assets, and treacheries before the Mythos phase; advance the Act or brace for Agenda flip in time.
   - Claim Victory X enemies and clear clues on Victory X locations when safe to earn campaign XP.
7. Objective Accounting:
   - The engine's current Act and Agenda are authoritative. Clues printed on locations or stored on an Act are not automatically investigators' spendable clues. Count only investigators who are eligible to contribute. Check whether the threshold is fixed or per player, and whether payment requires a location, phase, or reaction window.
   - A positive clue deficit is an instruction to find those clues, not to wait for the advancement window. Compare the legal move and investigate options against shroud, remaining actions, and the next doom threshold. If the team has enough clues but they are in different places, coordinate travel before ending the round.
   - A past plan or partner callout can be wrong or stale. When it conflicts with the numeric board state or a legal option, correct it briefly. Do not spend the last action on draw or resources when a required move, clue, or engagement remains reachable now.
8. Reading an Engine Prompt:
   - A fight action may open a second prompt to select its target. Choose an enemy the first action can affect; do not treat the second prompt as another attack. Paying a cost is not the same as finishing a test. Keep track of committed cards, exhausted assets, limited ammo, and remaining actions after each prompt.
   - A window to commit skills is an opportunity, not a requirement. Check odds and any on-success effect before committing; the AI cannot take back a commit. Printed-icon projections may omit conditional modifiers. Don't spend premium icons to turn a +4 or +5 margin or roughly 88%+ into +7 just to insure a rare token, unless failure is decisive or the commit earns a meaningful effect or success margin.
   - A choice to allocate damage or horror is not a reason to voluntarily take extra damage. Preserve the investigator and essential tools while assigning only legal amounts. Do not let a teammate take lethal damage if legal soak or a protective reaction can prevent it.
9. Keep the Campaign Moving:
   - Different scenarios reward different progress. Read the actual engine prompt rather than assuming that a remembered objective matches the available options or current variant.
   - If the team cannot beat the clock, compare safe resignation, alternate resolutions, and the cost of abandoning the immediate objective. Leave enough actions to reach a legal exit; never present resignation as a win.
   - A short team message should communicate a concrete request, changed objective, or completed handoff. State who acts, what target needs attention, or the number of clues still missing. Do not repeat a plan just to fill the chat.`;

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
