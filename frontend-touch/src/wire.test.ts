import assert from 'node:assert/strict'
import test from 'node:test'
import { amountAnswer, amountsValid, answer, continueCampaign, deckAnswer, deckUrl, gameSession, questionModel } from './wire.ts'
import { cardImages, cardText, translatedCard } from './cards.ts'

test('resolves Chinese card text for engine and flip IDs and preserves Arkham icons', () => {
  const card = { code: '01001', name: '罗兰·班克斯' }
  const catalog = new Map([[card.code, card]])
  assert.equal(translatedCard(catalog, 'c01001b'), card)
  assert.equal(translatedCard(catalog, 'missing'), undefined)
  assert.deepEqual(cardText('<b>触发</b>[reaction]'), [{ text: '触发' }, { text: '↻', label: '反应' }])
})

test('card art attempts local Chinese, Chinese CDN, then English CDN', () => {
  assert.deepEqual(cardImages('c01001', true), [
    '/local-zh-cards/01001b.avif',
    'https://assets.arkhamhorror.app/img/arkham/zh/cards/01001b.avif',
    'https://assets.arkhamhorror.app/img/arkham/cards/01001b.avif',
  ])
  assert.deepEqual(cardImages('..\\secrets'), [])
  assert.equal(cardImages('01001b', true)[0], '/local-zh-cards/01001b.avif')
  assert.equal(cardImages('01001', false, 'c01001')[0], '/local-zh-cards/01001.avif')
})

test('unwraps source, cost and story questions without changing engine choice indices', () => {
  const model = questionModel({
    tag: 'QuestionLabel', label: '剧情', labelCards: ['01104'],
    question: { tag: 'PayCostQuestion', cost: { tag: 'ResourceCost', contents: 2 },
      question: { tag: 'Read', readCards: ['01105'], readChoices: { tag: 'BasicReadChoicesN',
        contents: [1, [{ tag: 'Info' }, { tag: 'Label', label: 'Continue' }]] } } },
  })
  assert.equal(model.heading, '剧情')
  assert.equal(model.cost, '2资源')
  assert.deepEqual(model.cards, ['01104', '01105'])
  assert.deepEqual(model.choices.map(({ index }) => index), [0, 1])
})

test('formats backend answer envelopes and respects total amount targets', () => {
  assert.deepEqual(answer(0, 'seat', 21), { tag: 'Answer', contents: { choice: 0, playerId: 'seat', questionVersion: 21 } })
  assert.deepEqual(deckAnswer('deck', 'seat'), { tag: 'DeckAnswer', deckId: 'deck', playerId: 'seat', overlay: null })
  assert.deepEqual(amountAnswer(true, { lead: 2 }, 'seat', 21), {
    tag: 'PaymentAmountsAnswer', contents: { amounts: { lead: 2 }, playerId: 'seat', questionVersion: 21 },
  })
  assert.equal(amountsValid({ tag: 'AmountOneOf', contents: [0, 2] }, 1), false)
  assert.equal(amountsValid({ tag: 'TotalAmountTarget', contents: 2 }, 2), true)
})

test('decodes an authenticated multiplayer state and normalizes ArkhamDB URLs', () => {
  const game = { id: 'game', name: '调查桌', scenarioSteps: 3, question: {}, investigators: {}, mode: { That: { id: '01104' } } }
  assert.deepEqual(gameSession({ game, playerId: 'seat', multiplayerMode: 'Solo' }).game.scenario, { id: '01104' })
  assert.throws(() => gameSession({ game: {}, playerId: 'seat' }))
  assert.equal(deckUrl('https://zh.arkhamdb.com/deck/view/23'), 'https://arkhamdb.com/api/public/deck/23')
  assert.equal(deckUrl('https://arkhamdb.com/decklist/view/23/starter'), 'https://arkhamdb.com/api/public/decklist/23')
  assert.throws(() => deckUrl('https://example.com/deck/view/23'))
})

test('handles combined campaign and scenario state and prefers the scenario continuation', () => {
  const next = { tag: 'ScenarioStep', contents: '01104' }
  const wrapped = { tag: 'ContinueCampaignStep', contents: { nextStep: next } }
  const campaign = { step: { ...wrapped, contents: { nextStep: { tag: 'EpilogueStep' } } } }
  const scenario = { campaignStep: { tag: 'StandaloneScenarioStep', contents: ['01104', wrapped] } }
  const game = gameSession({
    playerId: 'seat', game: { id: 'game', name: '调查桌', scenarioSteps: 3, question: {}, investigators: {}, mode: { These: [campaign, scenario] } },
  }).game
  assert.deepEqual(continueCampaign(game), next)
  assert.equal(continueCampaign({ scenario: { campaignStep: { tag: 'ContinueCampaignStep' } } }), null)
})
