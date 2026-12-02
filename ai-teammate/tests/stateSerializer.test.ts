import test from 'node:test';
import assert from 'node:assert/strict';
import { CardDb } from '../src/data/cardDb.js';
import { formatCoachHints } from '../src/brain/coachRules.js';
import { formatQuestion } from '../src/translator/choiceFormatter.js';
import { serializeGameState } from '../src/translator/stateSerializer.js';
import type { RawGame } from '../src/types/arkham.js';

const testDb = CardDb.fromInMemory(
  [
    {
      code: '01001',
      name: 'Roland Banks',
      real_name: 'Roland Banks',
      text: '[reaction] After you defeat an enemy: Discover 1 clue at your location.',
    },
    {
      code: '01002',
      name: 'Daisy Walker',
      real_name: 'Daisy Walker',
      text: 'You may take an additional action during your turn, which can only be used on Tome abilities.',
    },
    {
      code: '01087',
      name: 'Flashlight',
      real_name: 'Flashlight',
      cost: 2,
      skill_intellect: 1,
      text: 'Uses (3 supplies). [action] Spend 1 supply: Investigate. Your location gets -2 shroud.',
    },
    {
      code: '01020',
      name: 'Machete',
      real_name: 'Machete',
      traits: 'Item. Weapon. Melee.',
      cost: 3,
      skill_combat: 1,
      text: '[action] Fight. +1 combat and +1 damage if engaged only with that enemy.',
    },
    {
      code: '01111',
      name: 'Study',
      real_name: 'Study',
      text: 'Revealed secret study text with clues.',
      back_text: 'Unrevealed locked study door.',
    },
    {
      code: '01112',
      name: 'Hallway',
      real_name: 'Hallway',
      text: 'SECRET FRONT HALLWAY TEXT SHOULD NOT LEAK WHEN UNREVEALED',
      back_text: 'Dark narrow hallway back side.',
    },
    {
      code: '01159',
      name: 'Ghoul Minion',
      real_name: 'Ghoul Minion',
      traits: 'Humanoid. Monster. Ghoul.',
      text: 'Hunter. Retaliate.',
      health: 2,
      enemy_fight: 2,
      enemy_evade: 2,
      enemy_damage: 1,
      enemy_horror: 1,
    },
    {
      code: '01089',
      name: 'Guts',
      real_name: 'Guts',
      text: 'PARTNER SECRET HAND CARD SHOULD NEVER APPEAR',
    },
    {
      code: '01090',
      name: 'Perception',
      real_name: 'Perception',
      text: 'HIDDEN DECK TOP CARD SHOULD NEVER APPEAR',
    },
    {
      code: '01164',
      name: 'Rotting Remains',
      real_name: 'Rotting Remains',
      text: 'HIDDEN ENCOUNTER DECK CARD SHOULD NEVER APPEAR',
    },
  ],
  [
    { code: '01001', name: '罗兰·班克斯', real_name: 'Roland Banks' },
    { code: '01002', name: '黛西·沃克', real_name: 'Daisy Walker' },
    { code: '01087', name: '手电筒', real_name: 'Flashlight' },
    { code: '01020', name: '大砍刀', real_name: 'Machete' },
    { code: '01111', name: '书房', real_name: 'Study' },
    { code: '01112', name: '走廊', real_name: 'Hallway' },
    { code: '01159', name: '食尸鬼随从', real_name: 'Ghoul Minion' },
  ],
);

