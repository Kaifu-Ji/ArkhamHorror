import path from 'node:path';
import { loadConfig } from './config.js';
import type { CardDb } from './data/cardDb.js';
import { DecisionRouter, type EngineAdvice } from './brain/decisionRouter.js';
import { SharedBlackboard } from './brain/heuristic/blackboard.js';
import { decideHeuristic, type HeuristicDecision } from './brain/heuristic/heuristicEngine.js';
import { createSystem2Client } from './brain/systemTwoClient.js';
import type { ModelRequestMeter } from './brain/modelRequestMeter.js';
import { DecisionLogger } from './memory/decisionLogger.js';
import { TacticalMemoryStore } from './memory/tacticalMemory.js';
import type { FormattedQuestion } from './translator/choiceFormatter.js';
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
 * Inverted-pyramid hybrid: the heuristic engine answers every step; only ambiguous choice points
 * (story branches, encounter choices, unrecognized effects, near-ties) escalate to English-only L2,
 * capped by share of decisions and a hard USD ledger. Any L2 failure falls back to the engine pick.
 */
export function createHybridDecider(db: CardDb, dir: string, opts: { maxUsd: number; maxL2Share: number; perCallReserveUsd?: number }) {
  const cfg = loadConfig();
  if (cfg.system2.provider !== 'azure-foundry') throw new Error('Hybrid bench expects SYSTEM2_PROVIDER=azure-foundry');
  const ledger = new UsdLedger(opts.maxUsd);
  const system2 = createSystem2Client(cfg.system2, undefined, undefined, ledger.meter);
  if (!system2.isConfigured) throw new Error('Azure System 2 is not configured');
  const blackboards = new Map<string, SharedBlackboard>();
  const routers = new Map<string, DecisionRouter>();
  const counts = { steps: 0, l2: 0, fallback: 0 };
  const perGame = new Map<string, number>();
  const routerFor = (key: string) => {
    let router = routers.get(key);
    if (!router) {
      const seatDir = path.join(dir, 'hybrid', key);
      router = new DecisionRouter(cfg, { isEnabled: false, deploymentName: '', evaluateChoice: async () => { throw new Error('System 1 disabled in hybrid mode'); } }, system2, new TacticalMemoryStore(seatDir), new DecisionLogger(seatDir));
      routers.set(key, router);
    }
    return router;
  };
  const decider: BenchDecider & { stats: () => object } = {
    async decide({ seat, game, question, gameId, round }): Promise<BenchDecision> {
      const t = performance.now();
      counts.steps++;
      const bb = blackboards.get(gameId) ?? new SharedBlackboard();
      blackboards.set(gameId, bb);
      const engine = (q: FormattedQuestion) => decideHeuristic({ game, playerId: seat.playerId, question: q, db, blackboard: bb });
      const d = engine(question);
      if (!d) throw new Error(`Heuristic engine cannot answer ${question.rawTag}`);
      const share = counts.l2 / Math.max(1, counts.steps);
      const escalate = question.kind === 'choice' && d.ambiguity !== 'none' && share < opts.maxL2Share &&
        ledger.canAfford(opts.perCallReserveUsd ?? 0.03);
      if (!escalate || question.kind !== 'choice') {
        return { answerPayload: d.answerPayload, label: d.label, reason: d.reason, ambiguity: d.ambiguity, ranked: d.ranked.slice(0, 6), tier: d.ranked.length ? 'H' : 'L0', ms: performance.now() - t };
      }
      counts.l2++;
      const state = serializeGameState(game, seat.playerId, db, seat.deck, Math.max(1, round));
      // The engine already recorded this pick in the blackboard; advice reuses the ranking without re-scoring.
      const advice = (): EngineAdvice => ({ answerIndex: d.ranked[0]?.answerIndex ?? null, notesEn: engineNotes(d) });
      const before = ledger.spent;
      const out = await routerFor(`${gameId}-seat${seat.n}`).escalate(`${gameId}-seat${seat.n}`, game.scenarioSteps, state, question, `hybrid_${d.ambiguity}`, advice);
      perGame.set(gameId, (perGame.get(gameId) ?? 0) + ledger.spent - before);
      const fellBack = out.model === 'engine-fallback';
      if (fellBack) counts.fallback++;
      const choice = out.answerPayload.tag === 'Answer' ? out.answerPayload.contents.choice : null;
      const label = question.options.find((o) => o.answerIndex === choice)?.labelEn ?? d.label;
      return {
        answerPayload: out.answerPayload, label, reason: out.reasonEn ?? '', ambiguity: d.ambiguity, ranked: d.ranked.slice(0, 6),
        tier: fellBack ? 'H-fallback' : 'L2', ms: performance.now() - t,
      };
    },
    spentUsd: (gameId?: string) => gameId ? perGame.get(gameId) ?? 0 : ledger.spent,
    stats: () => ({ ...counts, usd: ledger.spent, httpCalls: ledger.calls }),
  };
  return decider;
}
