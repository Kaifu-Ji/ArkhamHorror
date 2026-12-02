import test from 'node:test';
import assert from 'node:assert/strict';
import { CardDb } from '../src/data/cardDb.js';
import { evaluateL0Rule } from '../src/brain/l0Rules.js';
import {
  formatQuestion,
  validateAmountsSelection,
  computeValidAmountsFallback,
} from '../src/translator/choiceFormatter.js';
import type { RawGame, RawQuestion } from '../src/types/arkham.js';

const db = CardDb.fromInMemory(
  [
    { code: '01001', name: 'Roland Banks', real_name: 'Roland Banks' },
    { code: '01020', name: 'Machete', real_name: 'Machete', cost: 3, text: '[action] Fight. +1 combat.' },
    { code: '01111', name: 'Study', real_name: 'Study', text: 'Study revealed.' },
    { code: '01159', name: 'Ghoul Minion', real_name: 'Ghoul Minion', health: 2 },
    { code: '02021', name: 'Strange Solution', cost: 1, skill_wild: 1, skill_intellect: 1, text: 'Identify the solution.' },
  ],
  [
    { code: '01001', name: '罗兰·班克斯', real_name: 'Roland Banks' },
    { code: '01020', name: '大砍刀', real_name: 'Machete' },
    { code: '01111', name: '书房', real_name: 'Study' },
    { code: '01159', name: '食尸鬼随从', real_name: 'Ghoul Minion' },
  ],
  { label: { continue: 'Continue', doneCommitting: 'Done committing' } },
  { label: { continue: '继续', doneCommitting: '结束投入' } },
);

const baseGame: RawGame = {
  id: 'g1',
  gameState: { tag: 'IsActive' },
  phase: 'InvestigationPhase',
  activeInvestigatorId: '01001',
  scenarioSteps: 42,
  investigators: {
    '01001': {
      id: '01001',
      playerId: 'p2',
      cardCode: '01001',
      health: 9,
      sanity: 5,
      willpower: 3,
      intellect: 3,
      combat: 4,
      agility: 2,
      location: 'loc1',
      hand: [{ tag: 'PlayerCard', contents: { id: 'card-machete', cardCode: '01020' } }],
    },
  },
  locations: {
    loc1: { id: 'loc1', cardCode: '01111', revealed: true, modifiedShroud: 2, tokens: { Clue: 2 } },
  },
  enemies: {
    e1: { id: 'e1', cardCode: '01159', modifiedFight: 2, modifiedHealth: 2, modifiedEvade: 2 },
  },
  assets: {},
  acts: {},
  agendas: {},
  question: {},
};

test('a blank optional payment prompt exposes the asset and does not imply personal resources', () => {
  const cost = { tag: 'UseCost', contents: [{ tag: 'AssetWithId', contents: 'weapon' }, 'Charge', 1] };
  const question: RawQuestion = {
    tag: 'PayCostQuestion',
    cost: { tag: 'UpTo', contents: [{ tag: 'Fixed', contents: 1 }, cost] },
    question: {
      tag: 'ChoosePaymentAmounts', label: '',
      paymentAmountChoices: [{ title: 'Roland', choiceId: 'pay', investigatorId: '01001', minBound: 0, maxBound: 1,
        message: { tag: 'PayCost', contents: ['cost-id', '01001', false, cost] } }],
    },
  };
  const option = formatQuestion(question, { ...baseGame, assets: { weapon: { id: 'weapon', cardCode: '01020' } } }, 'p2', db);
  assert.equal(option.kind, 'payment_amounts');
  if (option.kind !== 'payment_amounts') return;
  assert.match(option.promptEn, /optional.*Charge.*Machete.*not investigator resources/);
  assert.match(option.slots[0].labelEn, /Roland.*Charge.*Machete/);
  assert.deepEqual(option.buildAnswer({ pay: 1 }), {
    tag: 'PaymentAmountsAnswer', contents: { amounts: { pay: 1 }, questionVersion: 42, playerId: 'p2' },
  });
});

