import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CardDb } from '../src/data/cardDb.js';
import { loadConfig } from '../src/config.js';
import { DecisionRouter } from '../src/brain/decisionRouter.js';
import { evaluateL0Rule } from '../src/brain/l0Rules.js';
import { decideLive } from '../src/brain/liveDecision.js';
import { SharedBlackboard } from '../src/brain/heuristic/blackboard.js';
import { applySharedTriggerPolicy, humanAuthorizedAdvance, HUMAN_PARTNER_BOUNDARY_EN } from '../src/brain/sharedTriggers.js';
import { TacticalMemoryStore } from '../src/memory/tacticalMemory.js';
import { DecisionLogger } from '../src/memory/decisionLogger.js';
import { formatQuestion, type FormattedChoiceQuestion, type FormattedOption } from '../src/translator/choiceFormatter.js';
import type { SerializedGameState } from '../src/translator/stateSerializer.js';
import type { System2Client } from '../src/brain/systemTwoClient.js';
import type { RawGame, RawQuestion } from '../src/types/arkham.js';

const db = CardDb.fromInMemory([
  { code: '01109', name: 'The Barrier', type_code: 'act' },
  { code: '01112', name: 'Hallway', type_code: 'location' },
], []);

function game(question: Record<string, RawQuestion> = {}): RawGame {
  return {
    id: 'g', gameState: { tag: 'IsActive' }, phase: 'UpkeepPhase', activeInvestigatorId: 'ai', scenarioSteps: 50,
    investigators: {}, locations: { hall: { id: 'hall', cardCode: '01112', revealed: true } },
    enemies: {}, assets: {}, acts: { '01109': { id: 'c01109' } }, agendas: {}, question,
  } as unknown as RawGame;
}

const actObjective = { tag: 'AbilityLabel', ability: { type: { tag: 'Objective' }, source: { tag: 'ActSource', contents: 'c01109' }, cardCode: '01109' } };
const locationInvestigate = { tag: 'AbilityLabel', ability: { type: { tag: 'ActionAbility', actions: ['Investigate'] }, source: { tag: 'LocationSource', contents: 'hall' } } };
const locationResign = { tag: 'AbilityLabel', ability: { type: { tag: 'ActionAbility', actions: ['Resign'] }, source: { tag: 'LocationSource', contents: 'hall' } } };
const skip = { tag: 'SkipTriggersButton' };
const barrierWindow: RawQuestion = { tag: 'WindowChooseOne', choices: [skip, actObjective] } as unknown as RawQuestion;

function choice(category: FormattedChoiceQuestion['category'], labels: string[]): FormattedChoiceQuestion {
  return {
    kind: 'choice', rawTag: 'ChooseOne', category, promptEn: 'p', promptZh: 'p', sourceCardEn: null,
    options: labels.map((labelEn, answerIndex): FormattedOption => ({ answerIndex, labelEn, labelZh: labelEn, kind: 'other', rawTag: 'Label' })),
    isPlayerWindow: false, isWindow: false, selectCount: null,
    buildAnswer: (c) => ({ tag: 'Answer', contents: { choice: c, playerId: 'ai', questionVersion: 1 } }),
  };
}

test('act objectives are tagged without touching location investigate/resign abilities', () => {
  const q = formatQuestion({ tag: 'PlayerWindowChooseOne', choices: [actObjective, locationInvestigate, locationResign, { tag: 'EndTurnButton' }] } as unknown as RawQuestion, game(), 'ai', db);
  assert.equal(q.kind, 'choice');
  assert.deepEqual((q as FormattedChoiceQuestion).options.map((o) => Boolean(o.isActObjective)), [true, false, false, false]);
  const target = formatQuestion({ tag: 'ChooseOne', choices: [{ tag: 'TargetLabel', target: { tag: 'ActTarget', contents: 'c01109' }, messages: [] }, skip] } as unknown as RawQuestion, game(), 'ai', db);
  assert.equal((target as FormattedChoiceQuestion).options[0].isActObjective, true);
});

