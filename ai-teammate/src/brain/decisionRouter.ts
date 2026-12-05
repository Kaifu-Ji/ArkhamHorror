import type { AppConfig } from '../config.js';
import type { AnswerPayload } from '../types/arkham.js';
import type { BrainTier, DecisionLogEntry, RoundPriorityStack, TokenUsage } from '../types/ai.js';
import {
  PERMANENT_TACTICAL_GUIDE_EN,
  formatKeywordGlossaryEn,
} from '../data/knowledge.js';
import type { SerializedGameState } from '../translator/stateSerializer.js';
import {
  computeValidAmountsFallback,
  validateAmountsSelection,
  type FormattedAmountsQuestion,
  type FormattedChoiceQuestion,
  type FormattedQuestion,
} from '../translator/choiceFormatter.js';
import { TacticalMemoryStore } from '../memory/tacticalMemory.js';
import { DecisionLogger } from '../memory/decisionLogger.js';
import { isMeaningfulAction } from '../memory/turnNarrator.js';
import { formatCoachHints } from './coachRules.js';
import { evaluateL0Rule } from './l0Rules.js';
import { applyHumanProhibitions, formatDirectiveBlock, rigidDirective } from './directives.js';
import { HUMAN_PARTNER_BOUNDARY_EN, type PartnerKind } from './sharedTriggers.js';
import { SystemOneClient, type SystemOneResult } from './systemOneClient.js';
import { extractJsonObject, type System2Client } from './systemTwoClient.js';

export interface BrainDecisionOutcome {
  tier: BrainTier;
  answerPayload: AnswerPayload;
  selectedLabelZh: string;
  /** Human-facing Chinese display line (template only; never fed back into decision prompts). */
  reasoningZh: string;
  /** Internal English rationale from the deciding tier. */
  reasonEn?: string;
  chatCalloutZh?: string;
  confidence: number | null;
  escalationReason: string | null;
  latencyMs: number;
  usage: TokenUsage | null;
  model: string | null;
}

/** Deterministic engine advice used for hybrid escalation context and as the failure fallback. */
export interface EngineAdvice {
  answerIndex: number | null;
  notesEn: string;
}

export interface ChatTurnResult {
  replyZh: string;
  agreementAdded: string | null;
  updatedTurnPlan: string | null;
  inGameCalloutZh: string | null;
  latencyMs: number;
  usage: TokenUsage | null;
}

export interface DecisionRouterHooks {
  onActivityChange?: (activity: 'thinking_l1' | 'planning_l2') => void;
  /** Heuristic engine advisor; when present it replaces the risk-sorted fallback on any L1/L2 failure. */
  engine?: (question: FormattedQuestion) => EngineAdvice | null;
  /** Who the AI is seated with; 'human' adds the shared-trigger boundary to prompts. Defaults to 'ai'. */
  partnerKind?: PartnerKind;
}

export class DecisionRouter {
  constructor(
    private readonly config: AppConfig,
    private readonly system1: Pick<SystemOneClient, 'isEnabled' | 'deploymentName' | 'evaluateChoice'>,
    private readonly system2: System2Client,
    private readonly memoryStore: TacticalMemoryStore,
    private readonly decisionLogger: DecisionLogger,
    private readonly roundMemory = memoryStore,
  ) {}

  get modelsInfo() {
    return {
      system1: this.system1.isEnabled ? this.system1.deploymentName : null,
      system2Provider: this.system2.provider,
      system2Model: this.system2.modelName,
    };
  }

