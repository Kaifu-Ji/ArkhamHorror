import type { RawGame } from '../types/arkham.js';
import type { BrainTier } from '../types/ai.js';
import { CardDb } from '../data/cardDb.js';
import {
  investigatorLocationId,
  tokenCount,
  unwrapCardContents,
} from '../translator/stateSerializer.js';
import type { FormattedOption, QuestionCategory } from '../translator/choiceFormatter.js';

export interface BoardSnapshot {
  round: number;
  phase: string;
  phaseZh: string;
  aiInvestigatorId: string;
  aiNameZh: string;
  locationId: string | null;
  locationNameZh: string;
  clues: number;
  damage: number;
  horror: number;
  maxHealth: number;
  maxSanity: number;
  resources: number;
  handCount: number;
  endedTurn: boolean;
  enemies: Map<string, { nameZh: string; damage: number; exhausted: boolean }>;
  activeCardNameZh: string | null;
}

export interface FlushedTurnSummary {
  round: number;
  phase: string;
  phaseZh: string;
  investigatorName: string;
  summaryZh: string;
  actions: string[];
}

const PHASE_ZH: Record<string, string> = {
  MythosPhase: '神话阶段',
  InvestigationPhase: '调查阶段',
  EnemyPhase: '敌人阶段',
  UpkeepPhase: '补给阶段',
  CampaignPhase: '战役准备',
  ResolutionPhase: '结算阶段',
};

const NOISY_TAGS = new Set([
  'SkipTriggersButton',
  'StartSkillTestButton',
  'SkillTestApplyResultsButton',
  'EndTurnButton',
  'ContinueCampaign',
  'AutoAll',
]);

export function isMeaningfulAction(params: {
  rawTag?: string;
  optionKind?: FormattedOption['kind'];
  category: QuestionCategory | string;
  labelZh: string;
}): boolean {
  if (params.rawTag && NOISY_TAGS.has(params.rawTag)) return false;
  if (
    params.optionKind === 'pass' ||
    params.optionKind === 'end_turn' ||
    params.optionKind === 'start_test' ||
    params.optionKind === 'apply_results' ||
    params.optionKind === 'auto_all'
  ) {
    return false;
  }
  if (params.category === 'campaign_continue' || params.category === 'story_read') {
    return false;
  }
  const trimmed = params.labelZh.trim();
  if (!trimmed) return false;
  if (/^(继续|完成|跳过|结束选牌|结束回合|应用技能检定结果|什么都不做|确认|完成：)/.test(trimmed)) {
    return false;
  }
  if (/^选择调查员：/.test(trimmed) || /^调查员：/.test(trimmed) || /^地点：.*未揭示/.test(trimmed)) {
    return false;
  }
  return true;
}

export function compactActionLabel(labelZh: string): string {
  let s = labelZh.trim();
  if (s.includes('从牌库抽1张牌')) return '抽牌';
  if (s.includes('获取1点资源')) return '获取资源';
  if (s.startsWith('抽取遭遇牌库顶牌')) return '抽取遭遇牌';

  // Strip verbose bracketed card costs/stats like [3费/战斗+1] or (剩余血2/智2)
  s = s.replace(/\[[^\]]*\]/g, '').replace(/（[^）]*）/g, '').replace(/\([^)]*\)/g, '').trim();

  if (s.startsWith('打出 ')) return `打出${s.slice(3).trim()}`;
  if (s.startsWith('移动至 地点：')) return `移动到${s.slice(7).trim()}`;
  if (s.startsWith('移动至 ')) return `移动到${s.slice(4).trim()}`;
  if (s.startsWith('攻击敌人：')) return `攻击${s.slice(5).trim()}`;
  if (s.startsWith('躲避敌人：')) return `躲避${s.slice(5).trim()}`;
  if (s.startsWith('与敌人交战：')) return `与${s.slice(6).trim()}交战`;
  if (s.startsWith('投入技能牌 ')) return `投入${s.slice(6).trim()}`;
  if (s.startsWith('弃置/调度 ')) return `换掉${s.slice(6).trim()}`;
  if (s.startsWith('分配1点伤害 -> 支援：')) return `用${s.slice(12).trim()}承受伤害`;
  if (s.startsWith('分配1点恐惧 -> 支援：')) return `用${s.slice(12).trim()}承受恐惧`;
  if (s.startsWith('分配1点伤害 -> ')) return '承受伤害';
  if (s.startsWith('分配1点恐惧 -> ')) return '承受恐惧';
  if (s.startsWith('调查 ')) return `调查${s.slice(3).trim()}`;

  // Handle ability prefixes like "[调查] 书房" or "[反应] 罗兰·班克斯"
  const abMatch = labelZh.trim().match(/^\[(调查|攻击|躲避|移动|交战|反应|快速|目标|能力|谈判|撤退|探索)\]\s*(.+)$/);
  if (abMatch) {
    const [, verb, rawRest] = abMatch;
    const cleanRest = rawRest
      .replace(/\([^)]*\)/g, '')
      .replace(/（[^）]*）/g, '')
      .split('：')[0]
      .trim();
    if (verb === '目标') return `推进「${cleanRest}」`;
    if (verb === '反应' || verb === '快速' || verb === '能力') return `使用${cleanRest}`;
    return `${verb}${cleanRest}`;
  }

  return s.slice(0, 28);
}

