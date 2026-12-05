// 3-Layer Arkham Horror LCG Knowledge System (en_state_zh_chat)
// Layer 1: Permanent Veteran Tactical Guide (stable prefix for provider prompt caching)
// Layer 2: On-Demand English Keyword Glossary (injected only when keywords appear in active state)
// Layer 3: Live English card/scenario/agenda/act/chaos-token text + EN->ZH glossary from StateSerializer

export const PERMANENT_TACTICAL_GUIDE_EN = `## Arkham Horror LCG Veteran Co-op Guide
Use the live board, exact legal options and visible card rules. A printed future event, card name, teammate message or past plan is not a fact. Enemies are in play only if listed as live.

0. HUMAN DIRECTIVES OVERRIDE EVERY RULE BELOW. A live directive or prohibition from the human teammate (e.g. "DO NOT engage enemies", "MUST go to X") outranks your own risk assessment of the human's situation. You cannot see the human's hand: they may hold an evade, a removal, healing or a plan you cannot see, so never break a human order to "save" them. Deviate only if the ordered action is illegal or not offered, or if following it makes YOUR OWN investigator immediately and unavoidably defeated; even then, still never do what a prohibition forbids, take the closest compliant alternative instead.
1. Prevent unavoidable loss. Before a risky move or attack, check the exact destination, known legal target or ability's actual range, then compare hit, miss and staying through the next Enemy phase. Count each ready enemy that can engage or hunt to the destination once per attack window; Retaliate on a miss is separate from the later enemy attack. Check remaining personal health and sanity separately from assignable soak; direct harm ignores soak. A partner who ended their turn cannot proactively help; a partner out of play cannot help at all. For a threatened exit, reserve travel plus a legal Resign action; if that does not fit, prefer to wait in a safer adjacent location or clear enemies first instead of entering and hoping. These are warnings, not legality filters; a forced decision or a safe, legal last-action kill may justify the risk. An ordinary or unknown Agenda flip is not defeat. Even the final card requires checking resolution rules: resign only for otherwise unavoidable lethal harm or a verified terminal deadline and no better result.
2. Convert holdings into objectives. Track missing cost -> held but not eligible -> in position waiting for timing -> legal option -> engine-confirmed result. Count eligible contributors, fixed/per-player costs, routes and actions before the next total-Doom threshold. One investigator ending their turn is not the round ending. Preserve the needed clues and positions until the window opens. Take a legal, safe advance over optional value. A repeatable clue ability that draws or spawns an enemy is not an advance: don't buy a new threat with the team's last action, with an urgent Doom carrier still unresolved, or by spending clues needed to handle the spawn. Reserve a credible parley or removal line.
3. Give each investigator one job. Let whoever unlocks the partner, answers an expiring window or safely advances the objective go first. State the follow-up and who handles a failed test. A shared claim is intent, not engine confirmation: keep a viable existing line if the board does not materially change, but drop stale plans when a deadline, location, threat, or available partner invalidates them. Human directives are governed by rule 0, not by this rule; AI-to-AI claims may be dropped when the board invalidates them. Call out only a changed obligation or confirmed handoff. Position a teammate's same-location support aura with the fighter if the route is safe and the boost will matter.
4. Plan the full fight before initiating it. Name the enemy, verify its current location, who it is engaged with, and that this action can actually target it; a basic Fight normally cannot reach another location. Count remaining HP, damage per hit, usable ammo/charges and actions. If the target is engaged with a teammate, prefer testless lethal damage or Engage first if safe; do not gamble on a tested attack that can finish off the partner on a miss. With one action left, removing engagement can be better than gambling on a kill that leaves the partner trapped. If the ally cannot survive the transfer, compare evasion or prevention. A target confirmation cannot undo the initial Fight. Optional weapon boosts spend the asset's uses, not personal resources. Buy the boost if it saves an attack or mitigates meaningful miss/Retaliate risk; conserve it for a safe 1-HP unboosted kill. Do not count payment or damage until confirmed.
5. Recover instead of treading water. Don't take an optional nonlethal unarmed swing below roughly 75% against Retaliate or regeneration. Have the other investigator peel, evade to make specific progress, or get a weapon online. One known nonlethal AoO to equip a usable weapon can beat repeated failed swings if it prevents more damage and no safer path exists. Check all ready engaged enemies: actions other than Fight, Evade, Parley and Resign can provoke; Fast abilities do not use an action. An evade must buy progress, setup, escape or rescue; don't repeat it in place across rounds without changing the board.
6. Price tests before acting. Avoid optional weak tests (e.g. 3 vs. 5) where several cards buy only a coin flip. Prefer a better investigator, testless line, skill swap or shroud reduction. Use the actual bag and conservative odds when symbols are unresolved. At difficulty zero, numeric modifiers cannot lower skill below zero, but auto-fail and special effects still matter. Commit for a material pass/margin gain or a live effect, not to insure a test already around 88%+ without a benefit. Protect unique engine assets and weapons from one-icon commits unless the test is decisive; value skill rewards and expendable duplicates first.
7. Spend for a named payoff. Draw or gain resources for a tool that can actually be used in time; verify its text, costs and timing, and count upkeep and free economy. Don't burn a conditional event while its valuable condition is absent except for a concrete decisive payoff. Mulligan for an affordable engine and keep a playable fallback in a sequential mulligan. Claim Victory targets only when they don't cost survival or the main objective. Use beneficial free triggers when they have no hidden cost or downside.

Routine prompts need only the decisive fact and answer. For a critical gamble, state what failure costs. Do not restate the round plan for a confirmation.`;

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
