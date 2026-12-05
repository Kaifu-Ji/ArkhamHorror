import type { CardDb } from '../data/cardDb.js';
import type { FormattedQuestion } from '../translator/choiceFormatter.js';
import type { SerializedGameState } from '../translator/stateSerializer.js';
import type { RawGame } from '../types/arkham.js';
import type { BrainDecisionOutcome, DecisionRouter, DecisionRouterHooks, EngineAdvice } from './decisionRouter.js';
import { SharedBlackboard } from './heuristic/blackboard.js';
import { escalationTrigger, tacticalBrief } from './heuristic/escalation.js';
import { decideHeuristic } from './heuristic/heuristicEngine.js';
import { applyHumanProhibitions } from './directives.js';
import { applySharedTriggerPolicy, type PartnerKind } from './sharedTriggers.js';

export type LiveDecisionMode = 'full' | 'hybrid' | 'heuristic';

export interface LiveDecisionInput {
  mode: LiveDecisionMode;
  router: DecisionRouter;
  memoryId: string;
  game: RawGame;
  playerId: string;
  db: CardDb;
  state: SerializedGameState;
  question: FormattedQuestion;
  autoSubmitted: boolean;
  blackboard: SharedBlackboard;
  /** Live Web / LAN sessions always sit with a human; only the dual-AI runner and the bench use 'ai'. */
  partnerKind: PartnerKind;
  hooks?: DecisionRouterHooks;
}

/** A routed decision, or a hold: 'wait' leaves a shared prompt to the human, 'confirm' needs the human's approval even in auto mode. */
export type LiveOutcome =
  | (BrainDecisionOutcome & { hold?: 'confirm'; holdReason?: string })
  | { hold: 'wait'; holdReason: string };

function engineOutcome(question: FormattedQuestion, d: NonNullable<ReturnType<typeof decideHeuristic>>, ms: number): BrainDecisionOutcome {
  return {
    tier: d.ranked.length ? 'L1' : 'L0',
    answerPayload: d.answerPayload,
    selectedLabelZh: d.labelZh,
    reasoningZh: `算法引擎：选择「${d.labelZh}」。`,
    reasonEn: d.reason,
    confidence: null,
    escalationReason: null,
    latencyMs: Math.round(ms),
    usage: null,
    model: 'heuristic-engine',
  };
}

/**
 * Shared live-play routing for the Web session and the Godot LAN companion.
 * - full: L0 -> L1 -> English L2 router; the deterministic engine replaces any failure fallback (never End Turn).
 * - hybrid: engine answers routine steps; generic key points (crisis, key enemies, advance, encounters...) go to L2.
 * - heuristic: engine only (0 ms, $0).
 */
export async function decideLive(input: LiveDecisionInput): Promise<LiveOutcome> {
  const directives = input.router.humanDirectives(input.memoryId);
  const policy = applySharedTriggerPolicy(input.partnerKind, input.question, input.game, input.playerId, directives);
  if (policy.action === 'wait') return { hold: 'wait', holdReason: policy.reason };
  const outcome = await routeLive(input, policy.question);
  return policy.requireConfirm ? { ...outcome, hold: 'confirm', holdReason: policy.requireConfirm } : outcome;
}

async function routeLive(input: LiveDecisionInput, policyQuestion: FormattedQuestion): Promise<BrainDecisionOutcome> {
  const { mode, router, memoryId, game, playerId, db, state, autoSubmitted, blackboard, partnerKind } = input;
  const hooks = { ...input.hooks, partnerKind };
  // Human prohibitions are hard constraints in every mode (the router enforces them again for full mode).
  const question = policyQuestion.kind === 'choice'
    ? applyHumanProhibitions(policyQuestion, router.humanDirectives(memoryId)).question : policyQuestion;
  const engine = (q: FormattedQuestion): EngineAdvice | null => {
    const d = decideHeuristic({ game, playerId, question: q, db, blackboard, record: false });
    return d ? { answerIndex: d.answerPayload.tag === 'Answer' ? d.answerPayload.contents.choice : null, notesEn: '' } : null;
  };
  if (mode === 'full' || question.kind === 'deck' || question.kind === 'unsupported') {
    return router.decide(memoryId, game.scenarioSteps, state, question, autoSubmitted, { ...hooks, engine });
  }
  const started = performance.now();
  const d = decideHeuristic({ game, playerId, question, db, blackboard, record: false });
  if (!d) return router.decide(memoryId, game.scenarioSteps, state, question, autoSubmitted, { ...hooks, engine });
  const me = Object.values(game.investigators).find((i) => i.playerId === playerId);
  const trigger = mode === 'hybrid' && me && question.kind === 'choice' ? escalationTrigger(game, me, question, d, db) : null;
  if (!trigger || question.kind !== 'choice' || !me) {
    const choice = d.answerPayload.tag === 'Answer' ? d.answerPayload.contents.choice : null;
    if (choice != null) d.commit?.(choice);
    return engineOutcome(question, d, performance.now() - started);
  }
  hooks?.onActivityChange?.('planning_l2');
  const notesEn = `Engine ranking:\n${d.ranked.slice(0, 5).map((r, i) => `${i + 1}. [${r.answerIndex}] ${r.score.toFixed(1)} ${r.label.slice(0, 100)} (${r.why})`).join('\n')}\n\n${tacticalBrief(game, me, db)}`;
  const engineChoice = d.answerPayload.tag === 'Answer' ? d.answerPayload.contents.choice : null;
  const out = await router.escalate(memoryId, game.scenarioSteps, state, question, `live_${trigger.reason}`, () => ({ answerIndex: engineChoice, notesEn }), partnerKind);
  const choice = out.answerPayload.tag === 'Answer' ? out.answerPayload.contents.choice : null;
  if (choice != null) d.commit?.(choice);
  return out;
}

/** One blackboard per live game so hysteresis and anti-cycle memory survive across decisions. */
export function blackboardFor(store: Map<string, SharedBlackboard>, gameId: string) {
  let bb = store.get(gameId);
  if (!bb) {
    bb = new SharedBlackboard();
    store.set(gameId, bb);
  }
  return bb;
}