  /**
   * Generates an opening 2-player deck cooperation playbook once both investigators are known.
   */
  async ensureOpeningPlaybook(gameId: string, state: SerializedGameState): Promise<void> {
    if (state.pilotingGuideEn !== undefined) this.memoryStore.setPilotingGuide(gameId, state.pilotingGuideEn);
    if (!state.aiInvestigatorCode || !state.partnerInvestigatorCode) return;
    const mem = this.memoryStore.updateIdentity(gameId, {
      scenarioName: state.scenarioNameZh,
      aiInvestigatorCode: state.aiInvestigatorCode,
      aiInvestigatorName: state.aiInvestigatorNameZh,
      partnerInvestigatorCode: state.partnerInvestigatorCode,
      partnerInvestigatorName: state.partnerInvestigatorNameZh,
    });
    if (mem.deckPlaybook || mem.openingPlaybookAttempted || !this.system2.isConfigured) return;
    this.memoryStore.markOpeningPlaybookAttempted(gameId);

    try {
      const res = await this.system2.complete(
        [
          {
            role: 'system',
            content: `${PERMANENT_TACTICAL_GUIDE_EN}\n\nYou are an experienced Arkham Horror LCG cooperative AI teammate. Analyze the 2-player investigator pairing and current scenario, then output valid JSON in concise English:\n{"scenario_goal_en": "...", "deck_playbook_en": "..."}`,
          },
          {
            role: 'user',
            content: `Generate a concise opening cooperation playbook (max 60 English words) and a 1-sentence scenario goal. Use the own unordered decklist and applicable preset guidance to name mulligan targets, setup/economy priorities and any key combo or weakness risk. Verify against available cards and legal options; do not infer draw order or your partner's deck.\n\n${mem.pilotingGuideEn ?? ''}\n\n${state.ownDeckForOpening ?? ''}\n\n${state.summaryEn}`,
          },
        ],
        { jsonMode: true, maxTokens: 500, quick: true, purpose: 'opening' },
      );

      const parsed = extractJsonObject<{
        scenario_goal_en?: string;
        deck_playbook_en?: string;
      }>(res.text);
      if (parsed.deck_playbook_en) {
        this.memoryStore.setDeckPlaybook(gameId, parsed.deck_playbook_en, parsed.scenario_goal_en);
      }
    } catch (err) {
      console.warn('[DecisionRouter] Opening playbook generation failed (non-fatal):', err);
    }
  }

  private beginRoundPlan(gameId: string, state: SerializedGameState, question: FormattedChoiceQuestion) {
    const board = state.assessment;
    if (!board?.investigation || !['action_turn', 'turn_order'].includes(question.category) || !this.system2.isConfigured) return;
    const previous = this.roundMemory.getOrCreate(gameId).roundAssessment;
    const tried = previous?.round === state.roundHint ? previous?.tried ?? [previous.key] : [];
    if (previous?.key === board.key || tried.includes(board.key) || !this.roundMemory.startRoundFlight(gameId)) return;
    const attempt = { key: board.key, boardKey: board.boardKey, round: state.roundHint, tried: [...tried, board.key] };
    this.roundMemory.setRoundAssessment(gameId, attempt); // Claim before awaiting; neither seat issues a duplicate.
    return attempt;
  }

  private roundPriority(gameId: string, state: SerializedGameState) {
    return this.roundMemory.formatRoundPriority(gameId, state.assessment?.key);
  }

  private promptMemory(gameId: string, state: SerializedGameState, compact: boolean) {
    return this.memoryStore.formatForPrompt(gameId, compact, state.roundHint, state.partnerCanAct !== false, state.assessment?.boardKey);
  }

