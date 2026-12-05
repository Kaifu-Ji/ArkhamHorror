import path from 'node:path';
import { loadConfig } from './config.js';
import type { CardDb } from './data/cardDb.js';
import { DecisionRouter, type EngineAdvice } from './brain/decisionRouter.js';
import { SharedBlackboard } from './brain/heuristic/blackboard.js';
import { decideHeuristic, type HeuristicDecision } from './brain/heuristic/heuristicEngine.js';
import { escalationTrigger, tacticalBrief } from './brain/heuristic/escalation.js';
import { createSystem2Client } from './brain/systemTwoClient.js';
import type { ModelRequestMeter } from './brain/modelRequestMeter.js';
import { DecisionLogger } from './memory/decisionLogger.js';
import { TacticalMemoryStore } from './memory/tacticalMemory.js';
import { serializeGameState } from './translator/stateSerializer.js';
import type { TokenUsage } from './types/ai.js';
import type { BenchDecider, BenchDecision } from './headlessBench.js';

/** Azure GPT-6.1 Terra list price in USD per token (input, cached input, output). */
const PRICE = { input: 1e-6, cached: 0.05e-6, output: 5e-6 };

export function usdFor(usage: TokenUsage) {
  const cached = usage.cachedInputTokens ?? 0;
  return (usage.inputTokens - cached) * PRICE.input + cached * PRICE.cached + usage.outputTokens * PRICE.output;
}

/** Hard USD ledger: every request reserves its worst case before it is sent; actual usage settles it. */
export class UsdLedger {
  spent = 0;
  reserved = 0;
  calls = 0;
  constructor(readonly maxUsd: number) {}
  meter: ModelRequestMeter = (body, maxOutputTokens) => {
    const worst = usdFor({ inputTokens: Math.ceil(body.length / 3) + 512, outputTokens: maxOutputTokens });
    if (this.spent + this.reserved + worst > this.maxUsd) throw new Error(`USD budget cap ${this.maxUsd} would be exceeded`);
    this.reserved += worst;
    this.calls++;
    return (usage) => {
      this.reserved -= worst;
      this.spent += usage ? usdFor(usage) : 0;
    };
  };
  canAfford(estimateUsd: number) {
    return this.spent + this.reserved + estimateUsd <= this.maxUsd;
  }
}

export function engineNotes(d: HeuristicDecision): string {
  const rows = d.ranked.slice(0, 5).map((r, i) => `${i + 1}. [${r.answerIndex}] score ${r.score.toFixed(1)} - ${r.label.slice(0, 110)} (${r.why})`);
  return `Ambiguity: ${d.ambiguity}; top-2 margin ${Number.isFinite(d.margin) ? d.margin.toFixed(1) : 'n/a'}.\n${rows.join('\n')}\n` +
    'Scores are a deterministic utility estimate (chaos-bag odds, soak capacity, threat, clue value). Override only with a concrete rules reason.';
}

/**
 * Smart hybrid (inverted pyramid): the engine answers every step in ~0 ms; generic high-value points
 * (mulligan, survival crisis, scenario advance, key-enemy fights, encounter/story choices, unknown effects,
 * near-ties) escalate to English-only L2 with the engine ranking and a computed tactical brief as reference.
 * Spend is paced per scenario (unused budget carries forward) under a hard USD ledger; any L2 failure or
 * churn pick falls back to the engine.
 */
export interface HybridOptions {
  maxUsd: number;
  /** Cumulative L2 share cap for high-priority points. */
  maxL2Share: number;
  /** Tighter share cap for low-priority points (unknown effects, near-ties). */
  lowPriorityShare?: number;
  /** Per-scenario pacing budget; unused budget carries into later scenarios of the same game. */
  perScenarioUsd?: number;
  perCallReserveUsd?: number;
}

