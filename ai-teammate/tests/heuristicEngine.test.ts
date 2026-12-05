import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { CardDb } from '../src/data/cardDb.js';
import { rankSoak } from '../src/brain/heuristic/soak.js';
import { buildTokenModel, passProbability } from '../src/brain/heuristic/odds.js';
import { buildHeatmap } from '../src/brain/heuristic/heatmap.js';
import { SharedBlackboard } from '../src/brain/heuristic/blackboard.js';
import { decideHeuristic } from '../src/brain/heuristic/heuristicEngine.js';
import { DecisionRouter } from '../src/brain/decisionRouter.js';
import { loadConfig } from '../src/config.js';
import { TacticalMemoryStore } from '../src/memory/tacticalMemory.js';
import { DecisionLogger } from '../src/memory/decisionLogger.js';
import { formatQuestion, type FormattedChoiceQuestion, type FormattedOption } from '../src/translator/choiceFormatter.js';
import type { SerializedGameState } from '../src/translator/stateSerializer.js';
import type { RawGame, RawMessage, RawQuestion } from '../src/types/arkham.js';

const db = CardDb.fromInMemory([
  { code: '90001', name: 'Fighter', type_code: 'investigator', text: '[elder_sign] effect: +1.' },
  { code: '90002', name: 'Seeker', type_code: 'investigator', text: '[elder_sign] effect: +2.' },
  { code: '90010', name: 'Hall', type_code: 'location', shroud: 2, clues: 0 },
  { code: '90011', name: 'Vault', type_code: 'location', shroud: 1, clues: 2 },
  { code: '90012', name: 'Cellar Door', type_code: 'location', shroud: 2, clues: 0 },
  { code: '90020', name: 'Gnasher', type_code: 'enemy', enemy_fight: 2, enemy_evade: 2, health: 2, enemy_damage: 1, enemy_horror: 1, text: 'Hunter.' },
  { code: '90030', name: 'Lens', type_code: 'asset', cost: 0, text: 'Fast.\nYou get +1 [intellect] while investigating.\n[fast] Return Lens to your hand.' },
  { code: '90040', name: 'Test Scenario', type_code: 'scenario', text: 'Easy / Standard\n[skull]: -1.\n[cultist]: -X. X is the doom.\n[tablet]: -3.', back_text: 'Hard / Expert\n[skull]: -3.' },
], []);

function makeGame(overrides: Partial<RawGame> = {}): RawGame {
  const base = {
    id: 'g', gameState: { tag: 'IsActive' }, phase: 'InvestigationPhase', activeInvestigatorId: 'f', scenarioSteps: 1, roundCount: 2,
    scenario: { id: 'c90040', difficulty: 'Standard', chaosBag: { chaosTokens: ['PlusOne', 'Zero', 'MinusOne', 'MinusTwo', 'Skull', 'AutoFail', 'ElderSign'].map((face) => ({ face })) } },
    investigators: {
      f: { id: 'f', playerId: 'p1', cardCode: '90001', health: 9, sanity: 6, willpower: 3, intellect: 2, combat: 4, agility: 2, location: 'hall', remainingActions: 3, tokens: { Resource: 3 }, hand: [] },
      s: { id: 's', playerId: 'p2', cardCode: '90002', health: 6, sanity: 9, willpower: 3, intellect: 4, combat: 2, agility: 3, location: 'vault', remainingActions: 3, tokens: { Resource: 3 }, hand: [] },
    },
    locations: {
      hall: { id: 'hall', cardCode: '90010', revealed: true, tokens: {}, connectedLocations: ['vault', 'door'] },
      vault: { id: 'vault', cardCode: '90011', revealed: true, tokens: { Clue: 0 }, connectedLocations: ['hall'] },
      door: { id: 'door', cardCode: '90011', revealed: false, tokens: {}, connectedLocations: ['hall'] },
    },
    enemies: {}, assets: {}, acts: {}, agendas: {}, question: {},
  };
  return { ...base, ...overrides } as unknown as RawGame;
}

function opt(answerIndex: number, labelEn: string, kind: FormattedOption['kind'], raw: RawMessage): FormattedOption {
  return { answerIndex, labelEn, labelZh: labelEn, kind, rawTag: raw.tag, raw };
}

function question(options: FormattedOption[], category: FormattedChoiceQuestion['category'] = 'action_turn'): FormattedChoiceQuestion {
  return {
    kind: 'choice', rawTag: 'PlayerWindowChooseOne', category, promptEn: 'Player Action', promptZh: '', sourceCardEn: null, options,
    isPlayerWindow: true, isWindow: false, selectCount: null,
    buildAnswer: (choice) => ({ tag: 'Answer', contents: { choice, playerId: 'p1', questionVersion: 1 } }),
  };
}

