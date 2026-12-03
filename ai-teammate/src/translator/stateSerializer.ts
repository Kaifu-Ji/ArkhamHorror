import type {
  ArkhamDBDecklist,
  RawEnemy,
  RawGame,
  RawInvestigator,
  RawLocation,
  RawSkillTest,
  TokenMap,
} from '../types/arkham.js';
import { CardDb, normalizeCardCode } from '../data/cardDb.js';
import { selectRelevantKeywords, type KeywordRule } from '../data/knowledge.js';
import { collectCoachHints, type CoachHint } from '../brain/coachRules.js';
import { toTokenRecord, tokenCount } from './tokens.js';
import { attackRisk, investigatorLocationId, isInPlay, isLiveEnemy, tacticalHighlights, testOdds, totalBoardDoom, unwrapCardContents } from './tacticalSignals.js';
import { deckAwareness } from './deckAwareness.js';
import { presetForDeck } from '../data/presetDecks.js';

export { toTokenRecord, tokenCount } from './tokens.js';
export { investigatorLocationId, unwrapCardContents } from './tacticalSignals.js';

export interface SerializedGameState {
  /** English board state + official English card rules + EN->ZH glossary for System 2. */
  summaryEn: string;
  /** Compact English state for fast System 1 (Microsoft-Decision-1.1) evaluation. */
  compactStateForL1: string;
  ownDeckForOpening?: string;
  pilotingGuideEn?: string;
  /** Lightweight mapping of active English card/location names -> Chinese UI names. */
  glossaryLines: string[];
  detectedKeywords: KeywordRule[];
  coachHints: CoachHint[];
  scenarioNameEn: string;
  scenarioNameZh: string;
  aiInvestigatorId: string | null;
  aiInvestigatorCode: string | null;
  aiInvestigatorNameEn: string;
  aiInvestigatorNameZh: string;
  partnerInvestigatorCode: string | null;
  partnerInvestigatorNameEn: string;
  partnerInvestigatorNameZh: string;
  partnerCanAct?: boolean;
  phaseEn: string;
  phaseZh: string;
  isSkillTestActive: boolean;
  skillTestWinRate: number | null;
  isCrisis: boolean;
  crisisReasons: string[];
  isStartOfAiTurn: boolean;
  roundHint: number;
  assessment?: { key: string; boardKey: string; facts: string; investigation: boolean };
}

const PHASE_ZH: Record<string, string> = {
  MythosPhase: '神话阶段',
  InvestigationPhase: '调查阶段',
  EnemyPhase: '敌人阶段',
  UpkeepPhase: '补给阶段',
  CampaignPhase: '剧本准备/过场阶段',
  ResolutionPhase: '结算阶段',
};

