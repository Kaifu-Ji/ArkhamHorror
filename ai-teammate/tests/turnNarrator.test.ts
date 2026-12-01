import test from 'node:test';
import assert from 'node:assert/strict';
import { CardDb } from '../src/data/cardDb.js';
import {
  TurnNarrator,
  compactActionLabel,
  groupActionsZh,
  isMeaningfulAction,
} from '../src/memory/turnNarrator.js';
import type { RawGame } from '../src/types/arkham.js';

const db = CardDb.fromInMemory(
  [
    { code: '01001', name: 'Roland Banks' },
    { code: '01111', name: 'Study' },
    { code: '01112', name: 'Hallway' },
    { code: '01159', name: 'Ghoul Minion', health: 2 },
    { code: '01164', name: 'Rotting Remains' },
  ],
  [
    { code: '01001', name: '罗兰·班克斯' },
    { code: '01111', name: '书房' },
    { code: '01112', name: '走廊' },
    { code: '01159', name: '食尸鬼随从' },
    { code: '01164', name: '腐烂遗骸' },
  ],
);

function makeGame(overrides: Partial<RawGame> = {}): RawGame {
  return {
    id: 'g-nar',
    gameState: { tag: 'IsActive' },
    inSetup: false,
    phase: 'InvestigationPhase',
    activeInvestigatorId: 'c01001',
    scenarioSteps: 10,
    totalDoom: 1,
    investigators: {
      c01001: {
        id: 'c01001',
        playerId: 'ai-p',
        cardCode: 'c01001',
        health: 9,
        sanity: 5,
        willpower: 3,
        intellect: 3,
        combat: 4,
        agility: 2,
        tokens: [['Resource', 4], ['Clue', 0]],
        placement: { tag: 'AtLocation', contents: 'loc-study' },
        endedTurn: false,
        hand: [],
      },
    },
    locations: {
      'loc-study': { id: 'loc-study', cardCode: 'c01111', revealed: true },
      'loc-hall': { id: 'loc-hall', cardCode: 'c01112', revealed: true },
    },
    enemies: {
      'e-1': { id: 'e-1', cardCode: 'c01159', tokens: [['Damage', 0]], exhausted: false },
    },
    assets: {},
    acts: {},
    agendas: {},
    question: {},
    ...overrides,
  };
}

test('isMeaningfulAction filters boilerplate L0 clicks and keeps real actions', () => {
  assert.equal(
    isMeaningfulAction({ rawTag: 'SkipTriggersButton', optionKind: 'pass', category: 'fast_window', labelZh: '跳过触发窗口' }),
    false,
  );
  assert.equal(
    isMeaningfulAction({ rawTag: 'EndTurnButton', optionKind: 'end_turn', category: 'action_turn', labelZh: '结束回合（罗兰·班克斯）' }),
    false,
  );
  assert.equal(
    isMeaningfulAction({ rawTag: 'SkillTestApplyResultsButton', optionKind: 'apply_results', category: 'general', labelZh: '应用技能检定结果' }),
    false,
  );
  assert.equal(
    isMeaningfulAction({ rawTag: 'TargetLabel', optionKind: 'other', category: 'general', labelZh: '调查员：黛西·沃克' }),
    false,
  );
  assert.equal(
    isMeaningfulAction({ rawTag: 'AbilityLabel', optionKind: 'action', category: 'action_turn', labelZh: '[调查] 书房(1行动)' }),
    true,
  );
  assert.equal(
    isMeaningfulAction({ rawTag: 'TargetLabel', optionKind: 'action', category: 'action_turn', labelZh: '打出 大砍刀[3费/战斗+1]' }),
    true,
  );
});

test('compactActionLabel & groupActionsZh summarize repeated actions cleanly', () => {
  const compacted = [
    compactActionLabel('打出 大砍刀[3费/战斗+1]'),
    compactActionLabel('消耗1行动：从牌库抽1张牌'),
    compactActionLabel('消耗1行动：从牌库抽1张牌'),
    compactActionLabel('消耗1行动：罗兰·班克斯获取1点资源'),
    compactActionLabel('移动至 地点：走廊（未揭示, 线索0）'),
  ];
  assert.deepEqual(groupActionsZh(compacted), ['打出大砍刀', '抽了2张牌', '拿了1资源', '移动到走廊']);
});

test('TurnNarrator produces concise Chinese recaps for Investigation turn and Mythos encounter without duplicates', () => {
  const narrator = new TurnNarrator();

  // Start of Investigation turn
  const startGame = makeGame();
  assert.equal(narrator.observeGame(startGame, 'ai-p', db), null);

  narrator.recordMeaningfulAction(startGame, 'ai-p', db, '攻击食尸鬼随从', 'L2');
  narrator.recordMeaningfulAction(startGame, 'ai-p', db, '抽牌', 'L1');
  narrator.recordMeaningfulAction(startGame, 'ai-p', db, '抽牌', 'L1');

  // End of turn: enemy defeated, clue gained via Roland reaction, moved to Hallway
  const endTurnGame = makeGame({
    scenarioSteps: 22,
    enemies: {},
    investigators: {
      c01001: {
        ...startGame.investigators.c01001,
        tokens: [['Resource', 4], ['Clue', 1], ['Damage', 1]],
        placement: { tag: 'AtLocation', contents: 'loc-hall' },
        endedTurn: false,
      },
    },
  });

  const turnSummary = narrator.flushOnEndTurn(endTurnGame, 'ai-p', db);
  assert.ok(turnSummary);
  assert.match(turnSummary.summaryZh, /攻击食尸鬼随从/);
  assert.match(turnSummary.summaryZh, /抽了2张牌/);
  assert.match(turnSummary.summaryZh, /拿到1个线索/);
  assert.match(turnSummary.summaryZh, /击败了食尸鬼随从/);
  assert.match(turnSummary.summaryZh, /走廊/);

  // Subsequent GameUpdate with endedTurn=true must NOT emit a duplicate recap
  const afterEndGame = makeGame({
    ...endTurnGame,
    investigators: {
      c01001: { ...endTurnGame.investigators.c01001, endedTurn: true },
    },
  });
  assert.equal(narrator.observeGame(afterEndGame, 'ai-p', db), null);

  // Mythos encounter: draw Rotting Remains, commit card, take 2 horror
  const mythosGame = makeGame({
    phase: 'MythosPhase',
    totalDoom: 2,
    activeCard: { tag: 'EncounterCard', contents: { id: 'enc-1', cardCode: 'c01164' } },
    question: { 'ai-p': { tag: 'ChooseOne', choices: [] } },
  });
  assert.equal(narrator.observeGame(mythosGame, 'ai-p', db), null);
  narrator.recordMeaningfulAction(mythosGame, 'ai-p', db, '投入胆识', 'L1');

  // Mythos ends -> InvestigationPhase begins, AI took 2 horror
  const nextInvGame = makeGame({
    phase: 'InvestigationPhase',
    totalDoom: 2,
    activeCard: null,
    investigators: {
      c01001: {
        ...startGame.investigators.c01001,
        tokens: [['Resource', 4], ['Horror', 2]],
      },
    },
  });
  const mythosSummary = narrator.observeGame(nextInvGame, 'ai-p', db);
  assert.ok(mythosSummary);
  assert.match(mythosSummary.summaryZh, /神话阶段/);
  assert.match(mythosSummary.summaryZh, /腐烂遗骸/);
  assert.match(mythosSummary.summaryZh, /投入胆识/);
  assert.match(mythosSummary.summaryZh, /受到2点恐惧/);
});