const endTurn = (i: number) => opt(i, 'End Turn', 'end_turn', { tag: 'EndTurnButton' });
const draw = (i: number) => opt(i, 'Action: Draw 1 card from deck', 'action', { tag: 'ComponentLabel', component: { tag: 'InvestigatorDeckComponent' } });
const moveTo = (i: number, loc: string) => opt(i, `[Move] ${loc}`, 'action', {
  tag: 'AbilityLabel', ability: { type: { tag: 'ActionAbility', actions: ['Move'] }, source: { tag: 'LocationSource', contents: loc } },
});

test('soak solver spends sturdy allies before the investigator and never takes a defeating token', () => {
  const ranked = rankSoak([
    { answerIndex: 0, kind: 'investigator', tokenType: 'damage', remaining: 9 },
    { answerIndex: 1, kind: 'asset', tokenType: 'damage', remaining: 3, valuable: true },
  ], { investigatorRemaining: { damage: 9, horror: 6 } });
  assert.equal(ranked[0].target.answerIndex, 1);
  const lethal = rankSoak([
    { answerIndex: 0, kind: 'investigator', tokenType: 'horror', remaining: 1 },
    { answerIndex: 1, kind: 'asset', tokenType: 'horror', remaining: 1, valuable: true },
  ], { investigatorRemaining: { damage: 5, horror: 1 } });
  assert.equal(lethal[0].target.answerIndex, 1);
  // A 1-HP engine ally is protected while the investigator still has a safe buffer.
  const protect = rankSoak([
    { answerIndex: 0, kind: 'investigator', tokenType: 'damage', remaining: 7 },
    { answerIndex: 1, kind: 'asset', tokenType: 'damage', remaining: 1, valuable: true },
  ], { investigatorRemaining: { damage: 7, horror: 6 } });
  assert.equal(protect[0].target.answerIndex, 0);
});

test('token model reads the scenario reference card and investigator elder sign generically', () => {
  const model = buildTokenModel(makeGame(), db, '90002');
  assert.equal(model.Skull, -1);
  assert.equal(model.Cultist, -1.5);
  assert.equal(model.Tablet, -3);
  assert.equal(model.ElderSign, 2);
  const hard = buildTokenModel(makeGame({ scenario: { id: 'c90040', difficulty: 'Hard' } } as Partial<RawGame>), db, '90001');
  assert.equal(hard.Skull, -3);
  const faces = ['PlusOne', 'Zero', 'MinusOne', 'AutoFail'];
  assert.equal(passProbability(faces, 3, 3, model), 0.5);
});

test('heatmap estimates unrevealed clues from the printed location card and values rescuing a teammate', () => {
  const game = makeGame({
    enemies: { e1: { id: 'e1', cardCode: '90020', engagedInvestigators: ['s'], placement: { tag: 'InThreatArea', contents: 's' }, exhausted: false } },
  } as Partial<RawGame>);
  const model = buildTokenModel(game, db, '90001');
  const heat = buildHeatmap(game, game.investigators.f, db, ['Zero', 'MinusOne'], model);
  assert.ok(heat.get('door')!.clueValue > 0.6, 'unrevealed location with printed clues is worth exploring');
  assert.ok(heat.get('vault')!.enemyValue > 0, 'enemy engaged with the seeker pulls the fighter in');
});

test('action turn: engine moves to rescue instead of drawing, and never ends the turn with useful actions left', () => {
  const game = makeGame({
    enemies: { e1: { id: 'e1', cardCode: '90020', engagedInvestigators: ['s'], placement: { tag: 'InThreatArea', contents: 's' }, exhausted: false } },
  } as Partial<RawGame>);
  const d = decideHeuristic({ game, playerId: 'p1', db, question: question([endTurn(0), draw(1), moveTo(2, 'vault')]) })!;
  assert.equal(d.label, '[Move] vault');
  assert.notEqual(d.ranked[0].label, 'End Turn');
});

test('anti-cycle: free return-to-hand abilities are churn and identical-state repeats are penalized', () => {
  const game = makeGame();
  const bb = new SharedBlackboard();
  const lens = opt(1, '[Fast] Lens (Free)', 'fast_or_reaction', {
    tag: 'AbilityLabel', ability: { type: { tag: 'FastAbility' }, cardCode: '90030', source: { tag: 'AssetSource', contents: 'a1' } },
  });
  const first = decideHeuristic({ game, playerId: 'p1', db, blackboard: bb, question: question([endTurn(0), lens, draw(2)]) })!;
  assert.ok(first.ranked.find((r) => r.label.startsWith('[Fast] Lens'))!.score <= -8);
  const again = decideHeuristic({ game, playerId: 'p1', db, blackboard: bb, question: question([endTurn(0), lens, draw(2)]) })!;
  const drawRow = again.ranked.find((r) => r.label.startsWith('Action: Draw'))!;
  assert.match(drawRow.why, /repeated from identical state/);
});

