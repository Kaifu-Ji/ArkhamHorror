import test from 'node:test';
import assert from 'node:assert/strict';
import { CardDb } from '../src/data/cardDb.js';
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
