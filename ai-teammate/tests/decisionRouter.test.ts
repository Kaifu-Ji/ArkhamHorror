import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { TacticalMemoryStore } from '../src/memory/tacticalMemory.js';
import { DecisionLogger } from '../src/memory/decisionLogger.js';
import { DecisionRouter } from '../src/brain/decisionRouter.js';
import type { SystemOneClient, SystemOneResult } from '../src/brain/systemOneClient.js';
import type { System2Client, System2Response } from '../src/brain/systemTwoClient.js';
import type { SerializedGameState } from '../src/translator/stateSerializer.js';
import type { FormattedChoiceQuestion } from '../src/translator/choiceFormatter.js';

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'arkham-ai-router-'));
}

function mockState(overrides: Partial<SerializedGameState> = {}): SerializedGameState {
  return {
    summaryEn: 'Scenario: The Gathering | Study (书房)',
    compactStateForL1: 'Scenario: The Gathering | AI: Roland at Study',
    glossaryLines: ['Study = 书房', 'Flashlight = 手电筒'],
    detectedKeywords: [],
    coachHints: [],
    scenarioNameEn: 'The Gathering',
    scenarioNameZh: '聚集地',
    aiInvestigatorId: '01001',
    aiInvestigatorCode: '01001',
    aiInvestigatorNameEn: 'Roland Banks',
    aiInvestigatorNameZh: '罗兰·班克斯',
    partnerInvestigatorCode: '01002',
    partnerInvestigatorNameEn: 'Daisy Walker',
    partnerInvestigatorNameZh: '黛西·沃克',
    phaseEn: 'InvestigationPhase',
    phaseZh: '调查阶段',
    isSkillTestActive: false,
    skillTestWinRate: null,
    isCrisis: false,
    crisisReasons: [],
    isStartOfAiTurn: false,
    roundHint: 1,
    ...overrides,
  };
}

function makeChoiceQuestion(
  overrides: Partial<FormattedChoiceQuestion> = {},
): FormattedChoiceQuestion {
  return {
    kind: 'choice',
    rawTag: 'ChooseOne',
    category: 'fast_window',
    promptEn: 'Fast player window',
    promptZh: '快速窗口',
    sourceCardEn: null,
    isPlayerWindow: true,
    isWindow: false,
    selectCount: null,
    options: [
      { answerIndex: 0, labelEn: 'Skip triggers', labelZh: '跳过触发', kind: 'pass', rawTag: 'SkipTriggersButton' },
      { answerIndex: 1, labelEn: '[Fast] Trigger asset', labelZh: '触发支援', kind: 'fast_or_reaction', rawTag: 'AbilityLabel' },
    ],
    buildAnswer: (choice) => ({
      tag: 'Answer',
      contents: { choice, playerId: 'p2', questionVersion: 10 },
    }),
    ...overrides,
  };
}