function buildSampleGame(): RawGame {
  return {
    id: 'game-1',
    name: 'The Gathering',
    gameState: { tag: 'IsActive' },
    phase: 'InvestigationPhase',
    activeInvestigatorId: '01001',
    scenarioSteps: 14,
    totalDoom: 2,
    totalClues: 3,
    encounterDeckSize: 18,
    investigators: {
      '01001': {
        id: '01001',
        playerId: 'ai-player',
        cardCode: '01001',
        health: 9,
        sanity: 5,
        willpower: 3,
        intellect: 3,
        combat: 4,
        agility: 2,
        modifiedWillpower: 4,
        modifiedIntellect: 3,
        modifiedCombat: 6,
        modifiedAgility: 2,
        tokens: { Damage: 1, Horror: 1, Resource: 4, Clue: 1 },
        location: 'loc-study',
        remainingActions: 3,
        engagedEnemies: ['enemy-1'],
        assets: ['asset-1'],
        hand: [
          { tag: 'PlayerCard', contents: { id: 'card-hand-1', cardCode: '01087' } },
          { tag: 'PlayerCard', contents: { id: 'card-facedown', cardCode: '01090', facedown: true } },
        ],
        deck: [{ id: 'deck-top-1', cardCode: '01090' }],
        deckSize: 22,
        connectedLocations: ['loc-hall'],
        playProhibitions: [['card-hand-1', []]],
      },
      '01002': {
        id: '01002',
        playerId: 'human-player',
        cardCode: '01002',
        health: 5,
        sanity: 9,
        willpower: 3,
        intellect: 5,
        combat: 2,
        agility: 2,
        tokens: { Resource: 5, Clue: 2 },
        location: 'loc-study',
        remainingActions: 3,
        engagedEnemies: [],
        assets: [],
        hand: [{ tag: 'PlayerCard', contents: { id: 'partner-secret', cardCode: '01089' } }],
        deckSize: 24,
      },
    },
    locations: {
      'loc-study': {
        id: 'loc-study',
        cardCode: '01111',
        revealed: true,
        modifiedShroud: 2,
        printedShroud: 2,
        tokens: { Clue: 2 },
        investigators: ['01001', '01002'],
        connectedLocations: ['loc-hall'],
      },
      'loc-hall': {
        id: 'loc-hall',
        cardCode: '01112',
        revealed: false,
        modifiedShroud: null,
        tokens: {},
        investigators: [],
        connectedLocations: ['loc-study'],
      },
    },
    enemies: {
      'enemy-1': {
        id: 'enemy-1',
        cardCode: '01159',
        modifiedFight: 3,
        modifiedHealth: 2,
        modifiedEvade: 2,
        healthDamage: 1,
        sanityDamage: 1,
        exhausted: false,
        engagedInvestigators: ['01001'],
        placement: { tag: 'InThreatArea', contents: '01001' },
      },
    },
    assets: {
      'asset-1': {
        id: 'asset-1',
        cardCode: '01020',
        controller: '01001',
        tokens: {},
      },
    },
    acts: {},
    agendas: {
      '01105': {
        id: '01105',
        doom: 2,
        modifiedDoomThreshold: 3,
      },
    },
    scenario: {
      id: '01104',
      name: { title: 'The Gathering' },
      chaosBag: {
        chaosTokens: [{ face: 'Zero' }, { face: 'MinusOne' }, { face: 'AutoFail' }],
      },
      encounterDeck: [{ id: 'enc-top', cardCode: '01164' }],
    },
    skillTest: {
      investigator: '01001',
      type: { tag: 'SkillSkillTestType', contents: 'SkillCombat' },
      modifiedDifficulty: 3,
      modifiedSkillValue: 5,
      step: 'CommitCardsFromHandToSkillTestStep',
      valueBreakdown: {
        skillValue: 5,
        difficulty: 3,
        failTies: false,
        tokens: [
          { face: 'Zero', count: 2, value: 0, autoFail: false, autoSuccess: false, revealsAnother: false },
          { face: 'MinusTwo', count: 1, value: -2, autoFail: false, autoSuccess: false, revealsAnother: false },
          { face: 'AutoFail', count: 1, value: null, autoFail: true, autoSuccess: false, revealsAnother: false },
        ],
      },
    },
    question: {},
  };
}

test('active Acts serialize fixed and per-player clue costs and the explicit deficit', () => {
  const game = buildSampleGame();
  game.playerCount = 2;
  for (const inv of Object.values(game.investigators)) inv.tokens = { Clue: 2 };
  const db = CardDb.fromInMemory([
    { code: '01108', name: 'Trapped', clues: 2 },
    { code: '01109', name: 'The Barrier', clues: 3 },
    { code: '02122', name: 'Fixed Cost', clues: 2, clues_fixed: true },
    { code: '01112', name: 'Hallway' },
  ]);
  game.locations['loc-study'].cardCode = '01112';
  for (const [code, expected] of [['01108', '4 / required 4 (need 0 more)'], ['01109', '4 / required 6 (need 2 more)'], ['02122', '4 / required 2 (need 0 more)']]) {
    game.acts = { [code]: { id: code, sequence: [1, 'A'] } };
    const state = serializeGameState(game, 'ai-player', db);
    assert.ok(state.summaryEn.includes(`team spendable clues ${expected}`), state.summaryEn.split('\n').find((l) => l.startsWith('Act:')));
    assert.ok(state.compactStateForL1.includes(`team spendable clues ${expected}`));
    if (code === '01109') assert.match(state.summaryEn, /NOT sufficient to advance yet/);
  }
  game.acts = { '02122': { id: '02122', advanceCost: { tag: 'GroupClueCost', contents: [{ tag: 'Static', contents: 5 }, { tag: 'Anywhere' }] } } };
  assert.match(serializeGameState(game, 'ai-player', db).summaryEn, /team spendable clues 4 \/ required 5 \(need 1 more\)/);
});