test('router fallback uses the engine pick instead of End Turn when L2 fails', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'heur-router-'));
  try {
    const cfg = loadConfig();
    const s2 = {
      provider: 'azure-foundry', modelName: 'mock', isConfigured: true,
      complete: async () => { throw new Error('finish_reason length'); },
    };
    const router = new DecisionRouter(cfg, { isEnabled: false, deploymentName: '' }, s2, new TacticalMemoryStore(dir), new DecisionLogger(dir));
    const q = question([endTurn(0), draw(1), moveTo(2, 'vault')]);
    const state = { summaryEn: '', compactStateForL1: '', glossaryLines: [], detectedKeywords: [], coachHints: [], phaseEn: 'InvestigationPhase', crisisReasons: [], isCrisis: false, isStartOfAiTurn: false, isSkillTestActive: false, skillTestWinRate: null, roundHint: 1 } as unknown as SerializedGameState;
    const withEngine = await router.decide('g', 1, state, q, true, { engine: () => ({ answerIndex: 2, notesEn: 'move' }) });
    assert.equal(withEngine.answerPayload.tag === 'Answer' && withEngine.answerPayload.contents.choice, 2);
    const withoutEngine = await router.decide('g', 2, state, q, true);
    assert.notEqual(withoutEngine.answerPayload.tag === 'Answer' && withoutEngine.answerPayload.contents.choice, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('offline replay: captured Magnifying Glass return-to-hand loop boards never pick the churn ability', () => {
  const cfg = loadConfig();
  const realDb = new CardDb({ cardsEnPath: cfg.cardsEnPath, cardsZhPath: cfg.cardsZhPath, localesEnDir: cfg.localesEnDir, localesZhDir: cfg.localesZhDir });
  const load = (step: number) => JSON.parse(zlib.gunzipSync(fs.readFileSync(
    path.join(import.meta.dirname, 'fixtures', `return-to-hand-loop-${step}.json.gz`))).toString('utf8')) as { game: RawGame; playerId: string; question: RawQuestion };
  for (const [step, expected] of [[562, /^(?!\[Fast\] Magnifying Glass|End Turn)/], [563, /^End Turn/], [568, /^Skip triggers/]] as const) {
    const fx = load(step);
    const q = formatQuestion(fx.question, fx.game, fx.playerId, realDb);
    const d = decideHeuristic({ game: fx.game, playerId: fx.playerId, question: q, db: realDb })!;
    assert.match(d.label, expected, `step ${step}: ${d.label}`);
  }
});

test('smart hybrid triggers: key enemy near escalates fights; crisis and mulligan escalate; quiet board stays algorithmic', async () => {
  const { escalationTrigger, tacticalBrief, isKeyEnemy } = await import('../src/brain/heuristic/escalation.js');
  const bossDb = CardDb.fromInMemory([
    { code: '90001', name: 'Fighter', type_code: 'investigator' }, { code: '90002', name: 'Seeker', type_code: 'investigator' },
    { code: '90010', name: 'Hall', type_code: 'location', shroud: 2 }, { code: '90011', name: 'Vault', type_code: 'location', shroud: 1, clues: 2 },
    { code: '90050', name: 'Brute Lord', type_code: 'enemy', traits: 'Monster. Elite.', health: 6, enemy_fight: 4, enemy_evade: 4, enemy_damage: 2, enemy_horror: 2, text: 'Hunter. Retaliate.' },
  ], []);
  const quiet = makeGame();
  const q = question([endTurn(0), draw(1), moveTo(2, 'vault')]);
  const dq = decideHeuristic({ game: quiet, playerId: 'p1', db: bossDb, question: q, record: false })!;
  assert.equal(escalationTrigger(quiet, quiet.investigators.f, q, { ...dq, ambiguity: 'none' }, bossDb), null);
  const boss = makeGame({ enemies: { b: { id: 'b', cardCode: '90050', placement: { tag: 'AtLocation', contents: 'vault' }, exhausted: false } } } as Partial<RawGame>);
  assert.ok(isKeyEnemy(boss.enemies.b, bossDb));
  const db2 = decideHeuristic({ game: boss, playerId: 'p1', db: bossDb, question: q, record: false })!;
  assert.equal(escalationTrigger(boss, boss.investigators.f, q, db2, bossDb)?.reason, 'boss_fight');
  const hurt = makeGame();
  hurt.investigators.f.tokens = { Damage: 7 };
  const dh = decideHeuristic({ game: hurt, playerId: 'p1', db: bossDb, question: q, record: false })!;
  assert.equal(escalationTrigger(hurt, hurt.investigators.f, q, dh, bossDb)?.reason, 'crisis');
  const mq = question([opt(0, 'Done With Mulligan', 'pass', { tag: 'Done' }), opt(1, 'Discard / Mulligan X', 'other', { tag: 'TargetLabel' })], 'mulligan');
  const dm = decideHeuristic({ game: quiet, playerId: 'p1', db: bossDb, question: mq, record: false })!;
  assert.equal(escalationTrigger(quiet, quiet.investigators.f, mq, dm, bossDb)?.reason, 'mulligan');
  const brief = tacticalBrief(boss, boss.investigators.f, bossDb);
  assert.match(brief, /effective will 3 int 2 com 4 agi 2/);
  assert.match(brief, /Key enemies[\s\S]*Brute Lord @Vault: fight 4, evade 4, HP left 6, attack 2dmg\/2hor, hunter\/retaliate\/elite/);
  assert.match(brief, /if it attacks Fighter: HP 7 SAN 4; if it attacks Seeker: HP 4 SAN 7/);
  assert.ok(!/[\u3400-\u9fff]/.test(brief));
  // Engine never volunteers to engage an enemy whose single attack leaves it one hit from defeat.
  const frail = makeGame({ enemies: { b: { id: 'b', cardCode: '90050', placement: { tag: 'AtLocation', contents: 'hall' }, exhausted: false } } } as Partial<RawGame>);
  frail.investigators.f.tokens = { Horror: 3 };
  const engage = opt(1, 'Engage Brute Lord', 'action', { tag: 'EngageLabel', enemyId: 'b' });
  const de = decideHeuristic({ game: frail, playerId: 'p1', db: bossDb, question: question([endTurn(0), engage]) })!;
  assert.match(de.ranked.find((r) => r.label === 'Engage Brute Lord')!.why, /one hit from defeat/);
});

test('after evading, the engine leaves the location instead of idling next to the exhausted enemy', () => {
  const game = makeGame({
    enemies: { e1: { id: 'e1', cardCode: '90020', placement: { tag: 'AtLocation', contents: 'hall' }, exhausted: true, engagedInvestigators: [] } },
  } as Partial<RawGame>);
  game.investigators.f.combat = 2;
  game.locations.door.revealed = true;
  game.locations.vault.tokens = { Clue: 2 };
  const d = decideHeuristic({ game, playerId: 'p1', db, question: question([endTurn(0), draw(1), moveTo(2, 'vault')]) })!;
  assert.equal(d.label, '[Move] vault');
});

test('decideLive: heuristic mode never calls the router; full mode routes through it with the engine fallback hook', async () => {
  const { decideLive } = await import('../src/brain/liveDecision.js');
  const game = makeGame();
  const q = question([endTurn(0), draw(1), moveTo(2, 'vault')]);
  const calls: string[] = [];
  const router = {
    decide: async (_m: string, _s: number, _st: unknown, _q: unknown, _a: boolean, hooks?: { engine?: (q: unknown) => { answerIndex: number | null } | null }) => {
      calls.push(`decide:${hooks?.engine?.(q)?.answerIndex}`);
      return { tier: 'L2', answerPayload: q.buildAnswer(1), selectedLabelZh: 'x', reasoningZh: 'x', confidence: null, escalationReason: null, latencyMs: 0, usage: null, model: 'm' };
    },
    escalate: async () => { throw new Error('unexpected'); },
    humanDirectives: () => [],
  } as unknown as import('../src/brain/decisionRouter.js').DecisionRouter;
  const base = { router, memoryId: 'g', game, playerId: 'p1', db, state: {} as SerializedGameState, question: q, autoSubmitted: true, blackboard: new SharedBlackboard() };
  const h = await decideLive({ ...base, mode: 'heuristic' });
  assert.equal(h.model, 'heuristic-engine');
  assert.notEqual(h.answerPayload.tag === 'Answer' && h.answerPayload.contents.choice, 0);
  assert.equal(calls.length, 0);
  await decideLive({ ...base, mode: 'full', blackboard: new SharedBlackboard() });
  assert.match(calls[0], /^decide:[12]$/);
});