const SKILL_EN: Record<string, string> = {
  SkillWillpower: 'Willpower',
  SkillIntellect: 'Intellect',
  SkillCombat: 'Combat',
  SkillAgility: 'Agility',
  SkillWild: 'Wild',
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

function formatAssetTokensEn(tokens: TokenMap | undefined): string {
  const rec = toTokenRecord(tokens);
  const parts: string[] = [];
  for (const [k, v] of Object.entries(rec)) {
    if (!v) continue;
    parts.push(`${k}:${v}`);
  }
  return parts.join(', ');
}

function enemyLocationId(enemy: RawEnemy, game: RawGame): string | null {
  if (enemy.placement?.tag === 'AtLocation' && typeof enemy.placement.contents === 'string') {
    return enemy.placement.contents;
  }
  if (enemy.placement?.tag === 'InThreatArea' && typeof enemy.placement.contents === 'string') {
    const inv = game.investigators[enemy.placement.contents];
    return investigatorLocationId(inv);
  }
  if (enemy.engagedInvestigators && enemy.engagedInvestigators.length > 0) {
    const inv = game.investigators[enemy.engagedInvestigators[0]];
    return investigatorLocationId(inv);
  }
  return null;
}

function computeSkillTestWinRate(skillTest: RawSkillTest) {
  const bd = skillTest.valueBreakdown;
  if (!bd || !Array.isArray(bd.tokens) || bd.tokens.length === 0) return null;
  const baseRate = testOdds(bd);
  if (!baseRate) return null;
  const diff = bd.skillValue - bd.difficulty;
  const diffStr = diff >= 0 ? `+${diff}` : `${diff}`;
  const bonuses = [1, 2, 3].map((n) => `+${n} -> ${testOdds(bd, n)?.label}`).join(', ');
  const summaryEn = `Skill ${bd.skillValue} vs Difficulty ${bd.difficulty} (net ${diffStr}, pass rate ${baseRate.label}; ${bonuses})`;
  return { winRate: baseRate.lower === baseRate.upper ? baseRate.lower : null, summaryEn };
}

function formatLocationNameEn(loc: RawLocation, db: CardDb): string {
  const baseName = db.getCardNameEn(loc.cardCode, loc.label || loc.id);
  return loc.revealed ? baseName : `${baseName} [Unrevealed]`;
}

function getScenario(game: RawGame) {
  return game.scenario ?? game.mode?.That ?? game.mode?.These?.[1] ?? null;
}

function formatChaosBagEn(game: RawGame): string {
  const scenario = getScenario(game);
  const tokens = scenario?.chaosBag?.chaosTokens ?? [];
  if (tokens.length === 0) {
    const campTokens = game.mode?.This?.chaosBag;
    if (Array.isArray(campTokens) && campTokens.length > 0) {
      const counts = new Map<string, number>();
      for (const face of campTokens) counts.set(face, (counts.get(face) ?? 0) + 1);
      return [...counts.entries()]
        .map(([face, n]) => `${TOKEN_FACE_EN[face] ?? face}x${n}`)
        .join(' ');
    }
    return 'Unknown';
  }
  const counts = new Map<string, number>();
  for (const t of tokens) {
    const face = t.face || t.chaosTokenFace || 'Unknown';
    counts.set(face, (counts.get(face) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([face, n]) => `${TOKEN_FACE_EN[face] ?? face}x${n}`)
    .join(' ');
}

function extractRecentLogLinesEn(game: RawGame, db: CardDb, maxLines = 8): string[] {
  const rows = game.log ?? [];
  if (!Array.isArray(rows) || rows.length === 0) return [];
  const tail = rows.slice(-maxLines);
  const lines: string[] = [];
  for (const row of tail) {
    if (typeof row === 'string') {
      lines.push(db.translateI18nEn(row));
      continue;
    }
    if (!row || typeof row !== 'object') continue;
    const obj = row as Record<string, unknown>;
    if (obj.tag === 'LogRowLegacy' && typeof obj.contents === 'string') {
      lines.push(db.translateI18nEn(obj.contents));
    } else if (obj.tag === 'LogRowStructured' && obj.contents && typeof obj.contents === 'object') {
      const entry = obj.contents as { body?: unknown[] };
      if (Array.isArray(entry.body)) {
        const text = entry.body
          .map((part) => formatLogPartEn(part, db))
          .filter(Boolean)
          .join(' ');
        if (text) lines.push(text);
      }
    }
  }
  return lines;
}

function formatLogPartEn(part: unknown, db: CardDb): string {
  if (typeof part === 'string') return db.translateI18nEn(part);
  if (!part || typeof part !== 'object') return '';
  const p = part as { tag?: string; contents?: unknown };
  switch (p.tag) {
    case 'LogText':
      return typeof p.contents === 'string' ? db.translateI18nEn(p.contents) : '';
    case 'LogI18n':
      if (Array.isArray(p.contents) && typeof p.contents[0] === 'string') {
        const key = p.contents[0];
        return db.lookupLocale(key, 'en') ?? key;
      }
      return '';
    case 'LogCard':
    case 'LogInvestigator':
    case 'LogEnemy':
    case 'LogLocation':
      if (p.contents && typeof p.contents === 'object') {
        const ref = p.contents as { cardCode?: string; name?: string; faceDown?: boolean };
        if (ref.faceDown) return '[Facedown Card]';
        return db.getCardNameEn(ref.cardCode, ref.name);
      }
      return '';
    default:
      return '';
  }
}

function gameValue(value: unknown, playerCount: number): number | undefined {
  if (!value || typeof value !== 'object' || !('tag' in value) || !('contents' in value)) return;
  const n = value.contents;
  if (typeof n === 'number' && value.tag === 'Static') return n;
  if (typeof n === 'number' && value.tag === 'PerPlayer') return n * playerCount;
  if (Array.isArray(n) && value.tag === 'StaticWithPerPlayer') return n[0] + n[1] * playerCount;
  if (Array.isArray(n) && value.tag === 'ByPlayerCount') return n[playerCount - 1];
}

export function serializeGameState(
  game: RawGame,
  aiPlayerId: string,
  db: CardDb,
  selectedDeck?: ArkhamDBDecklist,
  observedRound?: number,
): SerializedGameState {
  const investigators = Object.values(game.investigators ?? {});
  const aiInv = investigators.find((i) => i.playerId === aiPlayerId) ?? null;
  const partnerInv = investigators.find((i) => i.playerId !== aiPlayerId) ?? null;

  const glossaryMap = new Map<string, string>();
  const trackCard = (code: string | null | undefined): void => {
    const norm = normalizeCardCode(code);
    if (!norm) return;
    const en = db.getCardNameEn(norm);
    const zh = db.getCardNameZh(norm);
    if (en && zh && en !== zh) {
      glossaryMap.set(en, zh);
    }
  };

  const scenario = getScenario(game);
  if (scenario?.id) trackCard(scenario.id);
  const aiNameEn = aiInv ? db.getCardNameEn(aiInv.cardCode, aiInv.name?.title) : 'AI Investigator';
  const aiNameZh = aiInv ? db.getCardNameZh(aiInv.cardCode, aiInv.name?.title) : 'AI 调查员';
  const partnerNameEn = partnerInv ? db.getCardNameEn(partnerInv.cardCode, partnerInv.name?.title) : 'Human Partner';
  const partnerNameZh = partnerInv ? db.getCardNameZh(partnerInv.cardCode, partnerInv.name?.title) : '人类队友';
  const scenarioNameEn = scenario?.id
    ? db.getCardNameEn(scenario.id, scenario.name?.title || game.name || 'Unknown Scenario')
    : game.name || 'Unknown Scenario';
  const scenarioNameZh = scenario?.id
    ? db.getCardNameZh(scenario.id, scenario.name?.title || game.name || '未知剧本')
    : game.name || '未知剧本';
  const phaseEn = game.phase;
  const phaseZh = PHASE_ZH[game.phase] ?? game.phase;

  const corpusParts: string[] = [];
  const lines: string[] = [];
  const crisisReasons: string[] = [];

  const activeNameEn = game.investigators[game.activeInvestigatorId]
    ? db.getCardNameEn(game.investigators[game.activeInvestigatorId].cardCode)
    : game.activeInvestigatorId;

  lines.push(`## Scenario & Turn`);
  lines.push(
    `Scenario: ${scenarioNameEn} (${scenarioNameZh}) | Phase: ${phaseEn} | Active Investigator: ${activeNameEn} | Step: ${game.scenarioSteps}`,
  );
  lines.push(
    `Global Clock: Total Doom=${totalBoardDoom(game)} | Investigator Total Clues=${game.totalClues ?? 0} | Encounter Deck Remaining=${game.encounterDeckSize ?? '?'}`,
  );

  const roster = Object.values(game.investigators);
  const partnerCanAct = Boolean(partnerInv && isInPlay(partnerInv) && !partnerInv.endedTurn &&
    (partnerInv.remainingActions ?? 0) > 0);
  const playerCount = game.playerCount ?? (game.playerOrder?.length || roster.length);
  const doom = totalBoardDoom(game);
  const agendaClock: string[] = [];
  // Agendas & Acts (current face-up cards ONLY — never future stack contents!)
  for (const ag of Object.values(game.agendas ?? {})) {
    trackCard(ag.id);
    const agCard = db.getCardEn(ag.id);
    const agName = db.getCardNameEn(ag.id, ag.id);
    const agDoom = tokenCount(ag.tokens, 'Doom') || ag.doom || 0;
    const thresh = ag.modifiedDoomThreshold ?? gameValue(ag.doomThreshold, playerCount) ?? ag.printedDoomThreshold ?? agCard?.doom ?? null;
    const step = ag.sequence?.agendaSequenceStep ?? ag.sequence?.step ?? '?';
    const side = ag.sequence?.agendaSequenceSide ?? ag.sequence?.side ?? 'A';
    const agText = db.getCardTextEn(ag.id, ag.flipped || side === 'B');
    corpusParts.push(agText);
    const stack = ag.deckId == null ? undefined : Array.isArray(scenario?.agendaStack)
      ? scenario.agendaStack.find(([deck]) => deck === ag.deckId)?.[1]
      : scenario?.agendaStack?.[ag.deckId];
    const currentKnown = stack?.length && unwrapCardContents(stack[0]).cardCode === ag.id;
    const isFinal = currentKnown && stack.length === 1 && Object.keys(game.agendas).length === 1;
    const clock = `Agenda ${step}${side}: ${agName} (card doom ${agDoom}, total doom ${doom} / threshold ${thresh ?? '?'}${thresh == null ? '' : `; ${Math.max(1, thresh - doom)} Mythos check(s) until threshold at +1 doom/round, absent other changes`}). ${isFinal
      ? 'Final Agenda card; check its actual resolution conditions, do not assume defeat.'
      : currentKnown && stack.length > 1 ? 'A regular Agenda transition, not a terminal deadline.'
        : 'Future clock/terminal status unknown; a flip is not proof of defeat.'}`;
    agendaClock.push(clock);
    lines.push(clock);
    if (agText) lines.push(`Agenda card text (rules/conditions, not a record of what has happened): ${agText}`);
    if (isFinal && side === 'A' && thresh !== null && thresh > 0 && doom >= thresh - 1) {
      crisisReasons.push(`Final Agenda near threshold (Doom ${doom}/${thresh})`);
    }
  }

  const actObjectives: string[] = [];
  const spenders = roster.filter((i) => isInPlay(i) && !i.cannotSpendClues?.length);
  for (const act of Object.values(game.acts ?? {})) {
    trackCard(act.id);
    const actName = db.getCardNameEn(act.id, act.id);
    const actCard = db.getCardEn(act.id);
    const actClues = tokenCount(act.tokens, 'Clue');
    const sequence = act.sequence && 'contents' in act.sequence ? act.sequence.contents : act.sequence;
    const [step, side] = Array.isArray(sequence) ? sequence : [sequence?.number ?? '?', sequence?.side ?? 'A'];
    const actText = db.getCardTextEn(act.id, side === 'B');
    corpusParts.push(actText);
    const position = `Act ${step}${side}: ${actName}`;
    let clueObjective = '';
    if (side !== 'B') {
      const cost = act.advanceCost;
      const costParts = Array.isArray(cost?.contents) ? cost.contents : [cost?.contents];
      const value = costParts[0];
      let required = !cost && typeof actCard?.clues === 'number' && actCard.clues > 0
        ? actCard.clues * (actCard.clues_fixed ? 1 : playerCount) : undefined;
      if (cost && ['ClueCost', 'GroupClueCost', 'SameLocationGroupClueCost'].includes(cost.tag)) {
        required = gameValue(value, playerCount);
      }
      if (typeof required === 'number' && Number.isFinite(required) && playerCount > 0) {
        const matcher = costParts[1];
        const engineTitle = matcher && typeof matcher === 'object' && 'tag' in matcher && matcher.tag === 'LocationWithTitle' &&
            'contents' in matcher && typeof matcher.contents === 'string' ? matcher.contents : null;
        const printedTitle = !cost && actText.match(/\binvestigators (?:in|at) (?:the )?([^,.;]+?) may,? (?:as a group,? )?spend\b/i)?.[1];
        const title = engineTitle ?? (printedTitle ? Object.values(game.locations).filter((loc) => loc.revealed)
          .map((loc) => db.getCardNameEn(loc.cardCode, loc.label))
          .find((name) => name.toLowerCase().replace(/^the /, '') === printedTitle.toLowerCase().replace(/^the /, '')) : null);
        const eligible = title ? spenders.filter((i) => {
          const locId = investigatorLocationId(i);
          const loc = locId ? game.locations[locId] : undefined;
          return loc && db.getCardNameEn(loc.cardCode, loc.label) === title;
        }) : spenders;
        const clueTotals = new Map<string, number>();
        for (const i of eligible) {
          const loc = investigatorLocationId(i);
          if (loc) clueTotals.set(loc, (clueTotals.get(loc) ?? 0) + tokenCount(i.tokens, 'Clue'));
        }
        const spendable = cost?.tag === 'ClueCost' ? Math.max(0, ...eligible.map((i) => tokenCount(i.tokens, 'Clue')))
          : cost?.tag === 'SameLocationGroupClueCost' ? Math.max(0, ...clueTotals.values())
          : eligible.reduce((sum, i) => sum + tokenCount(i.tokens, 'Clue'), 0);
        const deficit = Math.max(0, required - spendable);
        clueObjective = `team spendable clues ${spendable} / required ${required} (need ${deficit} more)${title ? ` at ${title}` : ''}${deficit > 0 ? ' — NOT sufficient to advance yet' : '; clue cost ready: reserve these clues, maintain required position and take the legal objective when its window opens'}`;
      }
    }
    const abilities = actText.split(' / ').filter((line) => /^\s*\[(Action|Fast|Reaction)\]/i.test(line));
    const abilityLines = abilities.map((text) => {
      const costs = text.split(':')[0];
      const printedCost = /\bspend (\d+) (\[PerInvestigator\] )?clues?\b( per investigator\b)?/i.exec(costs);
      if (!printedCost) return `Active Act ability: ${text} (check timing/cost in legal options)`;
      const required = Number(printedCost[1]) * (printedCost[2] || printedCost[3] ? playerCount : 1);
      const held = /as a group|investigators\b/i.test(costs)
        ? spenders.reduce((sum, i) => sum + tokenCount(i.tokens, 'Clue'), 0)
        : aiInv && spenders.includes(aiInv) ? tokenCount(aiInv.tokens, 'Clue') : 0;
      return `Active Act ability: ${text} (printed clue check ${held}/${required}; ${held < required ? 'not enough clues' : 'enough clues by count; check timing/location and other costs'})`;
    });
    const objective = `${position}${clueObjective ? ` — ${clueObjective}` : ''}`;
    actObjectives.push(objective, ...abilityLines);
    lines.push(
      `${objective}${actClues > 0 ? ` (clues on act: ${actClues})` : ''}${actText ? ` — ${actText}` : ''}`,
      ...abilityLines,
    );
  }

  if (scenario?.reference) {
    const refText = db.getCardTextEn(scenario.reference, false);
    if (refText) {
      corpusParts.push(refText);
      lines.push(`Scenario Reference: ${refText}`);
    }
  }

  const bagStr = formatChaosBagEn(game);
  corpusParts.push(bagStr);
  lines.push(`Chaos Bag: ${bagStr}`);

  // Active Skill Test (using engine-computed modifiedDifficulty & valueBreakdown!)
  let skillTestWinRate: number | null = null;
  if (game.skillTest) {
    const st = game.skillTest;
    const tester = st.investigator ? game.investigators[st.investigator] : null;
    const testerName = tester ? db.getCardNameEn(tester.cardCode) : st.investigator ?? 'Unknown';
    const stSkillTag =
      typeof st.type?.contents === 'string'
        ? st.type.contents
        : Array.isArray(st.type?.contents)
          ? String(st.type.contents[0] ?? '')
          : st.type?.tag ?? '';
    const stSkillEn = SKILL_EN[stSkillTag] ?? stSkillTag;
    const bd = computeSkillTestWinRate(st);
    if (bd) skillTestWinRate = bd.winRate;
    const committedList = Object.values(st.committedCards ?? {})
      .flat()
      .map((c) => {
        const cc = unwrapCardContents(c);
        if (cc.facedown) return '[Facedown Card]';
        trackCard(cc.cardCode);
        return db.getCardNameEn(cc.cardCode);
      });
    const revealedTokens = (st.revealedChaosTokens ?? [])
      .map((t) => TOKEN_FACE_EN[t.face || t.chaosTokenFace || ''] ?? t.face ?? '?')
      .join(', ');
    lines.push(
      `## Active Skill Test\nTester: ${testerName} | Skill: ${stSkillEn} | Step: ${st.step ?? '?'} | Modified Difficulty: ${st.modifiedDifficulty ?? st.valueBreakdown?.difficulty ?? '?'} | ${bd?.summaryEn ?? `Modified Skill ${st.modifiedSkillValue ?? '?'}`}${committedList.length ? ` | Committed: ${committedList.join(', ')}` : ''}${revealedTokens ? ` | Revealed Tokens: ${revealedTokens}` : ''}`,
    );
  }

  // Investigators (STRICT FAIRNESS: AI sees own hand; Partner exposes ONLY public board state + hand count!)
  const formatInvestigator = (inv: RawInvestigator, isSelf: boolean): string[] => {
    trackCard(inv.cardCode);
    const invLines: string[] = [];
    const nameEn = db.getCardNameEn(inv.cardCode, inv.name?.title);
    const dmg = tokenCount(inv.tokens, 'Damage');
    const horror = tokenCount(inv.tokens, 'Horror');
    const res = tokenCount(inv.tokens, 'Resource');
    const clues = tokenCount(inv.tokens, 'Clue');
    const remHealth = inv.health - dmg;
    const remSanity = inv.sanity - horror;
    const will = inv.modifiedWillpower ?? inv.willpower;
    const intl = inv.modifiedIntellect ?? inv.intellect;
    const comb = inv.modifiedCombat ?? inv.combat;
    const agil = inv.modifiedAgility ?? inv.agility;
    const invLocId = investigatorLocationId(inv);
    const locObj = invLocId ? game.locations[invLocId] : undefined;
    const locName = locObj ? formatLocationNameEn(locObj, db) : invLocId || 'None';
    const deckCount = inv.deckSize ?? (Array.isArray(inv.deck) ? inv.deck.length : '?');

    if (isSelf && isInPlay(inv) && (remHealth > 0 && remHealth <= 2 || remSanity > 0 && remSanity <= 2)) {
      crisisReasons.push(`${nameEn} low vitals (HP ${remHealth}/${inv.health}, Sanity ${remSanity}/${inv.sanity})`);
    }

    const invCardText = db.getCardTextEn(inv.cardCode);
    corpusParts.push(invCardText);

    invLines.push(
      `## ${isSelf ? 'AI Investigator (YOU)' : 'Human Partner'} — ${nameEn} (${inv.cardCode})`,
    );
    invLines.push(
      `Location: ${locName} | Remaining Actions: ${inv.remainingActions ?? 0}${inv.endedTurn ? ' [Ended Turn]' : ''} | HP: ${remHealth}/${inv.health} (dmg ${dmg}) | Sanity: ${remSanity}/${inv.sanity} (horror ${horror}) | Resources: ${res} | Clues: ${clues} | Deck Size: ${deckCount} | Hand Size: ${(inv.hand ?? []).length}`,
    );
    invLines.push(
      `Engine-Modified Skills: Willpower ${will} / Intellect ${intl} / Combat ${comb} / Agility ${agil}`,
    );
    if (invCardText) {
      invLines.push(`Ability: ${invCardText}`);
    }

    const prohibitions: string[] = [];
    if (inv.cannotDiscoverClues?.length) prohibitions.push('Cannot discover clues here');
    if (inv.cannotSpendClues?.length) prohibitions.push('Cannot spend clues');
    if (isSelf && inv.playProhibitions?.length) {
      prohibitions.push(`${inv.playProhibitions.length} card(s) currently prohibited from play`);
    }
    if (isSelf && inv.commitProhibitions?.length) {
      prohibitions.push(`${inv.commitProhibitions.length} card(s) currently prohibited from commit`);
    }
    if (prohibitions.length) {
      invLines.push(`Prohibitions: ${prohibitions.join('; ')}`);
    }

    const connIds = inv.connectedLocations ?? locObj?.connectedLocations ?? [];
    if (connIds.length > 0) {
      const connDesc = connIds
        .map((cid) => {
          const cl = game.locations[cid];
          if (cl) trackCard(cl.cardCode);
          return cl ? formatLocationNameEn(cl, db) : cid;
        })
        .join(', ');
      invLines.push(`Connected Locations: ${connDesc}`);
    }

    const invAssets = (inv.assets ?? [])
      .map((aid) => game.assets[aid])
      .filter((a): a is NonNullable<typeof a> => Boolean(a));
    if (invAssets.length > 0) {
      const assetStrs = invAssets.map((a) => {
        trackCard(a.cardCode);
        const aName = db.getCardNameEn(a.cardCode);
        const aText = db.getCardTextEn(a.cardCode);
        corpusParts.push(aText);
        const tStr = formatAssetTokensEn(a.tokens);
        const hp = a.modifiedHealth ?? a.health;
        const san = a.modifiedSanity ?? a.sanity;
        const soak = hp || san ? ` soak:${hp ?? '-'}/${san ?? '-'}` : '';
        return `${aName}${a.exhausted ? '[Exhausted]' : ''}${tStr ? `(${tStr})` : ''}${soak}${isSelf && aText ? ` — ${aText}` : ''}`;
      });
      invLines.push(`Play Assets: ${assetStrs.join('; ')}`);
    }

    const invTreacheries = (inv.treacheries ?? [])
      .map((tid) => game.treacheries?.[tid])
      .filter((t): t is NonNullable<typeof t> => Boolean(t));
    if (invTreacheries.length > 0) {
      const tStrs = invTreacheries.map((t) => {
        trackCard(t.cardCode);
        const tName = db.getCardNameEn(t.cardCode);
        const tText = db.getCardTextEn(t.cardCode);
        corpusParts.push(tText);
        return `${tName}${tText ? ` (${tText})` : ''}`;
      });
      invLines.push(`Threat Area Treacheries: ${tStrs.join('; ')}`);
    }

    const engaged = (inv.engagedEnemies ?? [])
      .map((eid) => game.enemies[eid])
      .filter((e): e is RawEnemy => Boolean(e) && isLiveEnemy(e));
    if (engaged.length > 0) {
      const eStrs = engaged.map((e) => {
        trackCard(e.cardCode);
        return formatEnemyBriefEn(e, db, corpusParts);
      });
      invLines.push(`Engaged Enemies: ${eStrs.join('; ')}`);
    }
    if (isSelf && isInPlay(inv) && attackRisk(game, inv, db, false)?.lethal) {
      crisisReasons.push(`Lethal enemy-phase pressure if the board does not change`);
    }

    // STRICT FAIRNESS: Only include hand cards for AI itself, never partner's hand!
    if (isSelf) {
      const playBannedIds = new Set((inv.playProhibitions ?? []).map(([cid]) => cid));
      const commitBannedIds = new Set((inv.commitProhibitions ?? []).map(([cid]) => cid));
      const handCards = (inv.hand ?? []).map((c) => {
        const cc = unwrapCardContents(c);
        if (cc.facedown) return '[Facedown Card]';
        trackCard(cc.cardCode);
        const card = db.getCardEn(cc.cardCode);
        const cName = db.getCardNameEn(cc.cardCode);
        const costStr = card?.cost !== undefined && card?.cost !== null ? `cost ${card.cost}` : '';
        const icons = db.getCardIconsEn(cc.cardCode);
        const text = db.getCardTextEn(cc.cardCode);
        corpusParts.push(text);
        const flags: string[] = [];
        if (playBannedIds.has(cc.id)) flags.push('PLAY-BANNED');
        if (commitBannedIds.has(cc.id)) flags.push('COMMIT-BANNED');
        const meta = [costStr, icons, ...flags].filter(Boolean).join(', ');
        return `${cName}${meta ? ` [${meta}]` : ''}${text ? `: ${text}` : ''}`;
      });
      invLines.push(`Your Hand (${handCards.length}): ${handCards.length ? handCards.join(' | ') : 'Empty'}`);
    }

    const discard = inv.discard ?? [];
    if (discard.length > 0) {
      const recentDiscard = discard.slice(0, 4).map((c) => {
        trackCard(c.cardCode);
        return db.getCardNameEn(c.cardCode);
      });
      invLines.push(`Discard (${discard.length}): ${recentDiscard.join(', ')}${discard.length > 4 ? '...' : ''}`);
    }

    return invLines;
  };

  if (aiInv) lines.push(...formatInvestigator(aiInv, true));
  if (partnerInv) {
    if (isInPlay(partnerInv)) {
      lines.push(...formatInvestigator(partnerInv, false));
      if (!partnerCanAct) lines.push('Partner has no proactive actions now; only still-legal passive/reaction support remains.');
    } else {
      lines.push(`## Partner — ${partnerNameEn}: out of play; no rescue, actions, payments or support.`);
    }
  }

  // Map / Locations (STRICT FAIRNESS: unrevealed locations NEVER expose front text!)
  const locations = Object.values(game.locations ?? {});
  if (locations.length > 0) {
    lines.push('## Locations');
    for (const loc of locations) {
      trackCard(loc.cardCode);
      const locName = formatLocationNameEn(loc, db);
      const clues = tokenCount(loc.tokens, 'Clue');
      const doom = tokenCount(loc.tokens, 'Doom');
      const shroud = loc.revealed ? (loc.modifiedShroud ?? loc.printedShroud ?? '?') : 'Unrevealed';
      const who = (loc.investigators ?? []).map((iid) =>
        game.investigators[iid] ? db.getCardNameEn(game.investigators[iid].cardCode) : iid,
      );
      const conns = (loc.connectedLocations ?? []).map((cid) =>
        game.locations[cid] ? formatLocationNameEn(game.locations[cid], db) : cid,
      );
      const locText = loc.revealed ? db.getCardTextEn(loc.cardCode, false) : db.getCardTextEn(loc.cardCode, true);
      if (locText) corpusParts.push(locText);
      const flood = loc.floodLevel && loc.floodLevel !== 'Unflooded' ? ` [${loc.floodLevel}]` : '';
      if (flood) corpusParts.push(flood);
      const concealedCount = loc.concealedCards?.length ?? 0;
      if (concealedCount > 0) corpusParts.push('Concealed');
      lines.push(
        `- ${locName}: Shroud=${shroud}, Clues=${clues}${doom ? `, Doom=${doom}` : ''}${flood}${concealedCount ? `, Concealed x${concealedCount}` : ''}${who.length ? ` | Here: ${who.join(', ')}` : ''}${conns.length ? ` | Connects: ${conns.join(', ')}` : ''}${locText ? ` | Text: ${locText}` : ''}`,
      );
    }
  }

  // All Enemies in play
  const allEnemies = Object.values(game.enemies ?? {}).filter(isLiveEnemy);
  const eliteEnemies = allEnemies.filter((e) => {
    const card = db.getCardEn(e.cardCode);
    return /\bElite\b/i.test(card?.real_traits || card?.traits || '');
  });
  const enemyAnchors = [
    `Live Enemies in Play: ${allEnemies.map((e) => db.getCardNameEn(e.cardCode)).join('; ') || 'NONE'}`,
    `Live Elite Enemies in Play: ${eliteEnemies.map((e) => db.getCardNameEn(e.cardCode)).join('; ') || 'NONE'}`,
  ];
  lines.push(...enemyAnchors);
  if (allEnemies.length > 0) {
    lines.push('## Enemies in Play');
    for (const e of allEnemies) {
      trackCard(e.cardCode);
      const lid = enemyLocationId(e, game);
      const locName = lid && game.locations[lid] ? formatLocationNameEn(game.locations[lid], db) : 'Unknown';
      const engagedNames = (e.engagedInvestigators ?? []).map((iid) =>
        game.investigators[iid] ? db.getCardNameEn(game.investigators[iid].cardCode) : iid,
      );
      const brief = formatEnemyBriefEn(e, db, corpusParts);
      const victory = db.getCardEn(e.cardCode)?.victory;
      lines.push(
        `- ${brief} | At: ${locName} | ${e.exhausted ? 'Exhausted' : 'Ready'}${engagedNames.length ? `, Engaged with ${engagedNames.join(', ')}` : ', Unengaged'}${victory ? ` | Victory ${victory}` : ''}`,
      );
    }
  }

  if (game.activeCard) {
    const cc = unwrapCardContents(game.activeCard);
    if (!cc.facedown) {
      trackCard(cc.cardCode);
      const aName = db.getCardNameEn(cc.cardCode);
      const aText = db.getCardTextEn(cc.cardCode);
      corpusParts.push(aText);
      lines.push(`## Active Resolving Card\n${aName}: ${aText}`);
    }
  }

  const visibleFocused = (game.focusedCards ?? [])
    .map(unwrapCardContents)
    .filter((cc) => !cc.facedown);
  if (visibleFocused.length > 0) {
    const fStr = visibleFocused
      .map((cc) => {
        trackCard(cc.cardCode);
        return `${db.getCardNameEn(cc.cardCode)} (${db.getCardTextEn(cc.cardCode) || 'no text'})`;
      })
      .join('; ');
    corpusParts.push(fStr);
    lines.push(`## Focused Cards\n${fStr}`);
  }

  const recentLog = extractRecentLogLinesEn(game, db, 8);
  if (recentLog.length > 0) {
    lines.push(`## Recent Log\n${recentLog.map((l) => `- ${l}`).join('\n')}`);
  }

  // Lightweight EN -> ZH card name glossary so System 2 uses accurate Chinese UI names in replies
  const glossaryLines = [...glossaryMap.entries()]
    .slice(0, 60)
    .map(([en, zh]) => `${en} = ${zh}`);
  if (glossaryLines.length > 0) {
    lines.push(`## Card Name Glossary (use Chinese UI names when replying to player)\n${glossaryLines.join(' | ')}`);
  }

  const detectedKeywords = selectRelevantKeywords(corpusParts.join('\n'));
  const highlights = aiInv ? tacticalHighlights(game, aiInv, db) : [];
  const ownDeck = aiInv ? deckAwareness(game, aiInv, db, selectedDeck) : null;
  if (ownDeck?.remaining) highlights.push(ownDeck.remaining);
  if (highlights.length) lines.push('## Computed Tactical Signals', ...highlights);
  const summaryEn = lines.join('\n');

  // Compact L1 English state for ultra-fast Microsoft-Decision-1.1 evaluation
  const aiLocId = investigatorLocationId(aiInv);
  const aiLocObj = aiLocId ? game.locations[aiLocId] : null;
  const partnerLocId = investigatorLocationId(partnerInv);
  const compactParts = [
    `Scenario: ${scenarioNameEn} | Phase: ${phaseEn} | Doom: ${totalBoardDoom(game)} | TotalClues: ${game.totalClues ?? 0}`,
    ...agendaClock,
    ...actObjectives,
    ...enemyAnchors,
    ...highlights.filter((line) => !line.startsWith('Map distances')),
    aiInv
      ? `AI (${aiNameEn}): Loc=${aiLocObj ? formatLocationNameEn(aiLocObj, db) : '?'}(Shroud=${aiLocObj?.modifiedShroud ?? '?'},Clues=${tokenCount(aiLocObj?.tokens, 'Clue')}) Actions=${aiInv.remainingActions ?? 0} HP=${aiInv.health - tokenCount(aiInv.tokens, 'Damage')}/${aiInv.health} Sanity=${aiInv.sanity - tokenCount(aiInv.tokens, 'Horror')}/${aiInv.sanity} Res=${tokenCount(aiInv.tokens, 'Resource')} Clues=${tokenCount(aiInv.tokens, 'Clue')} Skills(W/I/C/A)=${aiInv.modifiedWillpower ?? aiInv.willpower}/${aiInv.modifiedIntellect ?? aiInv.intellect}/${aiInv.modifiedCombat ?? aiInv.combat}/${aiInv.modifiedAgility ?? aiInv.agility} Engaged=${(aiInv.engagedEnemies ?? []).map((id) => (game.enemies[id] ? db.getCardNameEn(game.enemies[id].cardCode) : id)).join(',') || 'None'}`
      : 'AI: Choosing deck',
    partnerInv
      ? isInPlay(partnerInv)
        ? `Partner (${partnerNameEn}): Loc=${partnerLocId && game.locations[partnerLocId] ? formatLocationNameEn(game.locations[partnerLocId], db) : '?'} HP=${partnerInv.health - tokenCount(partnerInv.tokens, 'Damage')}/${partnerInv.health} Sanity=${partnerInv.sanity - tokenCount(partnerInv.tokens, 'Horror')}/${partnerInv.sanity} Engaged=${(partnerInv.engagedEnemies ?? []).length} proactive actions=${partnerCanAct ? partnerInv.remainingActions : 0}`
        : `Partner (${partnerNameEn}): out of play; no actions or support.`
      : '',
    game.skillTest && game.skillTest.valueBreakdown
      ? computeSkillTestWinRate(game.skillTest)?.summaryEn
      : '',
    allEnemies.length > 0
      ? `Enemies: ${allEnemies.map((e) => `${db.getCardNameEn(e.cardCode)}(F${e.modifiedFight ?? '?'}/HP${(e.modifiedHealth ?? 0) - tokenCount(e.tokens, 'Damage')}/E${e.modifiedEvade ?? '?'}${e.exhausted ? ',Exh' : ''})`).join('; ')}`
      : 'Enemies: None',
  ].filter(Boolean);

  const isStartOfAiTurn =
    game.phase === 'InvestigationPhase' &&
    Boolean(aiInv) &&
    game.activeInvestigatorId === aiInv?.id &&
    (aiInv?.remainingActions ?? 0) >= 3 &&
    !game.inAction &&
    !game.skillTest;

  const round = game.roundCount ?? observedRound ?? game.undoRoundStep;
  const table = roster.filter(isInPlay).sort((a, b) => a.id.localeCompare(b.id));
  const critical = table.filter((i) =>
    i.health - tokenCount(i.tokens, 'Damage') <= 2 || i.sanity - tokenCount(i.tokens, 'Horror') <= 2 ||
    attackRisk(game, i, db, false)?.lethal);
  const assessmentsReady = round != null && !game.inSetup && game.gameState.tag === 'IsActive' &&
    actObjectives.length > 0 && agendaClock.length > 0 && table.length > 0;
  const boardKey = assessmentsReady ? JSON.stringify([scenario?.id,
      Object.values(game.acts).map((a) => [a.id, a.sequence]).sort(),
      Object.values(game.agendas).map((a) => [a.id, a.sequence]).sort(),
      eliteEnemies.map((e) => e.id).sort(), critical.map((i) => i.id), table.map((i) => i.id)]) : undefined;
  const assessment = boardKey ? {
    key: JSON.stringify([round, boardKey]),
    boardKey,
    investigation: game.phase === 'InvestigationPhase',
    facts: [
      ...agendaClock, ...actObjectives, ...enemyAnchors,
      ...table.map((inv) => {
        const assets = Object.values(game.assets).filter((a) => !a.flipped && (a.controller === inv.id || a.controller == null && inv.assets?.includes(a.id)));
        const risk = attackRisk(game, inv, db, false);
        const loc = game.locations[investigatorLocationId(inv) ?? ''];
        return `${db.getCardNameEn(inv.cardCode)} @ ${loc ? formatLocationNameEn(loc, db) : 'unknown location'}: ${inv.endedTurn ? 0 : inv.remainingActions ?? 0} actions, ` +
          `${tokenCount(inv.tokens, 'Clue')} clues, ${tokenCount(inv.tokens, 'Resource')} resources, ` +
          `public ready assets ${assets.filter((a) => !a.exhausted).map((a) => db.getCardNameEn(a.cardCode)).join(', ') || 'none'}` +
          (risk ? `; incoming enemy phase pressure ${risk.damage} damage / ${risk.horror} horror${risk.lethal ? ' (lethal if unchanged)' : ''}` : '');
      }),
      ...(partnerInv && !isInPlay(partnerInv) ? [`${partnerNameEn}: out of play; no support.`] : []),
      ...highlights.filter((line) => line.startsWith('Map distances')),
    ].join('\n'),
  } : undefined;

  return {
    summaryEn,
    compactStateForL1: compactParts.join('\n'),
    ownDeckForOpening: ownDeck?.full,
    pilotingGuideEn: selectedDeck && aiInv && normalizeCardCode(aiInv.cardCode) === normalizeCardCode(selectedDeck.investigator_code)
      ? presetForDeck(selectedDeck)?.pilotingGuideEn ?? '' : undefined,
    glossaryLines,
    detectedKeywords,
    coachHints: aiInv ? collectCoachHints(game, aiInv, db) : [],
    scenarioNameEn,
    scenarioNameZh,
    aiInvestigatorId: aiInv?.id ?? null,
    aiInvestigatorCode: aiInv ? normalizeCardCode(aiInv.cardCode) : null,
    aiInvestigatorNameEn: aiNameEn,
    aiInvestigatorNameZh: aiNameZh,
    partnerInvestigatorCode: partnerInv ? normalizeCardCode(partnerInv.cardCode) : null,
    partnerInvestigatorNameEn: partnerNameEn,
    partnerInvestigatorNameZh: partnerNameZh,
    partnerCanAct,
    phaseEn,
    phaseZh,
    isSkillTestActive: Boolean(game.skillTest),
    skillTestWinRate,
    isCrisis: crisisReasons.length > 0,
    crisisReasons,
    isStartOfAiTurn,
    roundHint: round ?? 0,
    assessment,
  };
}

function formatEnemyBriefEn(e: RawEnemy, db: CardDb, corpusParts: string[]): string {
  const name = db.getCardNameEn(e.cardCode);
  const dmg = tokenCount(e.tokens, 'Damage');
  const doom = tokenCount(e.tokens, 'Doom');
  const maxHp = e.modifiedHealth ?? e.printedHealth ?? db.getCardEn(e.cardCode)?.health ?? null;
  const remHp = maxHp !== null ? Math.max(0, maxHp - dmg) : '?';
  const fight = e.modifiedFight ?? e.printedFight ?? db.getCardEn(e.cardCode)?.enemy_fight ?? '?';
  const evade = e.modifiedEvade ?? e.printedEvade ?? db.getCardEn(e.cardCode)?.enemy_evade ?? '?';
  const hDmg = e.healthDamage ?? db.getCardEn(e.cardCode)?.enemy_damage ?? 0;
  const sDmg = e.sanityDamage ?? db.getCardEn(e.cardCode)?.enemy_horror ?? 0;
  const text = db.getCardTextEn(e.cardCode);
  if (text) corpusParts.push(text);
  return `${name} [Fight ${fight} / HP ${remHp}/${maxHp ?? '?'} / Evade ${evade}, Deals ${hDmg}D/${sDmg}H${doom ? `, Doom ${doom}` : ''}]${text ? ` (${text})` : ''}`;
}