test('coach prepares for the Ghoul Priest only on the active front of Gathering Act 2', () => {
  const game = buildSampleGame();
  game.skillTest = null;
  game.acts = { '01109': { id: '01109', sequence: { tag: 'Sequence', contents: [2, 'A'] } } };
  const hints = () => serializeGameState(game, 'ai-player', testDb).coachHints;
  assert.match(hints().find((hint) => hint.id === 'gathering-act-two-prep')?.text ?? '', /ally with horror soak.*before advancing/);
  assert.doesNotMatch(hints().map((hint) => hint.text).join(' '), /damage-dealing weapon/);
  const investigator = game.investigators['01001'];
  game.assets['ally'] = { id: 'ally', cardCode: '01018', slots: ['AllySlot'], sanity: 1 };
  investigator.assets!.push('ally');
  assert.match(hints()[0]?.text ?? '', /Hallway must hold 6 clues/);
  assert.doesNotMatch(hints()[0]?.text ?? '', /get .* in play/, 'team already has a weapon and horror soak');
  investigator.assets = [];
  assert.match(hints().find((hint) => hint.id === 'gathering-act-two-prep')?.text ?? '', /weapon and an ally/);
  game.acts['01109'].sequence = { tag: 'Sequence', contents: [2, 'B'] };
  assert.equal(hints().length, 0);
  game.acts['01109'].sequence = [2, 'A'];
  game.scenario!.id = '01120';
  assert.deepEqual(hints().map((hint) => hint.id), ['midnight-masks-cultist-clock']);
  game.scenario!.id = '01142';
  assert.deepEqual(hints().map((hint) => hint.id), ['devourer-below-ritual-clock']);
  game.scenario!.id = '01104';
  game.inSetup = true;
  assert.equal(hints().length, 0);
});

test('coach warns at two sanity and adds the Gathering agenda warning only near its threshold', () => {
  const game = buildSampleGame();
  game.skillTest = null;
  game.leadInvestigatorId = '01001';
  game.agendas['01105'].sequence = { agendaSequenceStep: 1, agendaSequenceSide: 'A' };
  const investigator = game.investigators['01001'];
  investigator.tokens = [['Horror', 1], ['Horror', 2]];
  const hints = () => serializeGameState(game, 'ai-player', testDb).coachHints.map((hint) => hint.text);
  assert.ok(hints().some((text) => /Roland Banks has 2 sanity left/.test(text)));
  assert.ok(hints().some((text) => /Agenda 1 .* its 2 horror could defeat lead investigator Roland Banks/.test(text)));
  game.agendas['01105'].modifiedDoomThreshold = 4;
  assert.equal(hints().length, 1);
  investigator.tokens = { Horror: 2 };
  assert.equal(hints().length, 0);
});

test('Hunting Nightgaunt advice needs engagement or the matching evade test, not just a copy on the board', () => {
  const game = buildSampleGame();
  const enemy = game.enemies['enemy-1'];
  enemy.cardCode = '01172';
  const hasHint = () => serializeGameState(game, 'ai-player', testDb).coachHints.some((hint) => hint.id === 'hunting-nightgaunt-evade');
  assert.equal(hasHint(), false, 'unrelated combat test');
  game.skillTest!.action = 'Evade';
  game.skillTest!.target = { tag: 'EnemyTarget', contents: enemy.id };
  assert.equal(hasHint(), true);
  game.skillTest = null;
  assert.equal(hasHint(), true);
  enemy.engagedInvestigators = ['01002'];
  assert.equal(hasHint(), false, 'only the other investigator is engaged');
});

test('coach warns about a lethal opportunity attack only for a ready engaged enemy and a confirmed provoking action', () => {
  const game = buildSampleGame();
  game.skillTest = null;
  game.investigators['01001'].tokens = { Damage: 8 };
  const enemy = game.enemies['enemy-1'];
  const draft = (usesAction: boolean) => formatQuestion({
    tag: 'PlayerWindowChooseOne',
    choices: [
      {
        tag: 'ComponentLabel',
        component: { tag: 'InvestigatorComponent', investigatorId: '01001', tokenType: 'ResourceToken' },
        messages: [{ tag: 'TakeResources', contents: ['01001', 1, { tag: 'ResourceSource' }, usesAction] }],
      },
      { tag: 'EndTurnButton' },
    ],
  }, game, 'ai-player', testDb);
  const advice = (usesAction: boolean) => {
    const question = draft(usesAction);
    assert.equal(question.kind, 'choice');
    return formatCoachHints(serializeGameState(game, 'ai-player', testDb).coachHints, question);
  };
  assert.match(advice(true), /Ghoul Minion \(1 damage vs 1 health\).*without soak or cancellation/);
  assert.equal(advice(false), '');
  enemy.exhausted = true;
  assert.equal(advice(true), '');
  enemy.exhausted = false;
  enemy.modifiers = [{ type: { tag: 'CannotMakeAttacksOfOpportunity' } }];
  assert.equal(advice(true), '');
  enemy.modifiers = [];
  game.investigators['01001'].modifiers = [{ type: { tag: 'ActionDoesNotCauseAttacksOfOpportunity', contents: 'Resource' } }];
  assert.equal(advice(true), '');
});