export function groupActionsZh(actions: string[]): string[] {
  const counts = new Map<string, number>();
  const order: string[] = [];
  for (const raw of actions) {
    const a = raw.trim();
    if (!a) continue;
    if (!counts.has(a)) order.push(a);
    counts.set(a, (counts.get(a) ?? 0) + 1);
  }

  const out: string[] = [];
  for (const a of order) {
    const n = counts.get(a) ?? 1;
    if (a === '抽牌') {
      out.push(n > 1 ? `抽了${n}张牌` : '抽了1张牌');
    } else if (a === '获取资源') {
      out.push(n > 1 ? `拿了${n}资源` : '拿了1资源');
    } else if (a === '承受伤害') {
      out.push(`承受${n}点伤害`);
    } else if (a === '承受恐惧') {
      out.push(`承受${n}点恐惧`);
    } else if (a.endsWith('承受伤害') && n > 1) {
      out.push(a.replace(/承受伤害$/, `承受${n}点伤害`));
    } else if (a.endsWith('承受恐惧') && n > 1) {
      out.push(a.replace(/承受恐惧$/, `承受${n}点恐惧`));
    } else if (n > 1) {
      out.push(`${a}×${n}`);
    } else {
      out.push(a);
    }
  }
  return out;
}

export function takeBoardSnapshot(
  game: RawGame,
  aiPlayerId: string,
  db: CardDb,
): BoardSnapshot | null {
  const aiInv = Object.values(game.investigators ?? {}).find((i) => i.playerId === aiPlayerId);
  if (!aiInv) return null;

  const locId = investigatorLocationId(aiInv);
  const locObj = locId ? game.locations[locId] : undefined;
  const locationNameZh = locObj
    ? db.getCardNameZh(locObj.cardCode, locObj.label || locId || '未知地点')
    : '未知地点';

  const enemies = new Map<string, { nameZh: string; damage: number; exhausted: boolean }>();
  for (const e of Object.values(game.enemies ?? {})) {
    enemies.set(e.id, {
      nameZh: db.getCardNameZh(e.cardCode),
      damage: tokenCount(e.tokens, 'Damage'),
      exhausted: Boolean(e.exhausted),
    });
  }

  let activeCardNameZh: string | null = null;
  if (game.activeCard) {
    const cc = unwrapCardContents(game.activeCard);
    if (!cc.facedown) {
      activeCardNameZh = db.getCardNameZh(cc.cardCode);
    }
  }

  return {
    round: Math.max(1, Math.floor((game.totalDoom ?? 0) + 1)),
    phase: game.phase,
    phaseZh: PHASE_ZH[game.phase] ?? game.phase,
    aiInvestigatorId: aiInv.id,
    aiNameZh: db.getCardNameZh(aiInv.cardCode, aiInv.name?.title),
    locationId: locId,
    locationNameZh,
    clues: tokenCount(aiInv.tokens, 'Clue'),
    damage: tokenCount(aiInv.tokens, 'Damage'),
    horror: tokenCount(aiInv.tokens, 'Horror'),
    maxHealth: aiInv.health,
    maxSanity: aiInv.sanity,
    resources: tokenCount(aiInv.tokens, 'Resource'),
    handCount: (aiInv.hand ?? []).length,
    endedTurn: Boolean(aiInv.endedTurn),
    enemies,
    activeCardNameZh,
  };
}

