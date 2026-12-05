import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CardDb } from '../src/data/cardDb.js';
import { loadConfig } from '../src/config.js';
import { DecisionRouter } from '../src/brain/decisionRouter.js';
import { applyHumanProhibitions, prohibitedActs, rigidDirective } from '../src/brain/directives.js';
import { TacticalMemoryStore } from '../src/memory/tacticalMemory.js';
import { DecisionLogger } from '../src/memory/decisionLogger.js';
import { enemyNumbers } from '../src/translator/enemyNumbers.js';
import { formatQuestion, type FormattedChoiceQuestion, type FormattedOption } from '../src/translator/choiceFormatter.js';
import { RoundTracker } from '../src/translator/roundTracker.js';
import { serializeGameState, type SerializedGameState } from '../src/translator/stateSerializer.js';
import type { System2Client } from '../src/brain/systemTwoClient.js';
import type { RawGame } from '../src/types/arkham.js';

const db = CardDb.fromInMemory([
  { code: '01001', name: 'Roland Banks', type_code: 'investigator' },
  { code: '02002', name: 'Rex Murphy', type_code: 'investigator' },
  { code: '01112', name: 'Hallway', type_code: 'location', shroud: 1 },
  { code: '01116', name: 'Ghoul Priest', type_code: 'enemy', traits: 'Humanoid. Monster. Ghoul. Elite.',
    health: 5, health_per_investigator: true, enemy_fight: 4, enemy_evade: 4, enemy_damage: 2, enemy_horror: 2 },
], []);

function lanGame(overrides: Partial<RawGame> = {}): RawGame {
  return {
    id: 'lan-g', gameState: { tag: 'IsActive' }, phase: 'InvestigationPhase', activeInvestigatorId: 'rex', scenarioSteps: 168,
    undoRoundStep: 168,
    investigators: {
      roland: { id: 'roland', playerId: 'p1', cardCode: '01001', health: 9, sanity: 5, willpower: 3, intellect: 3, combat: 4, agility: 2, location: 'hall' },
      rex: { id: 'rex', playerId: 'p2', cardCode: '02002', health: 6, sanity: 9, willpower: 3, intellect: 4, combat: 2, agility: 3, location: 'hall' },
    },
    locations: { hall: { id: 'hall', cardCode: '01112', revealed: true, tokens: {}, connectedLocations: [] } },
    // OnlineView projection: no modified* fields, only the raw card code and placement.
    enemies: { gp: { id: 'gp', cardCode: '01116', placement: { tag: 'AtLocation', contents: 'hall' }, exhausted: false, tokens: { Damage: 3 } } },
    assets: {}, acts: {}, agendas: {}, question: {},
    ...overrides,
  } as unknown as RawGame;
}

