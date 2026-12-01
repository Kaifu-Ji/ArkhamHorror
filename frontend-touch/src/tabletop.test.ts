import assert from 'node:assert/strict'
import test from 'node:test'
import { artPosition } from './artFraming.ts'
import { equipmentSlots } from './equipment.ts'
import { mapCoordinates } from './scenarioLayouts.ts'
import { choiceCard, mapActionLabel, sameChoiceCard } from './table.ts'

test('cropped portrait keeps its left-side art while vertical cards frame the upper window', () => {
  assert.equal(artPosition('investigator'), '19% 46%')
  for (const type of ['asset', 'event', 'skill', 'location', 'enemy', 'treachery']) {
    assert.match(artPosition(type), /^50% (2\d|3[01])%$/)
  }
  assert.match(artPosition(undefined), /^50% \d+%$/)
})

test('equipment respects wire positions, multi-slot cards and granted slots', () => {
  const slots = equipmentSlots([['HandSlot', [{ assets: ['rifle'] }, { assets: ['rifle'] }, { assets: ['torch'] }]], ['AllySlot', [{ assets: ['ally', 'friend'] }]]])
  assert.deepEqual(slots.filter(({ label }) => label === '手部').map(({ assets }) => assets), [['rifle'], ['rifle'], ['torch']])
  assert.deepEqual(slots.find(({ label }) => label === '盟友')?.assets, ['ally', 'friend'])
  assert.equal(slots.filter(({ label, assets }) => label === '法术' && !assets.length).length, 2)
})

test('Gathering rooms use the house layout independent of wire order, with an auto-layout fallback', () => {
  const [cellar, hallway, parlor, attic, study] = mapCoordinates('c01104', ['01114', '01112', '01115', '01113', '01111'])
  assert.deepEqual(hallway, { x: 0, y: 0 })
  assert.ok(attic.y < hallway.y && cellar.y > hallway.y && study.x < hallway.x && parlor.x > hallway.x)
  assert.deepEqual(mapCoordinates('01104', ['01111']), [{ x: 0, y: 0 }])
  assert.deepEqual(mapCoordinates('01120', ['a', 'b']), [{ x: -112, y: 0 }, { x: 112, y: 0 }])
})

test('map action pills and card matching use server entity IDs, not matching names', () => {
  const game = {
    enemies: { ghoul: { id: 'ghoul', cardId: 'enemy-card', cardCode: '01116' } },
    locations: { study: { id: 'study', cardId: 'room-card', cardCode: '01111', revealed: true } },
    investigators: { first: { hand: [{ tag: 'PlayerCard', contents: { cardId: 'hand-card', cardCode: '01060' } }] } },
  }
  const fight = { tag: 'FightLabel', enemyId: 'ghoul' }
  const move = { tag: 'AbilityLabel', ability: { source: { tag: 'LocationSource', contents: 'study' }, type: { actions: ['Move'] } } }
  assert.equal(choiceCard(fight, game)?.id, 'enemy-card')
  assert.equal(mapActionLabel(fight), '攻击')
  assert.equal(choiceCard(move, game)?.id, 'room-card')
  assert.equal(mapActionLabel(move), '移动')
  const hand = choiceCard({ tag: 'TargetLabel', target: { tag: 'CardIdTarget', contents: 'hand-card' } }, game)
  assert.equal(sameChoiceCard(hand, { id: 'other-copy', code: '01060' }), false)
  assert.equal(sameChoiceCard(choiceCard({ tag: 'CardLabel', cardCode: 'c01060' }, game), { id: 'hand-card', code: '01060' }), true)
})
