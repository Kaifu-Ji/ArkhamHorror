import test from 'node:test';
import assert from 'node:assert/strict';
import { CardDb } from '../src/data/cardDb.js';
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

test('board facts separate printed spawns from live elite enemies and expose active Act clue costs', () => {
  const game = buildSampleGame();
  game.roundCount = 1;
  const db = CardDb.fromInMemory([
    { code: '01108', name: 'Search', text: 'An objective.\n[action] The investigators spend 2 clues per investigator, as a group: Draw the top card.' },
    { code: '01105', name: 'The Clock', text: 'Spawn the Hidden Boss.' },
    { code: '01157', name: 'Hidden Boss', traits: 'Monster. Elite.' },
  ]);
  game.acts = { '01108': { id: '01108', sequence: [1, 'A'] } };
  game.agendas = { '01105': { id: '01105', sequence: { agendaSequenceStep: 1, agendaSequenceSide: 'A' }, doomThreshold: { tag: 'Static', contents: 5 } } };
  const boss = { id: 'boss', cardCode: '01157', placement: { tag: 'OutOfPlay', contents: 'SetAsideZone' } };
  game.enemies = { boss };
  const before = serializeGameState(game, 'ai-player', db);
  assert.match(before.summaryEn, /Agenda 1A: The Clock .*total doom 2 \/ threshold 5/);
  assert.match(before.summaryEn, /Agenda card text \(rules\/conditions, not a record of what has happened\): Spawn the Hidden Boss/);
  assert.match(before.compactStateForL1, /Live Elite Enemies in Play: NONE/);
  assert.match(before.compactStateForL1, /Active Act ability: \[Action\].*printed clue check 3\/4; not enough clues/i);
  boss.placement = { tag: 'AtLocation', contents: 'loc-study' };
  const after = serializeGameState(game, 'ai-player', db);
  assert.match(after.summaryEn, /Live Elite Enemies in Play: Hidden Boss/);
  assert.notEqual(after.assessment?.boardKey, before.assessment?.boardKey);
});

test('ordinary or unknown Agenda pressure is not a crisis; only the public last card or real danger is', () => {
  const game = buildSampleGame();
  game.acts = { objective: { id: 'objective', sequence: [1, 'A'] } };
  game.agendas = { clock: { id: 'clock', deckId: 1, doom: 2, modifiedDoomThreshold: 3 } };
  game.scenario!.agendaStack = [[1, [{ id: 'card', cardCode: 'clock' }, { id: 'hidden', cardCode: 'secretNextAgendaCode' }]]];
  const inspect = (player = 'ai-player') => serializeGameState(game, player, testDb, undefined, 7);
  const first = inspect();
  assert.equal(first.isCrisis, false, 'one nonlethal engaged enemy and an ordinary flip');
  assert.equal(first.roundHint, 7);
  assert.ok(first.assessment);
  assert.equal(first.assessment.key, inspect('human-player').assessment?.key);
  assert.doesNotMatch(first.summaryEn, /secretNextAgendaCode/);
  game.scenario!.agendaStack = undefined;
  assert.equal(inspect().isCrisis, false);
  game.scenario!.agendaStack = [[1, [{ id: 'card', cardCode: 'clock' }]]];
  assert.match(inspect().crisisReasons.join(), /Final Agenda/);
  game.totalDoom = 0;
  game.investigators['01001'].tokens = { Damage: 8 };
  assert.match(inspect().crisisReasons.join(), /low vitals|lethal/i);
});