test('LAN enemy panel: missing modified values fall back to GameValues and per-investigator printed health', () => {
  const game = lanGame();
  assert.deepEqual(enemyNumbers(game.enemies.gp, game, db), { fight: 4, evade: 4, health: 10, damage: 3, remaining: 7 });
  const valued = lanGame({ enemies: { gp: { id: 'gp', cardCode: '01116', fight: { tag: 'Static', contents: 5 },
    health: { tag: 'PerPlayer', contents: 6 }, placement: { tag: 'AtLocation', contents: 'hall' } } } } as unknown as Partial<RawGame>);
  assert.deepEqual(enemyNumbers(valued.enemies.gp, valued, db), { fight: 5, evade: 4, health: 12, damage: 0, remaining: 12 });
  const q = formatQuestion({ tag: 'ChooseOne', choices: [{ tag: 'FightLabel', enemyId: 'gp' }, { tag: 'EvadeLabel', enemyId: 'gp' },
    { tag: 'TargetLabel', target: { tag: 'EnemyTarget', contents: 'gp' }, messages: [{ tag: 'EnemyAttack' }] }] }, game, 'p2', db);
  assert.equal(q.kind, 'choice');
  const labels = (q as FormattedChoiceQuestion).options.map((o) => o.labelZh).join(' | ');
  assert.doesNotMatch(labels, /\?/, labels);
  assert.match(labels, /攻4\/剩血7/);
  assert.match(labels, /攻4\/已伤3\/10\/闪4/);
  assert.match(serializeGameState(game, 'p2', db).summaryEn, /Ghoul Priest \[Fight 4 \/ HP 7\/10 \/ Evade 4/);
});

test('round hint never uses the engine step index; LAN round and observed rounds keep human turn plans alive', () => {
  const game = lanGame();
  assert.equal(serializeGameState(game, 'p2', db).roundHint, 0);
  assert.equal(serializeGameState(game, 'p2', db, undefined, 4).roundHint, 4);
  const tracker = new RoundTracker();
  assert.equal(tracker.observe({ ...game, phase: 'MythosPhase', scenarioSteps: 160 }), undefined);
  assert.equal(tracker.observe({ ...game, scenarioSteps: 163 }), 1);
  assert.equal(tracker.observe({ ...game, scenarioSteps: 168 }), 1, 'steps advancing inside one round keep the same round');
  tracker.observe({ ...game, phase: 'EnemyPhase' });
  assert.equal(tracker.observe({ ...game, scenarioSteps: 190 }), 2);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lan-round-'));
  try {
    const mem = new TacticalMemoryStore(dir);
    mem.setActiveTurnPlan('g', 'Move to the Parlor without engaging enemies.', 1);
    assert.match(mem.formatForPrompt('g', false, 1), /Move to the Parlor/, 'plan survives step 163 -> 168 within round 1');
    assert.doesNotMatch(mem.formatForPrompt('g', false, 2), /Move to the Parlor/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('human orders are rigid, superseded on new direction, and hard-remove prohibited options', async () => {
  assert.equal(rigidDirective('Rex should go directly to the Parlor without engaging enemies, attempt a legal parley, and return promptly if feasible.'),
    'Rex MUST go directly to the Parlor without engaging enemies, attempt a legal parley, and return promptly.');
  assert.equal(rigidDirective('Rex will check for a legal parley and return promptly if the situation permits.'), 'Rex MUST check for a legal parley and return promptly.');
  assert.deepEqual([...prohibitedActs(['Rex MUST go directly to the Parlor without engaging enemies.'])], ['engage']);
  assert.deepEqual([...prohibitedActs(['DO NOT engage or fight the Ghoul Priest; MUST move to the Parlor.'])].sort(), ['engage', 'fight']);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lan-orders-'));
  try {
    const cfg = loadConfig();
    const memory = new TacticalMemoryStore(dir);
    const prompts: string[] = [];
    let reply = JSON.stringify({ reply_zh: '好的，我不拉怪，直接去客厅。', agreement_en: 'Rex should go directly to the Parlor without engaging enemies if feasible.',
      supersedes: [1, 2], updated_turn_plan_en: null, in_game_callout_zh: null });
    const s2: System2Client = {
      provider: 'azure-foundry', modelName: 'mock', isConfigured: true,
      complete: async (messages) => {
        prompts.push(messages.map((m) => m.content).join('\n'));
        return { text: reply, usage: null, model: 'mock', provider: 'azure-foundry', latencyMs: 1 };
      },
    };
    memory.addAgreement('g', 'Roland draws cards while Rex handles investigation.', '我过牌你去调查');
    memory.addAgreement('g', 'Rex investigates the Cellar.', '你去下面');
    memory.addAgreement('g', 'Roland keeps the Lantern.', '灯我留着');
    const router = new DecisionRouter(cfg, { isEnabled: false, deploymentName: '', evaluateChoice: async () => { throw new Error('off'); } }, s2, memory, new DecisionLogger(dir));
    const chat = await router.handleUserChat('g', '你别拉怪直接去', null);
    assert.equal(chat.agreementAdded, 'Rex MUST go directly to the Parlor without engaging enemies.');
    assert.deepEqual(memory.humanDirectives('g'), ['Roland keeps the Lantern.', 'Rex MUST go directly to the Parlor without engaging enemies.']);
    assert.match(prompts[0], /\[1\] Roland draws cards[\s\S]*\[3\] Roland keeps the Lantern/);

    const opt = (answerIndex: number, labelEn: string): FormattedOption => ({ answerIndex, labelEn, labelZh: labelEn, kind: 'action', rawTag: 'AbilityLabel' });
    const q: FormattedChoiceQuestion = {
      kind: 'choice', rawTag: 'PlayerWindowChooseOne', category: 'action_turn', promptEn: 'Player Action', promptZh: '', sourceCardEn: null,
      options: [opt(0, '[Engage] Ghoul Minion (1 Action)'), opt(1, '[Engage] Ghoul Priest (1 Action) [PROVOKES AoO: +1 damage, +1 horror]'),
        opt(2, '[Move] Parlor (1 Action)'), { answerIndex: 3, labelEn: 'End Turn', labelZh: 'End Turn', kind: 'end_turn', rawTag: 'EndTurnButton' }],
      isPlayerWindow: true, isWindow: false, selectCount: null,
      buildAnswer: (choice) => ({ tag: 'Answer', contents: { choice, playerId: 'p2', questionVersion: 1 } }),
    };
    assert.deepEqual(applyHumanProhibitions(q, memory.humanDirectives('g')).removed.map((o) => o.answerIndex), [0, 1]);
    // Even an L2 that tries to engage cannot: the option is removed before any tier sees it.
    reply = '{"choice_index":1,"reason_en":"Roland is at 2 sanity, pull the Priest off him."}';
    const state = { summaryEn: 'Board', compactStateForL1: '', glossaryLines: [], detectedKeywords: [], coachHints: [], phaseEn: 'InvestigationPhase',
      crisisReasons: [], isCrisis: false, isStartOfAiTurn: false, isSkillTestActive: false, skillTestWinRate: null, roundHint: 3 } as unknown as SerializedGameState;
    const out = await router.decide('g', 169, state, q, true, { engine: () => ({ answerIndex: 2, notesEn: '' }) });
    assert.equal(out.answerPayload.tag === 'Answer' && out.answerPayload.contents.choice, 2);
    const decisionPrompt = prompts[prompts.length - 1];
    assert.match(decisionPrompt, /## ACTIVE HUMAN TEAMMATE ORDERS[^\n]*\n1\. Roland keeps the Lantern\.\n2\. Rex MUST go directly to the Parlor without engaging enemies\.\n\n## Legal Options/);
    assert.doesNotMatch(decisionPrompt, /\[1\] \[Engage\]/);
    assert.match(decisionPrompt, /0\. HUMAN DIRECTIVES OVERRIDE EVERY RULE BELOW/);
    const logged = fs.readdirSync(path.join(dir, 'logs')).flatMap((f) => fs.readFileSync(path.join(dir, 'logs', f), 'utf8').trim().split('\n'))
      .map((line) => JSON.parse(line) as { reasonEn?: string });
    assert.ok(logged.some((e) => typeof e.reasonEn === 'string' && e.reasonEn.length > 0), 'decision log carries reasonEn');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
