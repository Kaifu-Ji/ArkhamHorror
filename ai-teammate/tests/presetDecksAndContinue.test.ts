import test from 'node:test';
import assert from 'node:assert/strict';
import { CardDb } from '../src/data/cardDb.js';
import { recommendPartnerDeck } from '../src/data/presetDecks.js';
import { evaluateL0Rule } from '../src/brain/l0Rules.js';
import { formatQuestion } from '../src/translator/choiceFormatter.js';
import type { RawGame } from '../src/types/arkham.js';

const testDb = CardDb.fromInMemory([
  { code: '01001', name: 'Roland Banks', faction_code: 'guardian', skill_combat: 4, skill_intellect: 3 },
  { code: '01002', name: 'Daisy Walker', faction_code: 'seeker', skill_combat: 2, skill_intellect: 5 },
  { code: '02001', name: 'Zoey Samaras', faction_code: 'guardian', skill_combat: 4, skill_intellect: 2 },
  { code: '02002', name: 'Rex Murphy', faction_code: 'seeker', skill_combat: 2, skill_intellect: 4 },
  { code: '06003', name: 'Tony Morgan', faction_code: 'rogue', skill_combat: 5, skill_intellect: 3 },
  { code: '07003', name: 'Trish Scarborough', faction_code: 'rogue', skill_combat: 2, skill_intellect: 4 },
]);

test('recommendPartnerDeck pairs Guardian / combat-leaning humans with Daisy Walker (Seeker)', () => {
  // Zoey Samaras via PublicGame classSymbol
  const forZoey = recommendPartnerDeck(['c02001'], {
    partners: [{ cardCode: 'c02001', classSymbol: 'Guardian', combat: 4, intellect: 2 }],
    cardDb: testDb,
  });
  assert.equal(forZoey.id, 'daisy-seeker');

  // Zoey Samaras via CardDb lookup alone
  const forZoeyDbOnly = recommendPartnerDeck(['02001'], { cardDb: testDb });
  assert.equal(forZoeyDbOnly.id, 'daisy-seeker');

  assert.equal(recommendPartnerDeck(['c02001']).id, 'daisy-seeker');

  // Tony Morgan (non-Seeker combat-leaning Rogue)
  const forTony = recommendPartnerDeck(['06003'], { cardDb: testDb });
  assert.equal(forTony.id, 'daisy-seeker');
});

test('recommendPartnerDeck pairs Seeker / clue-leaning humans with Roland Banks (Guardian)', () => {
  const forRex = recommendPartnerDeck(['c02002'], {
    partners: [{ cardCode: 'c02002', classSymbol: 'Seeker', combat: 2, intellect: 4 }],
    cardDb: testDb,
  });
  assert.equal(forRex.id, 'roland-guardian');

  const forTrish = recommendPartnerDeck(['07003'], { cardDb: testDb });
  assert.equal(forTrish.id, 'roland-guardian');
});

test('L0 rule immediately resolves ContinueCampaign to CampaignStepAnswer', () => {
  const game: RawGame = {
    id: 'g-continue',
    gameState: { tag: 'IsActive' },
    phase: 'CampaignPhase',
    activeInvestigatorId: 'c02001',
    scenarioSteps: 5,
    investigators: {},
    locations: {},
    enemies: {},
    assets: {},
    acts: {},
    agendas: {},
    mode: {
      This: {
        step: {
          tag: 'ContinueCampaignStep',
          contents: { nextStep: { tag: 'PrologueStep' } },
        },
      },
    },
    question: {},
  };

  const formatted = formatQuestion({ tag: 'ContinueCampaign' }, game, 'bot-seat', testDb);
  const l0 = evaluateL0Rule(formatted);
  assert.ok(l0, 'L0 should resolve ContinueCampaign without invoking LLM');
  assert.deepEqual(l0.answerPayload, {
    tag: 'CampaignStepAnswer',
    contents: { tag: 'PrologueStep' },
  });
});