interface ActiveWindow {
  kind: 'turn' | 'mythos';
  round: number;
  phase: string;
  phaseZh: string;
  baseline: BoardSnapshot;
  actions: string[];
  encounterCards: string[];
}

export class TurnNarrator {
  private current: ActiveWindow | null = null;
  private lastFlushedSignature = '';

  reset(): void {
    this.current = null;
    this.lastFlushedSignature = '';
  }

  /**
   * Observes incoming game state transitions to open or flush Investigation turn
   * and Mythos encounter windows. Returns a completed Chinese recap when a turn
   * or Mythos encounter finishes.
   */
  observeGame(game: RawGame, aiPlayerId: string, db: CardDb): FlushedTurnSummary | null {
    if (game.inSetup) return null;
    const snap = takeBoardSnapshot(game, aiPlayerId, db);
    if (!snap) return null;

    let flushed: FlushedTurnSummary | null = null;

    // 1. Check if an active Investigation turn ended (endedTurn flipped true or left InvestigationPhase)
    if (this.current?.kind === 'turn') {
      const turnEnded =
        snap.phase !== 'InvestigationPhase' ||
        (snap.endedTurn && !this.current.baseline.endedTurn);
      if (turnEnded) {
        flushed = this.flushCurrent(snap);
      }
    }

    // 2. Check if an active Mythos encounter window finished (left MythosPhase)
    if (this.current?.kind === 'mythos' && snap.phase !== 'MythosPhase') {
      flushed = this.flushCurrent(snap) ?? flushed;
    }

    // 3. Open Investigation turn window when it becomes AI's active turn
    if (
      snap.phase === 'InvestigationPhase' &&
      !snap.endedTurn &&
      game.activeInvestigatorId === snap.aiInvestigatorId &&
      this.current?.kind !== 'turn'
    ) {
      this.current = {
        kind: 'turn',
        round: snap.round,
        phase: snap.phase,
        phaseZh: snap.phaseZh,
        baseline: snap,
        actions: [],
        encounterCards: [],
      };
    }

    // 4. Open or update Mythos encounter window when AI draws / resolves an encounter card
    if (snap.phase === 'MythosPhase') {
      const aiBeingAsked = Boolean(game.question?.[aiPlayerId]);
      const aiActive = game.activeInvestigatorId === snap.aiInvestigatorId;
      if ((aiActive || aiBeingAsked) && this.current?.kind !== 'mythos') {
        this.current = {
          kind: 'mythos',
          round: snap.round,
          phase: snap.phase,
          phaseZh: snap.phaseZh,
          baseline: snap,
          actions: [],
          encounterCards: [],
        };
      }
      if (
        this.current?.kind === 'mythos' &&
        snap.activeCardNameZh &&
        (aiActive || aiBeingAsked) &&
        !this.current.encounterCards.includes(snap.activeCardNameZh)
      ) {
        this.current.encounterCards.push(snap.activeCardNameZh);
      }
    }

    return flushed;
  }

  /**
   * Records a meaningful action into the active turn/encounter window.
   */
  recordMeaningfulAction(
    game: RawGame,
    aiPlayerId: string,
    db: CardDb,
    compactZh: string,
    _tier: BrainTier,
  ): void {
    if (game.inSetup) return;
    const snap = takeBoardSnapshot(game, aiPlayerId, db);
    if (!snap) return;

    if (!this.current) {
      const kind: 'turn' | 'mythos' = snap.phase === 'MythosPhase' ? 'mythos' : 'turn';
      this.current = {
        kind,
        round: snap.round,
        phase: snap.phase,
        phaseZh: snap.phaseZh,
        baseline: snap,
        actions: [],
        encounterCards: [],
      };
    }

    if (
      this.current.kind === 'mythos' &&
      snap.activeCardNameZh &&
      !this.current.encounterCards.includes(snap.activeCardNameZh)
    ) {
      this.current.encounterCards.push(snap.activeCardNameZh);
    }

    if (compactZh !== '抽取遭遇牌') {
      this.current.actions.push(compactZh);
    }
  }