  /**
   * Routes a formatted game question through the 3-tier L0 -> L1 -> L2 architecture.
   */
  async decide(
    gameId: string,
    scenarioSteps: number,
    state: SerializedGameState,
    question: FormattedQuestion,
    autoSubmitted: boolean,
    hooks?: DecisionRouterHooks,
  ): Promise<BrainDecisionOutcome> {
    if (question.kind === 'unsupported' || question.kind === 'deck') {
      throw new Error(`DecisionRouter.decide cannot route ${question.kind} questions`);
    }
    this.engine = hooks?.engine;
    this.partnerKind = hooks?.partnerKind ?? 'ai';
    const version = JSON.stringify([scenarioSteps, state.assessment?.key]);
    this.roundMemory.observeBoard(gameId, version);
    if (question.kind === 'choice' && question.category === 'skill_commit') {
      const canStart = question.options.some((option) => option.kind === 'start_test');
      const forward = question.options.filter((option) =>
        option.kind !== 'uncommit' && !(canStart && option.noBenefitCommit));
      if (!forward.length) throw new Error('No forward choice in skill commit window');
      question = { ...question, options: forward };
    }
    if (question.kind === 'choice') question = this.enforceHumanOrders(gameId, question);
    // Tier 0: Deterministic rules (0ms)
    const t0Start = performance.now();
    const l0 = evaluateL0Rule(question);
    if (l0) {
      const outcome: BrainDecisionOutcome = {
        tier: 'L0',
        answerPayload: l0.answerPayload,
        selectedLabelZh: l0.selectedLabelZh,
        reasoningZh: l0.reasoningZh,
        confidence: 1,
        escalationReason: null,
        latencyMs: Math.round(performance.now() - t0Start),
        usage: null,
        model: 'l0-rule',
      };
      this.recordOutcome(gameId, scenarioSteps, state, question, outcome, autoSubmitted);
      return outcome;
    }

    if (question.kind === 'choice' && question.category === 'mulligan') await this.ensureOpeningPlaybook(gameId, state);
    else if (state.pilotingGuideEn !== undefined) this.memoryStore.setPilotingGuide(gameId, state.pilotingGuideEn);

    // Numeric amount questions go straight to L2 (with strict validation + safe fallback)
    if (question.kind !== 'choice') {
      hooks?.onActivityChange?.('planning_l2');
      const outcome = await this.decideAmountsWithL2(gameId, state, question, 'numeric_amounts_allocation');
      this.recordOutcome(gameId, scenarioSteps, state, question, outcome, autoSubmitted);
      return outcome;
    }

    // Choice questions: determine whether to attempt L1 or go directly to L2
    const roundPlan = this.beginRoundPlan(gameId, state, question);
    const directL2Reason = roundPlan ? 'shared_round_plan' : this.checkDirectL2Escalation(state, question);
    if (directL2Reason) {
      try {
        hooks?.onActivityChange?.('planning_l2');
        const outcome = await this.decideChoiceWithL2(gameId, state, question, directL2Reason, undefined, version);
        this.recordOutcome(gameId, scenarioSteps, state, question, outcome, autoSubmitted);
        return outcome;
      } finally {
        if (roundPlan) this.roundMemory.finishRoundFlight(gameId);
      }
    }

    // Tier 1: System 1 (Microsoft-Decision-1.1) with calibrated confidence + noul + risk gate
    if (this.system1.isEnabled) {
      hooks?.onActivityChange?.('thinking_l1');
      let s1: SystemOneResult;
      const memCompact = [this.roundPriority(gameId, state), this.promptMemory(gameId, state, true)].filter(Boolean).join('\n');
      try {
        s1 = await this.system1.evaluateChoice({
          compactStateEn: [state.compactStateForL1, this.choiceCoachAdvice(state, question),
            formatDirectiveBlock(this.memoryStore.humanDirectives(gameId)),
            this.partnerKind === 'human' ? HUMAN_PARTNER_BOUNDARY_EN : ''].filter(Boolean).join('\n'),
          tacticalMemoryCompact: memCompact,
          promptEn: question.promptEn,
          options: question.options,
        });
      } catch (err) {
        const reason = `L1_error_fallback: ${err instanceof Error ? err.message.slice(0, 100) : String(err)}`;
        hooks?.onActivityChange?.('planning_l2');
        const outcome = await this.decideChoiceWithL2(gameId, state, question, reason, undefined, version);
        this.recordOutcome(gameId, scenarioSteps, state, question, outcome, autoSubmitted);
        return outcome;
      }

      const chosen = question.options.find((o) => o.answerIndex === s1.chosenAnswerIndex);
      const routineThreshold = this.routineConfidenceThreshold(state, question);
      const escalationReason = !chosen ? 'l1_invalid_choice'
        : chosen.earlyResign || chosen.lethalOpportunityAttack || chosen.highConsequence ? 'l1_high_consequence_choice'
          : this.checkSystem1Escalation(s1, routineThreshold);
      if (chosen && !escalationReason) {
        const outcome: BrainDecisionOutcome = {
          tier: 'L1',
          answerPayload: question.buildAnswer(chosen.answerIndex),
          selectedLabelZh: chosen.labelZh,
          reasoningZh: `L1 快速决策（置信度 ${Math.round(s1.confidence * 100)}%，风险 ${s1.riskScore.toFixed(1)}/4）：选择「${chosen.labelZh}」。`,
          confidence: s1.confidence,
          escalationReason: null,
          latencyMs: s1.latencyMs,
          usage: s1.usage,
          model: s1.model,
        };
        this.recordOutcome(gameId, scenarioSteps, state, question, outcome, autoSubmitted);
        return outcome;
      }

      hooks?.onActivityChange?.('planning_l2');
      const outcome = await this.decideChoiceWithL2(gameId, state, question, escalationReason ?? 'l1_invalid_choice', s1, version);
      this.recordOutcome(gameId, scenarioSteps, state, question, outcome, autoSubmitted);
      return outcome;
    }

    // System 1 disabled -> direct L2
    hooks?.onActivityChange?.('planning_l2');
    const outcome = await this.decideChoiceWithL2(gameId, state, question, 'system1_disabled', undefined, version);
    this.recordOutcome(gameId, scenarioSteps, state, question, outcome, autoSubmitted);
    return outcome;
  }

  private choiceCoachAdvice(state: SerializedGameState, question: FormattedChoiceQuestion): string {
    return this.config.coachRulesEnabled ? formatCoachHints(state.coachHints, question) : '';
  }