test('wrapped wire commit and uncommit options show relevant icons and odds, not a forced start', () => {
  const solution = { tag: 'PlayerCard', contents: { id: 'solution', cardCode: 'c02021' } };
  const otherSolution = { ...solution, contents: { ...solution.contents, id: 'committed-solution' } };
  const commit = { tag: 'SkillTestMessage', contents: { tag: 'SkillTestCommitCard_', contents: ['01001', solution] } };
  const game: RawGame = {
    ...baseGame,
    investigators: {
      '01001': { ...baseGame.investigators['01001'], hand: [solution] },
    },
    skillTest: {
      type: { tag: 'SkillSkillTest', contents: 'SkillAgility' },
      iconValues: [[{ tag: 'SkillIcon', contents: 'SkillAgility' }, 1], [{ tag: 'WildIcon' }, 1]],
      committedCards: { '01001': [otherSolution] },
      valueBreakdown: {
        skillValue: 3, difficulty: 4, failTies: false,
        tokens: [
          { face: 'PlusOne', count: 2, value: 1, autoFail: false, autoSuccess: false, revealsAnother: false },
          { face: 'Zero', count: 2, value: 0, autoFail: false, autoSuccess: false, revealsAnother: false },
          { face: 'MinusOne', count: 7, value: -1, autoFail: false, autoSuccess: false, revealsAnother: false },
          { face: 'MinusTwo', count: 4, value: -2, autoFail: false, autoSuccess: false, revealsAnother: false },
          { face: 'AutoFail', count: 1, value: null, autoFail: true, autoSuccess: false, revealsAnother: false },
        ],
      },
    },
  };
  const q = formatQuestion({
    tag: 'ChooseOne',
    choices: [
      { tag: 'TargetLabel', target: { tag: 'CardIdTarget', contents: 'solution' }, messages: [commit, { tag: 'Do', contents: commit }] },
      { tag: 'TargetLabel', target: { tag: 'CardIdTarget', contents: 'committed-solution' }, messages: [
        { tag: 'Run', contents: [{ tag: 'Do', contents: { tag: 'SkillTestMessage', contents:
          { tag: 'SkillTestUncommitCard_', contents: ['01001', otherSolution] },
        } }] },
      ] },
      { tag: 'StartSkillTestButton' },
    ],
  }, game, 'p2', db);
  assert.equal(q.kind, 'choice');
  assert.equal(q.category, 'skill_commit');
  assert.equal(evaluateL0Rule(q), null, 'L0 must not skip the live commit window');
  assert.deepEqual(q.options.map((o) => o.kind), ['commit', 'uncommit', 'start_test']);
  assert.match(q.options[0].labelEn, /Commit Strange Solution.*\+1 Agility.*25% pass/);
  assert.doesNotMatch(q.options[0].labelEn, /cost 1/);
  assert.equal(q.options[0].detailEn, 'Identify the solution.');
  assert.match(q.options[1].labelEn, /Uncommit Strange Solution.*already committed/);
});

test('a skill window with an unrecognized action is not skipped by L0', () => {
  const next = { tag: 'StartSkillTestButton' };
  const unknown = { tag: 'TargetLabel', target: { tag: 'CardIdTarget', contents: 'card-machete' }, messages: [{ tag: 'FutureGameEffect' }] };
  const q = formatQuestion({ tag: 'ChooseOne', choices: [unknown, next] }, baseGame, 'p2', db);
  assert.equal(evaluateL0Rule(q), null);
});