test('preflight exposes a threatened exit, counts each enemy once, and preserves legal help or escape', () => {
  const game = buildSampleGame();
  game.skillTest = undefined;
  const ai = game.investigators['01001'];
  const ally = game.investigators['01002'];
  ally.remainingActions = 3;
  ally.resigned = true;
  ai.tokens = { Damage: 8 };
  ai.remainingActions = 1;
  const exit = game.locations['loc-hall'];
  exit.revealed = true;
  game.enemies.another = { ...game.enemies['enemy-1'], id: 'another', engagedInvestigators: [], placement: { tag: 'AtLocation', contents: exit.id } };
  game.enemies.hidden = { ...game.enemies.another, id: 'hidden', placement: { tag: 'OutOfPlay' }, healthDamage: 9 };
  const db = CardDb.fromInMemory([
    { code: exit.cardCode, name: 'Exit', text: '[action] Resign. Leave.' },
    { code: '01159', name: 'Threat', text: 'Hunter.' },
    { code: ally.cardCode, name: 'Partner' },
  ]);
  const ask = () => formatQuestion({ tag: 'PlayerWindowChooseOne', choices: [
    { tag: 'AbilityLabel', ability: { source: { tag: 'LocationSource', contents: exit.id },
      type: { tag: 'ActionAbility', actions: 'Move', cost: { tag: 'ActionCost', contents: 1 } } } },
    { tag: 'EndTurnButton' },
  ] }, game, 'ai-player', db);
  const result = ask();
  assert.equal(result.kind, 'choice');
  assert.equal(result.options[0].highConsequence, true);
  assert.match(result.options[0].labelEn, /2 ready enemy.*up to 2\/2 in Enemy phase/);
  assert.match(result.options[0].labelEn, /no action left for a normal Resign/);
  assert.equal(result.options[0].answerIndex, 0, 'warning never removes the legal option');
  ai.remainingActions = 2;
  const withExitTime = ask();
  assert.equal(withExitTime.kind, 'choice');
  assert.match(withExitTime.options[0].labelEn, /1 actions after move/);
  assert.doesNotMatch(withExitTime.options[0].labelEn, /no action left/);
  const state = serializeGameState(game, 'ai-player', db);
  assert.match(state.summaryEn, /Partner: out of play; no rescue/);
  assert.equal(state.partnerCanAct, false);
  ally.resigned = false;
  ally.endedTurn = true;
  assert.match(serializeGameState(game, 'ai-player', db).summaryEn, /still-legal passive\/reaction support/);
});