  private checkDirectL2Escalation(
    state: SerializedGameState,
    question: FormattedChoiceQuestion,
  ): string | null {
    if (!this.system1.isEnabled) return 'system1_disabled';
    if (question.category === 'mulligan') return 'opening_mulligan_planning';
    if (question.category === 'story_read' && question.options.length > 1) return 'scenario_branch_decision';
    if (question.category === 'encounter_choice') return 'encounter_treachery_choice';

    if (state.isCrisis && (question.category === 'damage_horror' ||
        question.category === 'action_turn' && state.crisisReasons.some((reason) => reason.startsWith('Lethal enemy-phase')))) {
      return `crisis_state(${state.crisisReasons.slice(0, 2).join('; ')})`;
    }

    // Routine micro-decisions eligible for L1:
    // fast_window, reaction_window, skill_commit, damage_horror, mid-turn action_turn, general
    return null;
  }

  private routineConfidenceThreshold(state: SerializedGameState, question: FormattedChoiceQuestion): number | undefined {
    if (state.isCrisis) return;
    if (question.category === 'action_turn' && !state.isStartOfAiTurn) return 0.67;
    if (question.category === 'fast_window' || question.category === 'reaction_window') return 0.62;
    if (question.category === 'general' && question.options.every((o) => o.labelEn.startsWith('Discard / Mulligan '))) return 0.62;
    if (question.category === 'skill_commit' && (state.skillTestWinRate ?? 0) >= 0.75 &&
        question.options.every((o) => ['commit', 'start_test', 'uncommit', 'pass'].includes(o.kind))) return 0.67;
  }

  private checkSystem1Escalation(s1: SystemOneResult, routineThreshold?: number): string | null {
    const configured = this.config.system1.confidenceThreshold;
    const threshold = s1.riskScore < 1.5 ? Math.min(configured, routineThreshold ?? configured) : configured;
    if (s1.confidence < threshold) {
      return `l1_low_confidence(${s1.confidence.toFixed(2)}<${threshold})`;
    }
    if (s1.escalateProbability >= this.config.system1.escalateNoulThreshold) {
      return `l1_noul_escalate(${s1.escalateProbability.toFixed(2)}>=${this.config.system1.escalateNoulThreshold})`;
    }
    if (s1.riskScore >= 2.8) {
      return `l1_high_risk_score(${s1.riskScore.toFixed(2)})`;
    }
    return null;
  }

  private engine?: (question: FormattedQuestion) => EngineAdvice | null;
  private partnerKind: PartnerKind = 'ai';

  /**
   * Hybrid escalation: the deterministic engine already ranked the options; L2 sees that ranking as
   * reference and decides. Any L2 failure falls back to the engine's top pick.
   */
  async escalate(
    gameId: string,
    scenarioSteps: number,
    state: SerializedGameState,
    question: FormattedChoiceQuestion,
    reason: string,
    engine: (question: FormattedQuestion) => EngineAdvice | null,
    partnerKind: PartnerKind = 'ai',
  ): Promise<BrainDecisionOutcome> {
    this.engine = engine;
    this.partnerKind = partnerKind;
    question = this.enforceHumanOrders(gameId, question);
    const version = JSON.stringify([scenarioSteps, state.assessment?.key]);
    this.roundMemory.observeBoard(gameId, version);
    const outcome = await this.decideChoiceWithL2(gameId, state, question, reason, undefined, version, engine(question)?.notesEn);
    this.recordOutcome(gameId, scenarioSteps, state, question, outcome, true);
    return outcome;
  }

  /** Active human orders (English, rigid) for this game. */
  humanDirectives(gameId: string) {
    return this.memoryStore.humanDirectives(gameId);
  }

  /** Hard constraint: options a live human prohibition forbids are removed before any tier decides. */
  private enforceHumanOrders(gameId: string, question: FormattedChoiceQuestion) {
    const { question: allowed, removed } = applyHumanProhibitions(question, this.memoryStore.humanDirectives(gameId));
    if (removed.length) console.log(`[DecisionRouter] Human order removed ${removed.length} option(s): ${removed.map((o) => o.labelEn.slice(0, 50)).join(' | ')}`);
    return allowed;
  }