test('a ceiling-odds commit is removable only when it has no printed or success-margin benefit', () => {
  const cards = CardDb.fromInMemory([
    { code: '03022', name: 'Scene of the Crime', type_code: 'event', skill_combat: 1, text: 'Discover 1 clue.' },
    { code: '01025', name: 'Vicious Blow', type_code: 'skill', skill_combat: 1, text: 'If this test succeeds, deal +1 damage.' },
    { code: '01001', name: 'Tester' },
    { code: '02002', name: 'Other tester', text: 'After you succeed at an investigation by 2 or more, discover 1 clue.' },
  ]);
  const choose = (cardCode: string) => ({
    tag: 'TargetLabel', target: { tag: 'CardCodeTarget', contents: cardCode },
    messages: [{ tag: 'SkillTestMessage', contents: { tag: 'SkillTestCommitCard_' } }],
  });
  const question: RawQuestion = { tag: 'ChooseOne', choices: [choose('03022'), choose('01025'), { tag: 'StartSkillTestButton' }] };
  const game: RawGame = { ...baseGame, skillTest: {
    investigator: '01001', type: { tag: 'SkillSkillTest', contents: 'SkillCombat' },
    valueBreakdown: {
      skillValue: 9, difficulty: 4, failTies: false,
      tokens: [
        { face: 'MinusFive', count: 15, value: -5, autoFail: false, autoSuccess: false, revealsAnother: false },
        { face: 'AutoFail', count: 1, value: null, autoFail: true, autoSuccess: false, revealsAnother: false },
      ],
    },
  } };
  const normal = formatQuestion(question, game, 'p2', cards);
  assert.equal(normal.kind, 'choice');
  assert.match(normal.options[0].labelEn, /Scene of the Crime.*94% pass/);
  assert.equal(normal.options[0].noBenefitCommit, true);
  assert.equal(normal.options[1].noBenefitCommit, false);

  const marginTester = { ...game, investigators: { '01001': { ...game.investigators['01001'], cardCode: '02002' } } };
  const marginSensitive = formatQuestion(question, marginTester, 'p2', cards);
  assert.equal(marginSensitive.kind, 'choice');
  assert.equal(marginSensitive.options[0].noBenefitCommit, false);
});

test('fight targets warn about missing against an enemy engaged with a teammate, not an evade', () => {
  const ally = { ...baseGame.investigators['01001'], id: 'ally', playerId: 'p1', engagedEnemies: ['e1'] };
  const game = { ...baseGame, investigators: { ...baseGame.investigators, ally } };
  const question = formatQuestion({
    tag: 'ChooseOne',
    choices: [
      { tag: 'FightLabel', enemyId: 'e1' },
      { tag: 'EvadeLabel', enemyId: 'e1' },
      { tag: 'TargetLabel', target: { tag: 'EnemyTarget', contents: 'e1' }, messages: [{ tag: 'FightMessage', contents: { tag: 'AttackTarget_' } }] },
    ],
  }, game, 'p2', db);
  assert.equal(question.kind, 'choice');
  assert.match(question.options[0].labelEn, /FRIENDLY FIRE ON MISS.*Roland Banks/);
  assert.doesNotMatch(question.options[1].labelEn, /FRIENDLY FIRE/);
  assert.match(question.options[2].labelEn, /FRIENDLY FIRE ON MISS/);
});

test('an available Investigate at a revealed empty location is marked, without hiding the action', () => {
  const raw: RawQuestion = {
    tag: 'ChooseOne',
    choices: [{ tag: 'InvestigateLabel', locationId: 'loc1' }],
  };
  const empty = { ...baseGame, locations: { loc1: { ...baseGame.locations.loc1, tokens: { Clue: 0 } } } };
  const full = formatQuestion(raw, baseGame, 'p2', db);
  const out = formatQuestion(raw, empty, 'p2', db);
  assert.equal(full.kind, 'choice');
  assert.equal(out.kind, 'choice');
  assert.doesNotMatch(full.options[0].labelEn, /0 clues here/);
  assert.match(out.options[0].labelEn, /0 clues here: investigate only for a separate explicit effect/);
  assert.equal(out.options[0].answerIndex, full.options[0].answerIndex);
});

test('wrapped fight and evade target messages retain their action labels', () => {
  const q = formatQuestion({
    tag: 'ChooseOne',
    choices: ['Fight', 'Evade'].map((action) => ({
      tag: 'TargetLabel',
      target: { tag: 'EnemyTarget', contents: 'e1' },
      messages: [{ tag: 'Run', contents: [{ tag: 'Do', contents: {
        tag: `${action}Message`, contents: { tag: action === 'Fight' ? 'AttackTarget_' : 'TryEvadeTarget_' },
      } }] }],
    })),
  }, baseGame, 'p2', db);
  assert.equal(q.kind, 'choice');
  assert.deepEqual(q.options.map((o) => o.kind), ['action', 'action']);
  assert.match(q.options[0].labelEn, /^Fight Enemy: Ghoul Minion/);
  assert.match(q.options[1].labelEn, /^Evade Enemy: Ghoul Minion/);
});