export function createHybridDecider(db: CardDb, dir: string, opts: HybridOptions) {
  const cfg = loadConfig();
  if (cfg.system2.provider !== 'azure-foundry') throw new Error('Hybrid bench expects SYSTEM2_PROVIDER=azure-foundry');
  const ledger = new UsdLedger(opts.maxUsd);
  const system2 = createSystem2Client(cfg.system2, undefined, undefined, ledger.meter);
  if (!system2.isConfigured) throw new Error('Azure System 2 is not configured');
  const blackboards = new Map<string, SharedBlackboard>();
  const routers = new Map<string, DecisionRouter>();
  const counts = { steps: 0, l2: 0, fallback: 0, guarded: 0, budgetSkipped: 0, byReason: {} as Record<string, number> };
  type GameBudget = { spent: number; scenarios: string[]; mulligan: Map<number, Set<string>>; mulliganCalls: Map<number, number> };
  const games = new Map<string, GameBudget>();
  const routerFor = (key: string) => {
    let router = routers.get(key);
    if (!router) {
      const seatDir = path.join(dir, 'hybrid', key);
      router = new DecisionRouter(cfg, { isEnabled: false, deploymentName: '', evaluateChoice: async () => { throw new Error('System 1 disabled in hybrid mode'); } }, system2, new TacticalMemoryStore(seatDir), new DecisionLogger(seatDir));
      routers.set(key, router);
    }
    return router;
  };
  const reserve = opts.perCallReserveUsd ?? 0.03;
  const decider: BenchDecider & { stats: () => object } = {
    async decide({ seat, game, question, gameId, round, scenario }): Promise<BenchDecision> {
      const t = performance.now();
      counts.steps++;
      const bb = blackboards.get(gameId) ?? new SharedBlackboard();
      blackboards.set(gameId, bb);
      const g: GameBudget = games.get(gameId) ?? { spent: 0, scenarios: [], mulligan: new Map(), mulliganCalls: new Map() };
      games.set(gameId, g);
      if (scenario && !g.scenarios.includes(scenario)) g.scenarios.push(scenario);
      const d = decideHeuristic({ game, playerId: seat.playerId, question, db, blackboard: bb, record: false });
      if (!d) throw new Error(`Heuristic engine cannot answer ${question.rawTag}`);
      const engineChoice = d.answerPayload.tag === 'Answer' ? d.answerPayload.contents.choice : null;
      const me = Object.values(game.investigators).find((i) => i.playerId === seat.playerId);
      const trigger = me ? escalationTrigger(game, me, question, d, db) : null;
      const share = counts.l2 / Math.max(1, counts.steps);
      const pace = opts.perScenarioUsd == null || trigger?.priority === 'critical' ||
        g.spent + reserve <= opts.perScenarioUsd * Math.max(1, g.scenarios.length);
      const shareOk = trigger && share < (trigger.priority === 'low' ? opts.lowPriorityShare ?? 0.1 : opts.maxL2Share);
      const affordable = ledger.canAfford(reserve) && pace;
      if (trigger && shareOk && !affordable) counts.budgetSkipped++;
      const engineResult = (): BenchDecision => {
        if (engineChoice != null) d.commit?.(engineChoice);
        return { answerPayload: d.answerPayload, label: d.label, reason: d.reason, ambiguity: trigger?.reason ?? d.ambiguity, ranked: d.ranked.slice(0, 6), tier: d.ranked.length ? 'H' : 'L0', ms: performance.now() - t };
      };
      if (!trigger || !shareOk || !affordable || question.kind !== 'choice' || !me) return engineResult();
      const mulliganPicks = g.mulligan.get(seat.n) ?? new Set<string>();
      g.mulligan.set(seat.n, mulliganPicks);
      if (trigger.reason === 'mulligan' && (g.mulliganCalls.get(seat.n) ?? 0) >= 3) return engineResult();
      if (trigger.reason === 'mulligan') g.mulliganCalls.set(seat.n, (g.mulliganCalls.get(seat.n) ?? 0) + 1);
      counts.l2++;
      counts.byReason[trigger.reason] = (counts.byReason[trigger.reason] ?? 0) + 1;
      const state = serializeGameState(game, seat.playerId, db, seat.deck, Math.max(1, round));
      const advice = (): EngineAdvice => ({ answerIndex: engineChoice, notesEn: `${engineNotes(d)}\n\n${tacticalBrief(game, me, db)}` });
      const before = ledger.spent;
      // Both seats are AI in the bench, so shared triggers (acts, story, turn order) stay fully automatic.
      const out = await routerFor(`${gameId}-seat${seat.n}`).escalate(`${gameId}-seat${seat.n}`, game.scenarioSteps, state, question, `smart_${trigger.reason}`, advice, 'ai');
      g.spent += ledger.spent - before;
      const fellBack = out.model === 'engine-fallback';
      if (fellBack) counts.fallback++;
      let choice = out.answerPayload.tag === 'Answer' ? out.answerPayload.contents.choice : engineChoice;
      let label = question.options.find((o) => o.answerIndex === choice)?.labelEn ?? d.label;
      // Safety guards: never let L2 re-toggle a mulligan card or take an engine-flagged churn/repeat action.
      const row = d.ranked.find((r) => r.answerIndex === choice);
      const churn = row && /churn|repeated from identical|one hit from defeat/.test(row.why) && engineChoice !== choice;
      const reToggle = trigger.reason === 'mulligan' && question.options.find((o) => o.answerIndex === choice)?.kind !== 'pass' && mulliganPicks.has(label);
      let answerPayload = out.answerPayload;
      if ((churn || reToggle) && engineChoice != null) {
        counts.guarded++;
        choice = engineChoice;
        label = d.label;
        answerPayload = d.answerPayload;
      } else if (trigger.reason === 'mulligan') mulliganPicks.add(label);
      if (choice != null) d.commit?.(choice);
      return {
        answerPayload, label, reason: `${out.reasonEn ?? ''}${churn || reToggle ? ' [guard: engine pick]' : ''}`, ambiguity: trigger.reason, ranked: d.ranked.slice(0, 6),
        tier: fellBack ? 'H-fallback' : 'L2', ms: performance.now() - t,
      };
    },
    spentUsd: (gameId?: string) => gameId ? games.get(gameId)?.spent ?? 0 : ledger.spent,
    stats: () => ({ ...counts, l2Share: counts.l2 / Math.max(1, counts.steps), usd: ledger.spent, httpCalls: ledger.calls }),
  };
  return decider;
}