test('one L2 reply chooses the first action and supplies shared claims to both seats', async () => {
  const dir = makeTempDir();
  try {
    const config = loadConfig();
    config.system1.confidenceThreshold = 0.72;
    const shared = new TacticalMemoryStore(path.join(dir, 'shared'));
    let assessments = 0;
    let l1Notes = '';
    let l2Prompt = '';
    const l1 = {
      isEnabled: true,
      deploymentName: 'decision',
      evaluateChoice: async (params: Parameters<SystemOneClient['evaluateChoice']>[0]): Promise<SystemOneResult> => {
        l1Notes = params.tacticalMemoryCompact;
        return { chosenAnswerIndex: 0, chosenOptionKey: 'opt_0', confidence: 0.68, riskScore: 0.5,
          topProbability: 0.68, probabilities: {}, escalateProbability: 0, usage: null, model: 'decision', latencyMs: 1 };
      },
    };
    const l2: System2Client = {
      provider: 'azure-foundry', modelName: 'terra', isConfigured: true,
      complete: async (messages, options) => {
        const prompt = messages.find((m) => m.role === 'user')?.content ?? '';
        if (options?.purpose === 'macro') assessments++;
        l2Prompt = prompt;
        return { provider: 'azure-foundry', model: 'terra', latencyMs: 1, usage: null, text: JSON.stringify({
          choice_index: 0, round_claims: { situationBrief: `Public board ${assessments}`,
            priorities: ['Search', 'Guard', 'Prepare'], resignPolicy: 'DO_NOT_RESIGN' },
        }) };
      },
    };
    const router = (seat: string) => {
      const store = new TacticalMemoryStore(path.join(dir, seat));
      store.setDeckPlaybook('g1', 'Private deck guide');
      return new DecisionRouter(config, l1, l2, store, new DecisionLogger(path.join(dir, seat)), shared);
    };
    const [first, second] = [router('first'), router('second')];
    const board = (key = 'r1', boardKey = 'Act 1', investigation = true, roundHint = 1) => mockState({
      roundHint,
      assessment: { key, boardKey, facts: 'Live Enemies in Play: NONE', investigation },
    });
    const q = makeChoiceQuestion();
    assert.equal((await first.decide('g1', 1, board('start', 'Act 1', false), q, true)).tier, 'L1');
    assert.equal(assessments, 0);
    assert.equal((await first.decide('g1', 2, board(), { ...q, options: [q.options[0]] }, true)).tier, 'L0');
    assert.equal(assessments, 0, 'a one-option confirmation must not wait for a round assessment');
    const action = { ...q, category: 'action_turn' as const };
    assert.equal((await first.decide('g1', 2, board(), action, true)).escalationReason, 'shared_round_plan');
    assert.match(l2Prompt, /Observed|Shared observed facts/);
    assert.match(l2Prompt, /Legal Options/);
    assert.equal((await second.decide('g1', 3, board(), q, true)).tier, 'L1');
    assert.equal(assessments, 1);
    assert.match(l1Notes, /Public board 1[\s\S]*P1: Search/);
    await second.decide('g1', 4, board('r2', 'Act 1', false), q, true);
    assert.equal(assessments, 1);
    assert.doesNotMatch(l1Notes, /Public board 1/);
    assert.equal((await second.decide('g1', 5, board('r2', 'Act 1', true, 2), action, true)).tier, 'L2');
    assert.equal(assessments, 2);
    assert.equal((await second.decide('g1', 6, board('r2-advanced', 'Act 2', true, 2), action, true)).tier, 'L2');
    assert.equal(assessments, 3, 'a real act/agenda change invalidates the plan');
    await second.decide('g1', 7, board('r2', 'Act 1', true, 2), action, true);
    assert.equal(assessments, 3, 'revisiting a board in the same round does not call twice');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an L2 response cannot publish stale shared claims after a newer decision is observed', async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const memory = new TacticalMemoryStore(dir);
  const { promise, resolve } = Promise.withResolvers<System2Response>();
  const router = new DecisionRouter(loadConfig(), { isEnabled: false, deploymentName: '' }, {
    provider: 'azure-foundry', modelName: 'terra', isConfigured: true, complete: () => promise,
  }, memory, new DecisionLogger(dir));
  const state = mockState({ assessment: { key: 'one', boardKey: 'board', facts: 'observed', investigation: true } });
  const question = makeChoiceQuestion({ category: 'action_turn' });
  const pending = router.decide('g1', 1, state, question, true);
  await router.decide('g1', 2, state, { ...question, options: [question.options[0]] }, true);
  resolve({ model: 'terra', provider: 'azure-foundry', latencyMs: 0, usage: null, text: JSON.stringify({
    choice_index: 0, turn_plan_zh: 'stale turn', round_claims: {
      situationBrief: 'stale board', priorities: ['Search', 'Guard', 'Prepare'], resignPolicy: 'DO_NOT_RESIGN',
    },
  }) });
  await pending;
  assert.equal(memory.formatRoundPriority('g1', 'one'), '');
  assert.equal(memory.getOrCreate('g1').activeTurnPlan, '');
});

test('empty or invalid L2 replies avoid the first hazardous action and follow a safe L1 ranking', async () => {
  const dir = makeTempDir();
  try {
    const cfg = loadConfig();
    cfg.system1.confidenceThreshold = 0.72;
    const memory = new TacticalMemoryStore(dir);
    memory.setDeckPlaybook('g1', 'Keep safe');
    let text = '';
    const s2: System2Client = {
      provider: 'deepseek', modelName: 'deepseek-flash', isConfigured: true,
      complete: async () => ({ text, latencyMs: 1, usage: null, model: 'deepseek-flash', provider: 'deepseek' }),
    };
    const logger = new DecisionLogger(dir);
    const l1 = {
      isEnabled: true, deploymentName: 'decision',
      evaluateChoice: async (): Promise<SystemOneResult> => ({
        chosenAnswerIndex: 2, chosenOptionKey: 'opt_0', confidence: 0.55, riskScore: 0.5,
        topProbability: 0.55, probabilities: { opt_0: 0.55, opt_1: 0.1, opt_2: 0.35 },
        escalateProbability: 0, usage: null, model: 'decision', latencyMs: 1,
      }),
    };
    const q = makeChoiceQuestion({ category: 'action_turn', options: [
      { answerIndex: 2, labelEn: 'Resource (AoO)', labelZh: '资源', kind: 'action', rawTag: 'Label', opportunityAttack: true },
      { answerIndex: 5, labelEn: 'Evade', labelZh: '闪避', kind: 'action', rawTag: 'EvadeLabel' },
      { answerIndex: 9, labelEn: 'Fight', labelZh: '攻击', kind: 'action', rawTag: 'FightLabel' },
      { answerIndex: 10, labelEn: 'Resign early', labelZh: '撤退', kind: 'action', rawTag: 'AbilityLabel', earlyResign: true },
    ] });
    const withoutL1 = new DecisionRouter(cfg, { isEnabled: false, deploymentName: '' }, s2, memory, logger);
    const a = await withoutL1.decide('g1', 1, mockState(), q, true);
    assert.equal(a.selectedLabelZh, '闪避');
    assert.match(a.reasonEn ?? '', /engine fallback/);
    text = '{"choice_index":100,"reason_en":"not a legal choice"}';
    const withL1 = new DecisionRouter(cfg, l1, s2, memory, logger);
    const b = await withL1.decide('g1', 2, mockState(), q, true);
    assert.equal(b.selectedLabelZh, '攻击');
    assert.match(b.reasonEn ?? '', /engine fallback/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('skill windows hide uncommit and no-gain event choices from both tiers, but preserve skill rewards', async () => {
  const dir = makeTempDir();
  try {
    const cfg = loadConfig();
    cfg.system1.confidenceThreshold = 0.72;
    const mem = new TacticalMemoryStore(dir);
    mem.setDeckPlaybook('g1', 'Keep clue events');
    let l1Choices: number[] = [];
    let l2Prompt = '';
    const router = new DecisionRouter(cfg, {
      isEnabled: true, deploymentName: 'decision',
      evaluateChoice: async (params): Promise<SystemOneResult> => {
        l1Choices = params.options.map((o) => o.answerIndex);
        return { chosenAnswerIndex: 6, chosenOptionKey: 'opt_0', confidence: 0.1, riskScore: 0.5,
          topProbability: 0.1, probabilities: {}, escalateProbability: 0, usage: null, model: 'decision', latencyMs: 1 };
      },
    }, {
      isConfigured: true, provider: 'azure-foundry', modelName: 'terra',
      complete: async (messages) => {
        l2Prompt = messages.find((m) => m.role === 'user')?.content ?? '';
        return { text: '{"choice_index":6}', latencyMs: 1, usage: null, model: 'terra', provider: 'azure-foundry' };
      },
    }, mem, new DecisionLogger(dir));
    const q = makeChoiceQuestion({ category: 'skill_commit', options: [
      { answerIndex: 2, labelEn: 'Commit Scene of the Crime', labelZh: '犯罪现场', rawTag: 'TargetLabel', kind: 'commit', noBenefitCommit: true },
      { answerIndex: 4, labelEn: 'Uncommit Overpower', labelZh: '压制', rawTag: 'TargetLabel', kind: 'uncommit' },
      { answerIndex: 6, labelEn: 'Commit Vicious Blow', labelZh: '致命打击', rawTag: 'TargetLabel', kind: 'commit' },
      { answerIndex: 8, labelEn: 'Start test', labelZh: '开始检定', rawTag: 'StartSkillTestButton', kind: 'start_test' },
    ] });
    const state = mockState({ skillTestWinRate: 0.9375, isSkillTestActive: true });
    const choice = await router.decide('g1', 1, state, q, true);
    assert.deepEqual(l1Choices, [6, 8]);
    assert.doesNotMatch(l2Prompt, /Uncommit Overpower|Commit Scene of the Crime/);
    assert.match(l2Prompt, /\[6\] Commit Vicious Blow/);
    assert.equal(choice.selectedLabelZh, '致命打击');
    const noGain = await router.decide('g1', 2, state, { ...q, options: q.options.filter((o) => o.answerIndex !== 6) }, true);
    assert.equal(noGain.tier, 'L0');
    assert.equal(noGain.selectedLabelZh, '开始检定');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('DecisionRouter uses L0 (0ms) for single-option and empty fast windows without calling L1/L2', async () => {
  const dir = makeTempDir();
  try {
    const cfg = loadConfig();
    const mem = new TacticalMemoryStore(dir);
    mem.setDeckPlaybook('g1', '罗兰打怪，黛西拿线索');
    const logger = new DecisionLogger(dir);

    let s1Calls = 0;
    let s2Calls = 0;
    const mockS1 = {
      isEnabled: true,
      deploymentName: 'mock-s1',
      evaluateChoice: async () => {
        s1Calls++;
        throw new Error('should not call s1');
      },
    } as unknown as SystemOneClient;
    const mockS2: System2Client = {
      provider: 'azure-foundry',
      modelName: 'mock-s2',
      isConfigured: true,
      complete: async () => {
        s2Calls++;
        throw new Error('should not call s2');
      },
    };

    const router = new DecisionRouter(cfg, mockS1, mockS2, mem, logger);
    const q = makeChoiceQuestion({
      options: [
        { answerIndex: 0, labelEn: 'Skip triggers', labelZh: '跳过触发', kind: 'pass', rawTag: 'SkipTriggersButton' },
      ],
    });

    const out = await router.decide('g1', 10, mockState(), q, true);
    assert.equal(out.tier, 'L0');
    assert.equal(s1Calls, 0);
    assert.equal(s2Calls, 0);
    assert.deepEqual(out.answerPayload, {
      tag: 'Answer',
      contents: { choice: 0, playerId: 'p2', questionVersion: 10 },
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('edited preset guidance reaches opening and mulligan user prompts and persists separately', async () => {
  const dir = makeTempDir();
  try {
    const cfg = loadConfig();
    const memory = new TacticalMemoryStore(dir);
    const guide = 'Mulligan: find Enchanted Blade.\nSequencing: use Scene first.';
    const completions: string[][] = [];
    const system2: System2Client = {
      provider: 'azure-foundry', modelName: 'mock-s2', isConfigured: true,
      complete: async (messages) => {
        completions.push(messages.map((message) => message.content));
        return {
          text: completions.length === 1 ? '{"deck_playbook_en":"Find a weapon"}' : '{"choice_index":1}',
          usage: null, model: 'mock-s2', latencyMs: 1,
        };
      },
    };
    const router = new DecisionRouter(cfg, { isEnabled: false, deploymentName: '' }, system2, memory, new DecisionLogger(dir));
    const decision = await router.decide('guide-game', 10, mockState({ pilotingGuideEn: guide }),
      makeChoiceQuestion({ category: 'mulligan' }), true);
    assert.equal(decision.tier, 'L2');
    assert.equal(completions.length, 2);
    for (const [system, user] of completions) {
      assert.ok(user.includes(guide));
      assert.ok(!system.includes(guide));
    }
    const reloaded = new TacticalMemoryStore(dir);
    assert.equal(reloaded.getOrCreate('guide-game').deckPlaybook, 'Find a weapon');
    assert.ok(reloaded.formatForPrompt('guide-game', true).includes('Scene first.'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('DecisionRouter accepts high-confidence L1 and escalates low-confidence L1 to L2', async () => {
  const dir = makeTempDir();
  try {
    const cfg = loadConfig();
    cfg.system1.confidenceThreshold = 0.72;
    cfg.system1.escalateNoulThreshold = 0.65;
    cfg.coachRulesEnabled = true;
    const mem = new TacticalMemoryStore(dir);
    mem.setDeckPlaybook('g1', '罗兰打怪，黛西拿线索');
    const logger = new DecisionLogger(dir);

    let nextS1: SystemOneResult = {
      chosenAnswerIndex: 0,
      chosenOptionKey: 'opt_0',
      confidence: 0.94,
      topProbability: 0.95,
      probabilities: { opt_0: 0.95, opt_1: 0.05 },
      riskScore: 0.6,
      escalateProbability: 0.12,
      latencyMs: 210,
      usage: { inputTokens: 150, outputTokens: 3 },
      model: 'microsoft-decision-1.1',
    };

    let s2Calls = 0;
    let l1Prompt = '';
    let l2Prompt = '';
    let l2SystemPrompt = '';
    const mockS1 = {
      isEnabled: true,
      deploymentName: 'arkham-decision-1-1',
      evaluateChoice: async (params: Parameters<SystemOneClient['evaluateChoice']>[0]) => {
        l1Prompt = params.compactStateEn;
        return nextS1;
      },
    } as unknown as SystemOneClient;

    const mockS2: System2Client = {
      provider: 'azure-foundry',
      modelName: 'arkham-gpt-6-1-terra',
      isConfigured: true,
      complete: async (messages): Promise<System2Response> => {
        s2Calls++;
        l2Prompt = messages.find((message) => message.role === 'user')?.content ?? '';
        l2SystemPrompt = messages.find((message) => message.role === 'system')?.content ?? '';
        return {
          text: JSON.stringify({
            choice_index: 1,
            reasoning_zh: '经深度评估，在书房触发支援收益更高。',
            turn_plan_zh: '1. 触发支援 2. 调查书房 3. 移动走廊',
            chat_callout_zh: '',
          }),
          latencyMs: 900,
          usage: { inputTokens: 600, outputTokens: 60 },
          model: 'arkham-gpt-6-1-terra',
          provider: 'azure-foundry',
        };
      },
    };

    const router = new DecisionRouter(cfg, mockS1, mockS2, mem, logger);
    const q = makeChoiceQuestion({ category: 'action_turn' });
    const state = mockState({
      coachHints: [{ id: 'low-sanity', categories: ['action_turn'], text: 'Roland Banks has 2 sanity left.' }],
    });

    // 1. High confidence -> stays on L1
    const r1 = await router.decide('g1', 10, state, q, true);
    assert.equal(r1.tier, 'L1');
    assert.equal(s2Calls, 0);
    assert.equal(r1.escalationReason, null);
    assert.match(l1Prompt, /Contextual Coach Advice.*\n- Roland Banks has 2 sanity left/);

    // 2. Low confidence -> automatically escalates to L2!
    nextS1 = { ...nextS1, confidence: 0.51, topProbability: 0.55 };
    const r2 = await router.decide('g1', 11, state, q, true);
    assert.equal(r2.tier, 'L2');
    assert.equal(s2Calls, 1);
    assert.match(r2.escalationReason ?? '', /l1_low_confidence/);
    assert.match(l2Prompt, /Contextual Coach Advice.*\n- Roland Banks has 2 sanity left/);
    const staticPrefix = l2SystemPrompt;
    assert.deepEqual(r2.answerPayload, {
      tag: 'Answer',
      contents: { choice: 1, playerId: 'p2', questionVersion: 10 },
    });

    // Verify stats recorded accurately
    const stats = logger.getStats('g1');
    assert.equal(stats.totalDecisions, 2);
    assert.equal(stats.byTier.L1, 1);
    assert.equal(stats.byTier.L2, 1);
    assert.equal(stats.escalations, 1);

    await router.decide('g1', 12, {
      ...state, detectedKeywords: [{ id: 'hunter', name: 'Hunter', patterns: [], ruleEn: 'Hunter moves in the enemy phase.' }],
    }, makeChoiceQuestion(), true);
    assert.equal(l1Prompt, state.compactStateForL1, 'unrelated window omits coach advice');
    assert.doesNotMatch(l2Prompt, /Contextual Coach Advice/);
    assert.equal(l2SystemPrompt, staticPrefix);
    assert.match(l2Prompt, /Hunter moves in the enemy phase/);

    cfg.coachRulesEnabled = false;
    await router.decide('g1', 13, state, q, true);
    assert.equal(l1Prompt, state.compactStateForL1, 'disabled coach leaves the L1 prompt unchanged');
    assert.doesNotMatch(l2Prompt, /Contextual Coach Advice/);

    nextS1 = { ...nextS1, confidence: 0.94 };
    const crisis = { ...state, isCrisis: true, crisisReasons: ['Roland Banks low vitals'] };
    const routine = await router.decide('g1', 14, crisis, makeChoiceQuestion(), true);
    assert.equal(routine.tier, 'L1', 'low vitals do not bypass L1 for all routine prompts');
    assert.equal((await router.decide('g1', 15, crisis, q, true)).tier, 'L1', 'low vitals alone allow a routine action');
    const highStakes = await router.decide('g1', 15, {
      ...crisis, crisisReasons: ['Lethal enemy-phase pressure if unchanged'],
    }, q, true);
    assert.match(highStakes.escalationReason ?? '', /^crisis_state/);

    nextS1 = { ...nextS1, confidence: 0.65 };
    const manyOptions = makeChoiceQuestion({
      options: Array.from({ length: 22 }, (_, answerIndex) => ({
        ...q.options[1], answerIndex,
      })),
    });
    assert.equal((await router.decide('g1', 16, state, manyOptions, true)).tier, 'L1');
    assert.match((await router.decide('g1', 17, state, q, true)).escalationReason ?? '', /<0\.67/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('DecisionRouter Chinese tactical chat updates persistent TacticalMemory with user directive', async () => {
  const dir = makeTempDir();
  try {
    const cfg = loadConfig();
    const mem = new TacticalMemoryStore(dir);
    const logger = new DecisionLogger(dir);

    const mockS1 = { isEnabled: false, deploymentName: '' } as unknown as SystemOneClient;
    const mockS2: System2Client = {
      provider: 'azure-foundry',
      modelName: 'arkham-gpt-6-1-terra',
      isConfigured: true,
      complete: async (): Promise<System2Response> => ({
        text: JSON.stringify({
          reply_zh: '没问题！这轮我先帮你闪避食尸鬼随从，你放心去拿书房的线索。',
          agreement_en: 'AI evades the Ghoul Minion this round; human teammate takes the Study clues',
          updated_turn_plan_en: '1. Evade Ghoul Minion 2. Stay to protect teammate',
          in_game_callout_zh: '收到，我来拖住食尸鬼随从，你拿书房线索！',
        }),
        latencyMs: 800,
        usage: { inputTokens: 400, outputTokens: 80 },
        model: 'arkham-gpt-6-1-terra',
        provider: 'azure-foundry',
      }),
    };

    const router = new DecisionRouter(cfg, mockS1, mockS2, mem, logger);
    const chatRes = await router.handleUserChat('g-chat', '别管这只怪，帮我闪避，我去拿书房线索', mockState());
    assert.match(chatRes.replyZh, /书房/);
    assert.equal(chatRes.agreementAdded, 'AI evades the Ghoul Minion this round; human teammate takes the Study clues');

    const promptMem = mem.formatForPrompt('g-chat', false);
    assert.match(mem.humanDirectives('g-chat').join('\n'), /AI evades the Ghoul Minion/);
    assert.match(promptMem, /1\. Evade Ghoul Minion/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