test('upkeep hand-size discards are routine, not opening mulligans', () => {
  const raw: RawQuestion = {
    tag: 'ChooseOne',
    choices: [
      { tag: 'TargetLabel', target: { tag: 'CardIdTarget', contents: 'card-machete' }, messages: [{ tag: 'DiscardCard' }] },
    ],
  };
  assert.equal(formatQuestion(raw, { ...baseGame, inSetup: true }, 'p2', db).category, 'mulligan');
  assert.equal(formatQuestion(raw, { ...baseGame, phase: 'UpkeepPhase' }, 'p2', db).category, 'general');
});

test('ChoiceFormatter preserves original answerIndex across InvalidLabel/Info and unwraps QuestionLabel', () => {
  const q: RawQuestion = {
    tag: 'QuestionLabel',
    label: 'Choose an action',
    question: {
      tag: 'ChooseOne',
      choices: [
        { tag: 'InvalidLabel', label: 'Disabled option' },
        { tag: 'Info', flavor: { body: ['Informational banner'] } },
        { tag: 'FightLabel', enemyId: 'e1' },
        { tag: 'EndTurnButton', investigatorId: '01001' },
      ],
    },
  };

  const formatted = formatQuestion(q, baseGame, 'p2', db);
  assert.equal(formatted.kind, 'choice');
  assert.equal(formatted.options.length, 2);
  // Original array indices 2 and 3 must be preserved!
  assert.equal(formatted.options[0].answerIndex, 2);
  assert.match(formatted.options[0].labelEn, /Fight Ghoul Minion/);
  assert.match(formatted.options[0].labelZh, /攻击敌人：食尸鬼随从/);
  assert.equal(formatted.options[1].answerIndex, 3);

  const ans = formatted.buildAnswer(2);
  assert.deepEqual(ans, {
    tag: 'Answer',
    contents: { choice: 2, playerId: 'p2', questionVersion: 42 },
  });
});

test('ChoiceFormatter offsets ChooseOneAtATimeWithAuto indices properly (0=auto, 1..N=choices)', () => {
  const q: RawQuestion = {
    tag: 'ChooseOneAtATimeWithAuto',
    label: 'Resolve all automatically',
    choices: [
      { tag: 'Label', label: 'First trigger' },
      { tag: 'Label', label: 'Second trigger' },
    ],
  };

  const formatted = formatQuestion(q, baseGame, 'p2', db);
  assert.equal(formatted.kind, 'choice');
  assert.equal(formatted.options.length, 3);
  assert.equal(formatted.options[0].answerIndex, 0);
  assert.equal(formatted.options[0].kind, 'auto_all');
  assert.equal(formatted.options[1].answerIndex, 1);
  assert.equal(formatted.options[2].answerIndex, 2);
});

test('ChoiceFormatter translates Read, ChooseDeck, ChooseAmounts, and ChoosePaymentAmounts', () => {
  const readQ: RawQuestion = {
    tag: 'Read',
    flavorText: { title: 'The Gathering', body: ['Your hallway has vanished.'] },
    readChoices: {
      tag: 'BasicReadChoices',
      contents: [{ tag: 'Label', label: '$label.continue' }],
    },
  };
  const fRead = formatQuestion(readQ, baseGame, 'p2', db);
  assert.equal(fRead.kind, 'choice');
  assert.equal(fRead.category, 'story_read');
  assert.equal(fRead.options[0].labelEn, 'Continue');
  assert.equal(fRead.options[0].labelZh, '继续');

  const deckQ: RawQuestion = { tag: 'ChooseDeck' };
  const fDeck = formatQuestion(deckQ, baseGame, 'p2', db);
  assert.equal(fDeck.kind, 'deck');

  const amtQ: RawQuestion = {
    tag: 'ChooseAmounts',
    label: 'Assign clues',
    amountTargetValue: { tag: 'TotalAmountTarget', contents: 2 },
    amountChoices: [
      { choiceId: 'u1', label: 'Roland', minBound: 0, maxBound: 2 },
      { choiceId: 'u2', label: 'Daisy', minBound: 0, maxBound: 2 },
    ],
  };
  const fAmt = formatQuestion(amtQ, baseGame, 'p2', db);
  assert.equal(fAmt.kind, 'amounts');
  const fallback = computeValidAmountsFallback(fAmt.slots, fAmt.target);
  assert.deepEqual(fallback, { u1: 2, u2: 0 });
  assert.equal(validateAmountsSelection(fAmt.slots, fAmt.target, { u1: 1, u2: 0 }), null);
  assert.deepEqual(validateAmountsSelection(fAmt.slots, fAmt.target, { u1: 1, u2: 1 }), { u1: 1, u2: 1 });
  assert.deepEqual(fAmt.buildAnswer({ u1: 1, u2: 1 }), {
    tag: 'AmountsAnswer',
    contents: { amounts: { u1: 1, u2: 1 }, questionVersion: 42, playerId: 'p2' },
  });
});