test('public tactical math is unchanged by scenario code and hides unrevealed data', () => {
  const game = buildSampleGame();
  game.skillTest = null;
  const investigator = game.investigators['01001'];
  investigator.tokens = { Damage: 8, Resource: 0 };
  game.totalDoom = undefined;
  game.assets['asset-1'].tokens = { Doom: 1 };
  game.locations['far'] = { id: 'far', cardCode: '99999', revealed: true, tokens: { Clue: 2 } };
  game.locations['loc-hall'].connectedLocations!.push('far');
  const db = CardDb.fromInMemory([
    { code: '99999', name: 'Exit', text: 'Resign. Leave.', victory: 1 },
    { code: '01020', name: 'Rifle', traits: 'Weapon.', text: '[action]: Fight. This attack deals +2 damage.' },
    { code: '01087', name: 'Tool', type_code: 'asset', text: 'Investigate.', cost: 2 },
  ]);
  const inspect = () => serializeGameState(game, 'ai-player', db);
  const original = inspect();
  assert.match(original.summaryEn, /Exit: 2 moves \(2 clues, Victory 1, printed Resign/);
  assert.match(original.summaryEn, /Rifle: 3 damage\/hit.*1 hits/);
  assert.match(original.compactStateForL1, /LETHAL enemy-phase threat 1 damage\/1 horror/);
  assert.match(original.compactStateForL1, /Tool \(2 resource gap at printed cost\).*Hand 2\/8 base/);
  assert.match(original.summaryEn, /total doom 3 \/ threshold 3/);
  game.scenario!.id = '99998';
  assert.deepEqual(inspect().coachHints, original.coachHints);
  assert.deepEqual(original.coachHints.map(({ id }) => id), ['enemy-phase-survival']);
  game.assets['asset-1'].health = 1;
  assert.equal(inspect().coachHints.length, 0, 'controllable soak changes the lethal threshold');
});

test('choices tag aggregate opportunity attacks and distinguish action costs from free effects', () => {
  const game = buildSampleGame();
  game.skillTest = null;
  game.investigators['01001'].tokens = { Damage: 8 };
  const enemy = game.enemies['enemy-1'];
  game.enemies['enemy-2'] = { ...enemy, id: 'enemy-2' };
  const draft = (usesAction: boolean) => formatQuestion({
    tag: 'PlayerWindowChooseOne',
    choices: [
      {
        tag: 'ComponentLabel',
        component: { tag: 'InvestigatorComponent', investigatorId: '01001', tokenType: 'ResourceToken' },
        messages: [{ tag: 'TakeResources', contents: ['01001', 1, { tag: 'ResourceSource' }, usesAction] }],
      },
      { tag: 'AbilityLabel', ability: { type: { tag: 'ActionAbility', actions: 'Fight' } } },
      { tag: 'AbilityLabel', ability: { type: { tag: 'ActionAbility', actions: 'Investigate' } } },
      { tag: 'EndTurnButton' },
    ],
  }, game, 'ai-player', testDb);
  const advice = (usesAction: boolean) => {
    const question = draft(usesAction);
    assert.equal(question.kind, 'choice');
    assert.doesNotMatch(question.options[1].labelEn, /AoO/);
    assert.match(question.options[2].labelEn, /base pass 67%/);
    return question.options[0].labelEn;
  };
  assert.match(advice(true), /LETHAL AoO: \+2 damage, \+2 horror/);
  assert.doesNotMatch(advice(false), /AoO/);
  delete game.enemies['enemy-2'];
  enemy.exhausted = true;
  assert.doesNotMatch(advice(true), /AoO/);
  enemy.exhausted = false;
  enemy.modifiers = [{ type: { tag: 'CannotMakeAttacksOfOpportunity' } }];
  assert.doesNotMatch(advice(true), /AoO/);
  enemy.modifiers = [];
  game.investigators['01001'].modifiers = [{ type: { tag: 'ActionDoesNotCauseAttacksOfOpportunity', contents: 'Resource' } }];
  assert.doesNotMatch(advice(true), /AoO/);
});

test('active test reports bounded redraw odds and all three commit alternatives', () => {
  const game = buildSampleGame();
  const breakdown = game.skillTest!.valueBreakdown!;
  breakdown.tokens.push({
    face: 'CurseToken', count: 1, value: -2, autoFail: false, autoSuccess: false, revealsAnother: true,
  });
  const result = serializeGameState(game, 'ai-player', testDb);
  assert.equal(result.skillTestWinRate, null, 'a one-token calculation is not exact for redraws');
  assert.match(result.compactStateForL1, /pass rate 60%–80%.*\+3 -> 60%–80%/);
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
  assert.equal(result.isCrisis, false, 'ordinary or unknown clock pressure plus one nonlethal enemy');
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

test('opening deck and remaining draws are unordered and update when cards are seen', () => {
  const game = buildSampleGame();
  const inv = game.investigators['01001'];
  const gun = { id: 'gun-do-not-print', cardCode: '01016' };
  const tool = { id: 'tool-do-not-print', cardCode: '01087' };
  const weakness = { id: 'weak-do-not-print', cardCode: '01007' };
  const db = CardDb.fromInMemory([
    { code: '01016', name: 'Weapon', traits: 'Weapon.', text: 'Fight.' },
    { code: '01087', name: 'Clue Tool', text: 'Investigate.' },
    { code: '01007', name: 'Known Weakness', subtype_code: 'weakness' },
  ]);
  game.campaign = { decks: { [inv.id]: [gun, tool, weakness] } };
  inv.hand = [];
  inv.deck = [gun, tool, weakness];
  inv.deckSize = 3;
  const inspect = () => serializeGameState(game, 'ai-player', db);
  const initial = inspect();
  assert.match(initial.ownDeckForOpening ?? '', /Weapons: Weapon x1.*\nClue engines: Clue Tool x1.*\nWeaknesses: Known Weakness x1/);
  assert.match(initial.summaryEn, /Weapons 1 \(Weapon x1; about 33% per draw\).*Clue engines 1.*Weaknesses 1/);
  assert.doesNotMatch(JSON.stringify(initial), /do-not-print/);
  inv.deck = [weakness, gun, tool];
  game.campaign.decks![inv.id] = [tool, weakness, gun];
  assert.deepEqual(inspect(), initial);
  inv.deck = undefined;
  inv.deckSize = 1;
  inv.discard = [weakness];
  game.assets[gun.id] = { ...gun, owner: inv.id };
  assert.match(inspect().summaryEn, /estimate; unknown cards may remain.*Weapons 0.*Clue engines 1.*Weaknesses 0/);
  inv.hand = [tool];
  inv.deckSize = 0;
  assert.match(inspect().summaryEn, /Draw pile empty/);
  assert.equal(inspect().ownDeckForOpening, initial.ownDeckForOpening);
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