  private safestFallback(question: FormattedChoiceQuestion, hint?: SystemOneResult) {
    const advice = this.engine?.(question);
    const engineOpt = advice?.answerIndex != null ? question.options.find((o) => o.answerIndex === advice.answerIndex) : undefined;
    if (engineOpt) return engineOpt;
    const actionable = question.options.some((o) => o.kind !== 'end_turn' && !o.lethalOpportunityAttack && !o.earlyResign);
    const candidates = question.options.map((option, i) => ({
      option,
      risk: (option.lethalOpportunityAttack ? 8 : option.opportunityAttack ? 2 : 0) +
        (option.earlyResign ? 4 : 0) + (option.highConsequence ? 6 : 0) +
        // Ending the turn forfeits every remaining action; never treat it as the "safe" default.
        (option.kind === 'end_turn' && actionable ? 5 : 0),
      probability: hint?.probabilities[`opt_${i}`] ?? (hint?.chosenAnswerIndex === option.answerIndex ? hint.topProbability : 0),
      confirmation: ['pass', 'apply_results', 'start_test'].includes(option.kind) ? 1 : 0,
    })).sort((a, b) => a.risk - b.risk || b.probability - a.probability || b.confirmation - a.confirmation);
    if (!candidates.length) throw new Error(`No legal choice for ${question.rawTag}`);
    return candidates[0].option;
  }