test('ChoiceFormatter translates ContinueCampaign into CampaignStepAnswer for Prologue, Scenario, Standalone, and Scenario-first priority', () => {
  const prologueGame: RawGame = {
    ...baseGame,
    phase: 'CampaignPhase',
    mode: {
      This: {
        id: '02',
        name: 'The Dunwich Legacy',
        step: {
          tag: 'ContinueCampaignStep',
          contents: {
            canUpgradeDecks: false,
            canChooseSideStory: false,
            chooseSideStory: false,
            nextStep: { tag: 'PrologueStep' },
          },
        },
      },
    },
  };

  const formattedPrologue = formatQuestion({ tag: 'ContinueCampaign' }, prologueGame, 'p2', db);
  assert.equal(formattedPrologue.kind, 'choice');
  assert.equal(formattedPrologue.category, 'campaign_continue');
  assert.equal(formattedPrologue.options.length, 1);
  assert.match(formattedPrologue.options[0].labelZh, /继续战役/);
  assert.deepEqual(formattedPrologue.buildAnswer(0), {
    tag: 'CampaignStepAnswer',
    contents: { tag: 'PrologueStep' },
  });

  // StandaloneScenarioStep wrapping ContinueCampaignStep
  const standaloneGame: RawGame = {
    ...baseGame,
    phase: 'CampaignPhase',
    mode: {
      This: {
        step: {
          tag: 'StandaloneScenarioStep',
          contents: [
            'c81001',
            {
              tag: 'ContinueCampaignStep',
              contents: { nextStep: { tag: 'ScenarioStep', contents: 'c01104' } },
            },
          ],
        },
      },
    },
  };
  const formattedStandalone = formatQuestion({ tag: 'ContinueCampaign' }, standaloneGame, 'p2', db);
  assert.equal(formattedStandalone.kind, 'choice');
  assert.deepEqual(formattedStandalone.buildAnswer(0), {
    tag: 'CampaignStepAnswer',
    contents: { tag: 'ScenarioStep', contents: 'c01104' },
  });

  // Scenario continuation takes precedence over campaign continuation (These c s)
  const bothGame: RawGame = {
    ...baseGame,
    mode: {
      These: [
        {
          step: {
            tag: 'ContinueCampaignStep',
            contents: { nextStep: { tag: 'EpilogueStep' } },
          },
        },
        {
          id: 'c88001',
          campaignStep: {
            tag: 'ContinueCampaignStep',
            contents: { nextStep: { tag: 'CheckpointStep', contents: 1 } },
          },
        },
      ],
    },
  };
  const formattedBoth = formatQuestion({ tag: 'ContinueCampaign' }, bothGame, 'p2', db);
  assert.equal(formattedBoth.kind, 'choice');
  assert.deepEqual(formattedBoth.buildAnswer(0), {
    tag: 'CampaignStepAnswer',
    contents: { tag: 'CheckpointStep', contents: 1 },
  });
});

test('ChoiceFormatter gracefully returns unsupported for rare custom UI questions so game never soft-locks', () => {
  const rareQ: RawQuestion = { tag: 'PickScenarioSpecific', contents: { foo: 'bar' } };
  const formatted = formatQuestion(rareQ, baseGame, 'p2', db);
  assert.equal(formatted.kind, 'unsupported');
  assert.match(formatted.reasonZh, /自动暂停/);
});