test('StateSerializer uses engine-computed stats, calculates skill test win rate, builds EN->ZH glossary, and detects keywords', () => {
  const result = serializeGameState(buildSampleGame(), 'ai-player', testDb);

  // Engine-computed modified skills & enemy stats
  assert.match(result.summaryEn, /Willpower 4 \/ Intellect 3 \/ Combat 6 \/ Agility 2/);
  assert.match(result.summaryEn, /Ghoul Minion \[Fight 3 \/ HP 2\/2 \/ Evade 2/);
  // Exact chaos bag pass rate: 3 of 4 tokens pass = 75%
  assert.equal(result.skillTestWinRate, 0.75);
  assert.match(result.summaryEn, /pass rate 75%/);
  // Play prohibition surfaced
  assert.match(result.summaryEn, /PLAY-BANNED/);
  // Glossary maps English -> Chinese UI names
  assert.ok(result.glossaryLines.some((l) => l.includes('Flashlight = 手电筒')));
  assert.ok(result.glossaryLines.some((l) => l.includes('Ghoul Minion = 食尸鬼随从')));
  // On-demand keywords detected (Hunter + Retaliate on Ghoul Minion)
  const kwIds = result.detectedKeywords.map((k) => k.id);
  assert.ok(kwIds.includes('hunter'));
  assert.ok(kwIds.includes('retaliate'));
  // Crisis detection (agenda 2/3 doom + engaged ready enemy)
  assert.equal(result.isCrisis, true);
});

test('StateSerializer strictly strips hidden deck order, encounter deck, partner hand, facedown cards, and unrevealed location fronts', () => {
  const result = serializeGameState(buildSampleGame(), 'ai-player', testDb);

  // Partner's secret hand card must NEVER appear
  assert.ok(!result.summaryEn.includes('PARTNER SECRET HAND CARD'));
  assert.ok(!result.summaryEn.includes('Guts'));
  // AI's unrevealed deck ordering must NEVER appear
  assert.ok(!result.summaryEn.includes('HIDDEN DECK TOP CARD'));
  assert.ok(!result.summaryEn.includes('Perception'));
  // Encounter deck contents must NEVER appear
  assert.ok(!result.summaryEn.includes('HIDDEN ENCOUNTER DECK CARD'));
  assert.ok(!result.summaryEn.includes('Rotting Remains'));
  // Unrevealed location front text must NEVER appear (only back text allowed)
  assert.ok(!result.summaryEn.includes('SECRET FRONT HALLWAY TEXT'));
  assert.ok(result.summaryEn.includes('Dark narrow hallway back side.'));
  // Facedown card in hand is masked
  assert.ok(result.summaryEn.includes('[Facedown Card]'));
});

test('StateSerializer parses raw Haskell wire format (tuple tokens, placement AtLocation, mode.These)', () => {
  const wireGame: RawGame = {
    id: 'wire-1',
    gameState: { tag: 'IsActive' },
    phase: 'InvestigationPhase',
    activeInvestigatorId: 'c01002',
    scenarioSteps: 9,
    totalDoom: 0,
    totalClues: 0,
    investigators: {
      c01002: {
        id: 'c01002',
        playerId: 'ai-p',
        cardCode: 'c01002',
        health: 5,
        sanity: 9,
        willpower: 3,
        intellect: 5,
        combat: 2,
        agility: 2,
        modifiedIntellect: 5,
        tokens: [['Resource', 5], ['Clue', 1]],
        placement: { tag: 'AtLocation', contents: 'loc-study' },
        remainingActions: 3,
        hand: [],
      },
    },
    locations: {
      'loc-study': {
        id: 'loc-study',
        cardCode: 'c01111',
        revealed: true,
        modifiedShroud: 2,
        tokens: [['Clue', 4]],
        investigators: ['c01002'],
        connectedLocations: [],
      },
    },
    enemies: {},
    assets: {},
    acts: {},
    agendas: {},
    mode: {
      These: [
        { id: '01', name: 'Night of the Zealot' },
        { id: '01104', name: { title: 'The Gathering' }, chaosBag: { chaosTokens: [{ face: 'Zero' }] } },
      ],
    },
    question: {},
  };

  const result = serializeGameState(wireGame, 'ai-p', testDb);
  assert.match(result.summaryEn, /Location: Study/);
  assert.match(result.summaryEn, /Resources: 5/);
  assert.match(result.summaryEn, /Clues: 1/);
  assert.match(result.summaryEn, /Study: Shroud=2, Clues=4/);
  assert.match(result.compactStateForL1, /Loc=Study\(Shroud=2,Clues=4\)/);
  assert.match(result.compactStateForL1, /Res=5 Clues=1/);
});