test('WindowChooseOne [Skip, Objective]: human table skips (L0) and leaves the advance to the human; AI table may advance', () => {
  const formatted = formatQuestion(barrierWindow, game({ ai: barrierWindow }), 'ai', db) as FormattedChoiceQuestion;
  const human = applySharedTriggerPolicy('human', formatted, game({ ai: barrierWindow }), 'ai', []);
  assert.equal(human.action, 'route');
  const humanQ = (human as { question: FormattedChoiceQuestion }).question;
  assert.deepEqual(humanQ.options.map((o) => o.rawTag), ['SkipTriggersButton']);
  const l0 = evaluateL0Rule(humanQ)!;
  assert.equal(l0.answerPayload.tag === 'Answer' && l0.answerPayload.contents.choice, 0);
  const ai = applySharedTriggerPolicy('ai', formatted, game({ ai: barrierWindow }), 'ai', []);
  assert.equal((ai as { question: FormattedChoiceQuestion }).question.options.length, 2);
  // An explicit human order to advance lifts the block.
  assert.ok(humanAuthorizedAdvance(['Rex MUST spend clues to advance the act.']));
  assert.ok(!humanAuthorizedAdvance(['DO NOT advance the act yet.', 'Rex MUST investigate the Cellar.']));
  const allowed = applySharedTriggerPolicy('human', formatted, game({ ai: barrierWindow }), 'ai', ['Rex MUST spend clues to advance the act.']);
  assert.equal((allowed as { question: FormattedChoiceQuestion }).question.options.length, 2);
  // A sole legal act option is kept (forced), so nothing can deadlock.
  const only = applySharedTriggerPolicy('human', { ...formatted, options: formatted.options.filter((o) => o.isActObjective) }, game(), 'ai', []);
  assert.equal((only as { question: FormattedChoiceQuestion }).question.options.length, 1);
});

test('shared story / turn order / campaign prompts: wait when the human is asked too, confirm when only the AI is', () => {
  const both = game({ ai: { tag: 'Read' } as RawQuestion, human: { tag: 'Read' } as RawQuestion });
  assert.equal(applySharedTriggerPolicy('human', choice('story_read', ['Continue']), both, 'ai', []).action, 'wait');
  assert.equal(applySharedTriggerPolicy('human', choice('turn_order', ['Roland', 'Rex']), both, 'ai', []).action, 'wait');
  assert.equal(applySharedTriggerPolicy('ai', choice('story_read', ['Continue']), both, 'ai', []).action, 'route');
  const alone = game({ ai: { tag: 'Read' } as RawQuestion });
  for (const [category, labels] of [['campaign_continue', ['Next']], ['turn_order', ['Roland', 'Rex']], ['story_read', ['Burn it', 'Keep it']]] as const) {
    const r = applySharedTriggerPolicy('human', choice(category, [...labels]), alone, 'ai', []);
    assert.equal(r.action, 'route');
    assert.match((r as { requireConfirm?: string }).requireConfirm ?? '', new RegExp(category), category);
  }
  const single = applySharedTriggerPolicy('human', choice('story_read', ['Continue']), alone, 'ai', []);
  assert.equal((single as { requireConfirm?: string }).requireConfirm, undefined, 'lone single-option story text is confirmed to avoid a deadlock');
});

test('decideLive: human wait never calls the router; confirm is flagged; the L2 prompt states the human-table boundary', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shared-triggers-'));
  try {
    const prompts: string[] = [];
    const s2: System2Client = {
      provider: 'azure-foundry', modelName: 'mock', isConfigured: true,
      complete: async (messages) => { prompts.push(messages.map((m) => m.content).join('\n')); return { text: '{"choice_index":1,"reason_en":"x"}', usage: null, model: 'mock', provider: 'azure-foundry', latencyMs: 1 }; },
    };
    const router = new DecisionRouter(loadConfig(), { isEnabled: false, deploymentName: '', evaluateChoice: async () => { throw new Error('off'); } },
      s2, new TacticalMemoryStore(dir), new DecisionLogger(dir));
    const state = { summaryEn: '', compactStateForL1: '', glossaryLines: [], detectedKeywords: [], coachHints: [], phaseEn: 'UpkeepPhase',
      crisisReasons: [], isCrisis: false, isStartOfAiTurn: false, isSkillTestActive: false, skillTestWinRate: null, roundHint: 1 } as unknown as SerializedGameState;
    const base = { mode: 'full' as const, router, memoryId: 'g', playerId: 'ai', db, state, autoSubmitted: true, blackboard: new SharedBlackboard() };
    const both = game({ ai: { tag: 'Read' } as RawQuestion, human: { tag: 'Read' } as RawQuestion });
    const wait = await decideLive({ ...base, game: both, question: choice('story_read', ['A', 'B']), partnerKind: 'human' });
    assert.equal(wait.hold, 'wait');
    assert.equal(prompts.length, 0);
    const confirm = await decideLive({ ...base, game: game({ ai: { tag: 'ChooseOne' } as RawQuestion }), question: choice('turn_order', ['Roland', 'Rex']), partnerKind: 'human' });
    assert.equal(confirm.hold, 'confirm');
    assert.ok(prompts[prompts.length - 1].includes(HUMAN_PARTNER_BOUNDARY_EN));
    const auto = await decideLive({ ...base, game: game({ ai: { tag: 'ChooseOne' } as RawQuestion }), question: choice('turn_order', ['Roland', 'Rex']), partnerKind: 'ai' });
    assert.equal(auto.hold, undefined);
    assert.ok(!prompts[prompts.length - 1].includes(HUMAN_PARTNER_BOUNDARY_EN));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