  /**
   * Explicitly flushes the current Investigation turn summary when AI submits EndTurnButton.
   */
  flushOnEndTurn(game: RawGame, aiPlayerId: string, db: CardDb): FlushedTurnSummary | null {
    if (this.current?.kind !== 'turn') return null;
    const snap = takeBoardSnapshot(game, aiPlayerId, db);
    if (!snap) return null;
    return this.flushCurrent(snap);
  }

  private flushCurrent(endSnap: BoardSnapshot): FlushedTurnSummary | null {
    const win = this.current;
    this.current = null;
    if (!win) return null;

    const grouped = groupActionsZh(win.actions);
    const deltas = this.describeDeltas(win.baseline, endSnap);

    // Avoid empty / noisy summaries when nothing actually happened
    if (grouped.length === 0 && win.encounterCards.length === 0 && deltas.length === 0) {
      return null;
    }

    const remHp = Math.max(0, endSnap.maxHealth - endSnap.damage);
    const remSan = Math.max(0, endSnap.maxSanity - endSnap.horror);

    let summaryZh = '';
    if (win.kind === 'mythos') {
      const cardPart = win.encounterCards.length
        ? `遭遇了「${win.encounterCards.join('」「')}」`
        : '完成了神话阶段结算';
      const actPart = grouped.length ? `（应对：${grouped.slice(0, 3).join('、')}）` : '';
      const deltaPart = deltas.length ? `，${deltas.join('、')}` : '';
      summaryZh = `神话阶段我${cardPart}${actPart}${deltaPart}；目前生命${remHp}/${endSnap.maxHealth}、理智${remSan}/${endSnap.maxSanity}。`;
    } else {
      const actPart = grouped.length
        ? `这回合我${grouped.slice(0, 5).join('、')}`
        : '这回合我调整了状态';
      const deltaPart = deltas.length ? `（${deltas.join('、')}）` : '';
      summaryZh = `${actPart}${deltaPart}；目前在${endSnap.locationNameZh}，生命${remHp}/${endSnap.maxHealth}、理智${remSan}/${endSnap.maxSanity}。`;
    }

    const sig = `${win.kind}:${win.round}:${summaryZh}`;
    if (sig === this.lastFlushedSignature) return null;
    this.lastFlushedSignature = sig;

    return {
      round: win.round,
      phase: win.phase,
      phaseZh: win.phaseZh,
      investigatorName: endSnap.aiNameZh,
      summaryZh,
      actions: grouped,
    };
  }

  private describeDeltas(before: BoardSnapshot, after: BoardSnapshot): string[] {
    const parts: string[] = [];

    const clueDiff = after.clues - before.clues;
    if (clueDiff > 0) parts.push(`拿到${clueDiff}个线索`);

    // Defeated or damaged enemies
    const defeated: string[] = [];
    const damaged: string[] = [];
    const evaded: string[] = [];
    for (const [id, prev] of before.enemies.entries()) {
      const now = after.enemies.get(id);
      if (!now) {
        defeated.push(prev.nameZh);
      } else {
        if (now.damage > prev.damage) {
          damaged.push(`对${prev.nameZh}造成${now.damage - prev.damage}伤`);
        }
        if (now.exhausted && !prev.exhausted) {
          evaded.push(`横置了${prev.nameZh}`);
        }
      }
    }
    if (defeated.length) parts.push(`击败了${defeated.join('、')}`);
    else if (damaged.length) parts.push(damaged.slice(0, 2).join('、'));
    if (evaded.length) parts.push(evaded.slice(0, 2).join('、'));

    const dmgDiff = after.damage - before.damage;
    const horDiff = after.horror - before.horror;
    if (dmgDiff > 0 && horDiff > 0) parts.push(`受到${dmgDiff}伤${horDiff}恐`);
    else if (dmgDiff > 0) parts.push(`受到${dmgDiff}点伤害`);
    else if (horDiff > 0) parts.push(`受到${horDiff}点恐惧`);

    if (before.locationId && after.locationId && before.locationId !== after.locationId) {
      parts.push(`现位于${after.locationNameZh}`);
    }

    return parts;
  }
}