  private async decideChoiceWithL2(
    gameId: string,
    state: SerializedGameState,
    question: FormattedChoiceQuestion,
    escalationReason: string,
    s1Hint?: SystemOneResult,
    version?: string,
    engineNotesEn?: string,
  ): Promise<BrainDecisionOutcome> {
    if (!this.system2.isConfigured) {
      const fallbackOpt = this.safestFallback(question, s1Hint);
      return {
        tier: 'L2',
        answerPayload: question.buildAnswer(fallbackOpt.answerIndex),
        selectedLabelZh: fallbackOpt.labelZh,
        reasoningZh: `未配置 System 2，采用引擎兜底选项「${fallbackOpt.labelZh}」。`,
        reasonEn: 'System 2 not configured; engine fallback.',
        confidence: null,
        escalationReason,
        latencyMs: 0,
        usage: null,
        model: 'fallback-no-s2',
      };
    }

    const keywordSection = formatKeywordGlossaryEn(state.detectedKeywords);
    const memorySection = this.promptMemory(gameId, state, false);
    const macro = escalationReason === 'shared_round_plan' ? state.assessment : undefined;
    const optionLines = [...question.options]
      .sort((a, b) => Number(Boolean(a.highConsequence || a.lethalOpportunityAttack)) - Number(Boolean(b.highConsequence || b.lethalOpportunityAttack)))
      .map(
        (o) =>
          `[${o.answerIndex}] ${o.labelEn}${o.detailEn ? ` | Rules: ${o.detailEn}` : ''}`,
      )
      .join('\n');

    const systemPrompt = [
      PERMANENT_TACTICAL_GUIDE_EN,
      `## Output Rules
- Reason in English about Arkham Horror LCG rules, chaos bag math, Attacks of Opportunity, action economy, and partner agreements.
- Output STRICT valid JSON only:
{"choice_index": <exact integer index in brackets from Legal Options>, "reason_en": "<one short English sentence>"}`,
      this.partnerKind === 'human' ? `## Table
${HUMAN_PARTNER_BOUNDARY_EN}` : '',
      macro ? `Include a "round_claims" JSON object with "situationBrief" (one sentence), "priorities" (3 short strings: P1 the result and cost, P2 who acts and how the other can actually help, P3 failure contingency), and "resignPolicy" ("DO_NOT_RESIGN" by default, "RESIGN_IF_LETHAL" for unavoidable defeat, "SAFE_RESIGN_OK" only for a verified terminal deadline and no better result). These are proposed plans, not changes to the board. Choose the current legal answer (turn order or a first action) in the SAME reply. Never include private hand/deck information in the shared claims.` : '',
    ]
      .filter(Boolean)
      .join('\n\n');

    const userPrompt = [
      state.summaryEn,
      question.category === 'mulligan' ? state.ownDeckForOpening : '',
      keywordSection,
      this.choiceCoachAdvice(state, question),
      macro ? `## Shared observed facts (current public board)\n${macro.facts}` : '',
      this.roundPriority(gameId, state),
      memorySection ? `## Tactical Memory\n${memorySection}` : '',
      question.sourceCardEn ? `## Question Source Card\n${question.sourceCardEn}` : '',
      `## Current Decision Prompt\nCategory: ${question.category} | Prompt: ${question.promptEn}`,
      s1Hint
        ? `## System 1 Preliminary Signal (escalated because: ${escalationReason})\nSystem 1 leaned toward index ${s1Hint.chosenAnswerIndex} (confidence ${s1Hint.confidence.toFixed(2)}, risk ${s1Hint.riskScore.toFixed(1)}/4). Re-evaluate independently.`
        : '',
      engineNotesEn ? `## Deterministic Engine Analysis (reference only; escalated because: ${escalationReason})\n${engineNotesEn}` : '',
      formatDirectiveBlock(this.memoryStore.humanDirectives(gameId)),
      `## Legal Options (choose one exact bracketed integer)\n${optionLines}`,
    ]
      .filter(Boolean)
      .join('\n\n');

    let chosenOpt = this.safestFallback(question, s1Hint);
    let reasonEn = 'L2 tactical decision.';
    let res: Awaited<ReturnType<System2Client['complete']>> | undefined;
    try {
      res = await this.system2.complete(
        [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
        { jsonMode: true, purpose: macro ? 'macro' : 'tactical' },
      );
      const parsed = extractJsonObject<{
        choice_index?: number;
        reason_en?: string;
        round_claims?: Partial<RoundPriorityStack>;
      }>(res.text);

      const choice = question.options.find((o) => o.answerIndex === parsed.choice_index);
      if (!choice) throw new Error('System 2 did not choose a legal index');
      chosenOpt = choice;
      if (typeof parsed.reason_en === 'string' && parsed.reason_en.trim()) reasonEn = parsed.reason_en.trim().slice(0, 300);
      if (macro && version && this.roundMemory.isCurrentBoard(gameId, version)) {
        const claims = parsed.round_claims;
        const attempt = this.roundMemory.getOrCreate(gameId).roundAssessment;
        if (attempt?.key === macro.key && typeof claims?.situationBrief === 'string' &&
            Array.isArray(claims.priorities) && claims.priorities.length === 3 &&
            claims.priorities.every((goal) => typeof goal === 'string' && goal.trim()) &&
            (claims.resignPolicy === 'DO_NOT_RESIGN' || claims.resignPolicy === 'RESIGN_IF_LETHAL' || claims.resignPolicy === 'SAFE_RESIGN_OK')) {
          const [p1, p2, p3] = claims.priorities;
          this.roundMemory.setRoundAssessment(gameId, { ...attempt, priority: {
            situationBrief: claims.situationBrief.trim().slice(0, 200),
            priorities: [p1.trim().slice(0, 140), p2.trim().slice(0, 140), p3.trim().slice(0, 140)],
            resignPolicy: claims.resignPolicy,
          } });
        } else {
          console.warn('[DecisionRouter] Missing or invalid shared round claims; action still usable');
        }
      }
    } catch (err) {
      reasonEn = `L2 failed (${err instanceof Error ? err.message.slice(0, 80) : 'error'}); engine fallback.`;
    }

    return {
      tier: 'L2',
      answerPayload: question.buildAnswer(chosenOpt.answerIndex),
      selectedLabelZh: chosenOpt.labelZh,
      reasoningZh: `L2 决策：选择「${chosenOpt.labelZh}」。`,
      reasonEn,
      confidence: s1Hint?.confidence ?? null,
      escalationReason,
      latencyMs: (res?.latencyMs ?? 0) + (s1Hint?.latencyMs ?? 0),
      usage: combineUsage(s1Hint?.usage ?? null, res?.usage ?? null),
      model: res?.model ?? 'engine-fallback',
    };
  }

  private async decideAmountsWithL2(
    gameId: string,
    state: SerializedGameState,
    question: FormattedAmountsQuestion,
    escalationReason: string,
  ): Promise<BrainDecisionOutcome> {
    const fallback = computeValidAmountsFallback(question.slots, question.target);
    if (!this.system2.isConfigured) {
      if (!fallback) {
        throw new Error(`No valid fallback allocation for ${question.rawTag}`);
      }
      return {
        tier: 'L2',
        answerPayload: question.buildAnswer(fallback),
        selectedLabelZh: '按默认合法分配确认',
        reasoningZh: '未配置 System 2，使用合法最小分配。',
        confidence: null,
        escalationReason,
        latencyMs: 0,
        usage: null,
        model: 'fallback-no-s2',
      };
    }

    const slotLines = question.slots
      .map(
        (s) =>
          `- choiceId="${s.choiceId}" | ${s.labelEn} (min=${s.minBound}, max=${s.maxBound})`,
      )
      .join('\n');

    const res = await this.system2.complete(
      [
        {
          role: 'system',
          content: `${PERMANENT_TACTICAL_GUIDE_EN}\n\nRead the named payment type before choosing an amount. Weapon uses/charges/ammo come from the asset, not the investigator's resources. For an optional damage/accuracy boost, pay the weapon use against 2+ HP if it saves a likely attack or prevents dangerous Retaliate; skip against a safe 1-HP target already within unboosted lethal range. If target selection comes next, plan for the plausible intended enemy without claiming it is selected. Never count damage before the attack resolves. Other costs follow their printed effects. Output strict JSON with exact integer allocations obeying every slot's [min, max] and the total constraint:\n{"amounts": {"<choiceId>": <int>, ...}, "reason_en": "<one short English sentence>"}`,
        },
        {
          role: 'user',
          content: `${state.summaryEn}\n${this.roundPriority(gameId, state)}\n\n## Amount Allocation Prompt\n${question.promptEn}\nConstraint: ${question.targetDescEn}\nSlots:\n${slotLines}`,
        },
      ],
      { jsonMode: true, maxTokens: 600, purpose: 'tactical' },
    );

    let chosenAmounts = fallback;
    let reasonEn = 'L2 amount allocation.';
    try {
      const parsed = extractJsonObject<{
        amounts?: Record<string, number>;
        reason_en?: string;
      }>(res.text);
      if (parsed.amounts) {
        const validated = validateAmountsSelection(question.slots, question.target, parsed.amounts);
        if (validated) chosenAmounts = validated;
      }
      if (parsed.reason_en?.trim()) reasonEn = parsed.reason_en.trim().slice(0, 300);
    } catch {
      // keep fallback
    }

    if (!chosenAmounts) {
      throw new Error(`Could not produce a valid allocation for ${question.rawTag}`);
    }

    const summaryStr = question.slots
      .map((s) => `${s.labelZh}:${chosenAmounts![s.choiceId]}`)
      .join('，');

    return {
      tier: 'L2',
      answerPayload: question.buildAnswer(chosenAmounts),
      selectedLabelZh: `分配（${summaryStr}）`,
      reasoningZh: `L2 数量分配（${summaryStr}）。`,
      reasonEn,
      confidence: null,
      escalationReason,
      latencyMs: res.latencyMs,
      usage: res.usage,
      model: res.model,
    };
  }

  /**
   * Natural-language Chinese tactical chat & coordination handler.
   * Updates TacticalMemory with any agreed directive/division of labor.
   */
  async handleUserChat(
    gameId: string,
    userMessage: string,
    state: SerializedGameState | null,
  ): Promise<ChatTurnResult> {
    this.memoryStore.appendChat(gameId, 'user', userMessage);

    if (!this.system2.isConfigured) {
      const replyZh = '收到你的指令！目前未配置 System 2 模型密钥，已先记下你的战术安排，配置完成后即可深度讨论。';
      this.memoryStore.addAgreement(gameId, userMessage.slice(0, 80), userMessage);
      this.memoryStore.appendChat(gameId, 'assistant', replyZh, { tier: 'L2' });
      return {
        replyZh,
        agreementAdded: userMessage.slice(0, 80),
        updatedTurnPlan: null,
        inGameCalloutZh: null,
        latencyMs: 0,
        usage: null,
      };
    }

    const memorySection = this.memoryStore.formatForPrompt(gameId, false, undefined, true, undefined, true);
    const keywordSection = state ? formatKeywordGlossaryEn(state.detectedKeywords) : '';

    const systemPrompt = [
      PERMANENT_TACTICAL_GUIDE_EN,
      `## Role & Output Rules
You are the human player's cooperative AI teammate in Arkham Horror: The Card Game.
- Reply to the human in natural, concise Chinese, referring to cards by the Chinese UI names in the Card Name Glossary.
- Everything stored for later decisions stays in English: if the human gives a tactical directive, coordination plan, or division of labor, extract it as one concise English agreement.
- Keep the human's command force verbatim: write orders as "MUST ..." and prohibitions as "DO NOT ...". Never soften them with "should", "try to", "if feasible", "if the situation permits" or similar hedges.
- If the human explicitly asks you to advance the act / spend clues on the scenario, the agreement must say so explicitly (e.g. "Rex MUST spend clues to advance the act").
- If the new message changes direction, list the numbers of the existing agreements it replaces or contradicts in "supersedes" (see the numbered active agreements in Existing Tactical Memory).
- Return STRICT JSON only:
{
  "reply_zh": "<natural, concise Chinese tactical reply (2-4 sentences) addressing their message with concrete board facts>",
  "agreement_en": "<1 concise rigid English order using MUST / DO NOT if the user gave a directive or agreed plan; otherwise null>",
  "supersedes": [<numbers of existing agreements this replaces or contradicts; [] if none>],
  "updated_turn_plan_en": "<if your upcoming turn plan should change based on this discussion, a concise English plan; otherwise null>",
  "in_game_callout_zh": "<optional short <=50 char Chinese summary to mirror into the Arkham game log; otherwise null>"
}`,
    ]
      .filter(Boolean)
      .join('\n\n');

    const userPrompt = [
      state ? state.summaryEn : '## Game State\nGame is currently in lobby / setup phase.',
      state?.glossaryLines.length ? `## Card Name Glossary (for the Chinese reply only)\n${state.glossaryLines.join(' | ')}` : '',
      keywordSection,
      memorySection ? `## Existing Tactical Memory\n${memorySection}` : '',
      `## Human Partner's Message (Chinese)\n${userMessage}`,
    ]
      .filter(Boolean)
      .join('\n\n');

    const res = await this.system2.complete(
      [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
      { jsonMode: true, maxTokens: 900 },
    );

    let replyZh = '收到！我会按这个思路配合你的行动。';
    let agreementAdded: string | null = null;
    let updatedTurnPlan: string | null = null;
    let inGameCalloutZh: string | null = null;

    try {
      const parsed = extractJsonObject<{
        reply_zh?: string;
        agreement_en?: string | null;
        supersedes?: unknown;
        updated_turn_plan_en?: string | null;
        in_game_callout_zh?: string | null;
      }>(res.text);
      if (parsed.reply_zh?.trim()) replyZh = parsed.reply_zh.trim();
      if (Array.isArray(parsed.supersedes)) {
        this.memoryStore.supersedeAgreements(gameId, parsed.supersedes.filter((n): n is number => Number.isInteger(n)));
      }
      if (parsed.agreement_en && parsed.agreement_en.trim()) {
        agreementAdded = rigidDirective(parsed.agreement_en.trim());
        this.memoryStore.addAgreement(gameId, agreementAdded, userMessage);
      }
      if (parsed.updated_turn_plan_en && parsed.updated_turn_plan_en.trim()) {
        updatedTurnPlan = parsed.updated_turn_plan_en.trim();
        this.memoryStore.setActiveTurnPlan(gameId, updatedTurnPlan, state?.roundHint ?? 1);
      }
      if (parsed.in_game_callout_zh && parsed.in_game_callout_zh.trim()) {
        inGameCalloutZh = parsed.in_game_callout_zh.trim();
      }
    } catch {
      if (res.text.trim()) replyZh = res.text.trim().slice(0, 400);
    }

    this.memoryStore.appendChat(gameId, 'assistant', replyZh, {
      tier: 'L2',
      mirroredToLog: Boolean(inGameCalloutZh),
    });

    return {
      replyZh,
      agreementAdded,
      updatedTurnPlan,
      inGameCalloutZh,
      latencyMs: res.latencyMs,
      usage: res.usage,
    };
  }

  private recordOutcome(
    gameId: string,
    scenarioSteps: number,
    state: SerializedGameState,
    question: FormattedQuestion,
    outcome: BrainDecisionOutcome,
    autoSubmitted: boolean,
  ): void {
    const payload = outcome.answerPayload;
    const chosenOpt =
      question.kind === 'choice' && payload.tag === 'Answer'
        ? question.options.find((o) => o.answerIndex === payload.contents.choice)
        : undefined;
    const meaningful = isMeaningfulAction({
      rawTag: chosenOpt?.rawTag,
      optionKind: chosenOpt?.kind,
      category: question.category,
      labelZh: outcome.selectedLabelZh,
    });
    const mem = this.memoryStore.getOrCreate(gameId);
    if (meaningful || !mem.lastReasoning) {
      this.memoryStore.recordDecisionReasoning(gameId, outcome.reasoningZh, outcome.tier);
    }
    const entry: DecisionLogEntry = {
      timestamp: new Date().toISOString(),
      gameId,
      scenarioSteps,
      phase: state.phaseEn,
      questionTag: question.rawTag,
      questionCategory: question.category,
      optionCount: question.kind === 'choice' ? question.options.length : question.kind === 'amounts' || question.kind === 'payment_amounts' ? question.slots.length : 0,
      tier: outcome.tier,
      selectedSummary: outcome.selectedLabelZh,
      answerPayload: outcome.answerPayload,
      latencyMs: outcome.latencyMs,
      confidence: outcome.confidence,
      escalationReason: outcome.escalationReason,
      reasoning: outcome.reasoningZh,
      reasonEn: outcome.reasonEn,
      usage: outcome.usage,
      model: outcome.model,
      autoSubmitted,
    };
    this.decisionLogger.log(entry);
  }
}

function combineUsage(a: TokenUsage | null, b: TokenUsage | null): TokenUsage | null {
  if (!a && !b) return null;
  return {
    inputTokens: (a?.inputTokens ?? 0) + (b?.inputTokens ?? 0),
    outputTokens: (a?.outputTokens ?? 0) + (b?.outputTokens ?? 0),
  };
}
