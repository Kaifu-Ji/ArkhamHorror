import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import ts from 'typescript'

const source = await readFile(new URL('../src/arkham/data/starterDecks.ts', import.meta.url), 'utf8')
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
})
const { STARTER_DECKS } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`)

const { data: { all_card: cards } } = JSON.parse(
  await readFile(new URL('../../mcp/data/cards.json', import.meta.url), 'utf8'),
)
const cardByCode = new Map(
  cards.filter(({ pack_code }) => ['core', 'dwl'].includes(pack_code)).map((card) => [card.code, card]),
)

test('starter decks cover the six distinct investigators and are ready to import', () => {
  assert.deepEqual(STARTER_DECKS.map(({ investigatorCode }) => investigatorCode).sort(), [
    '01001', '01002', '01003', '01004', '01005', '02001',
  ])
  assert.equal(new Set(STARTER_DECKS.map(({ id }) => id)).size, 6)
  assert.equal(new Set(STARTER_DECKS.map(({ decklist }) => decklist.id)).size, 6)
  for (const { investigatorCode, investigatorName, decklist } of STARTER_DECKS) {
    assert.equal(decklist.investigator_code, investigatorCode)
    assert.equal(decklist.investigator_name, investigatorName)
    assert.equal(investigatorName, cardByCode.get(investigatorCode).real_name)
    assert.equal(decklist.url, null)
    assert.deepEqual(decklist.sideSlots, {})
    assert.equal(decklist.taboo_id, null)
  }
})

for (const { investigatorCode, investigatorName, decklist: { slots } } of STARTER_DECKS) {
  test(`${investigatorName}: 30 legal level-zero cards plus signatures and a weakness`, () => {
    const { deck_options: options, deck_requirements: requirements } = cardByCode.get(investigatorCode)
    const signatures = Object.keys(requirements.card)
    for (const code of [...signatures, '01000']) assert.equal(slots[code], 1, code)
    assert.equal(cardByCode.get('01000').subtype_code, 'basicweakness')

    let deckSize = 0
    const optionCounts = new Map()
    const titleCounts = new Map()
    for (const [code, count] of Object.entries(slots)) {
      const card = cardByCode.get(code)
      assert.ok(card, `unknown card ${code}`)
      if (code === '01000' || signatures.includes(code)) continue
      assert.ok(Number.isInteger(count) && count > 0, `invalid quantity for ${code}`)
      assert.equal(card.xp, 0, `XP cost of ${code}`)
      const titleCount = (titleCounts.get(card.real_name) ?? 0) + count
      assert.ok(titleCount <= card.deck_limit, `deck limit for ${card.real_name}`)
      titleCounts.set(card.real_name, titleCount)
      const option = options.find(({ faction, level }) =>
        (!faction || faction.includes(card.faction_code)) && level.min <= card.xp && card.xp <= level.max,
      )
      assert.ok(option, `off-class card ${code}`)
      const optionCount = (optionCounts.get(option) ?? 0) + count
      if (option.limit !== undefined) assert.ok(optionCount <= option.limit, `off-class limit for ${code}`)
      optionCounts.set(option, optionCount)
      deckSize += count
    }
    assert.equal(deckSize, requirements.size)
  })
}
