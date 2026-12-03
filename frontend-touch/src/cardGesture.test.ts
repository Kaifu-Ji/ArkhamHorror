import assert from 'node:assert/strict'
import test from 'node:test'
import { dropZone, fanPose, gestureDirection, selectable } from './cardGesture.ts'

test('only upward movement picks up a legal card; sideways motion leaves native tray scrolling alone', () => {
  assert.equal(gestureDirection(4, -7, true), 'wait')
  assert.equal(gestureDirection(18, -12, true), 'cancel')
  assert.equal(gestureDirection(4, -18, false), 'cancel')
  assert.equal(gestureDirection(5, -18, true), 'drag')
})

test('engine choices set contextual prompts without whitelisting legal card actions', () => {
  const choice = (tag: string) => ({ tag: 'TargetLabel', target: { tag: 'CardIdTarget', contents: 'card-id' }, messages: [{ tag }] })
  assert.equal(dropZone(choice('InitiatePlayCardWithWindows'), 'asset'), 'asset')
  assert.equal(dropZone(choice('InitiatePlayCardWithWindows'), 'event'), 'event')
  assert.equal(dropZone(choice('SkillTestCommitCard'), 'asset'), 'commit')
  assert.equal(dropZone(choice('SkillTestUncommitCard'), 'skill'), 'use')
  assert.equal(dropZone(choice('DiscardCard'), 'event'), 'discard')
  assert.equal(dropZone({ ...choice('DiscardCard'), messages: [{ tag: 'DiscardCard' }, { tag: 'InvestigatorMulligan' }] }), 'mulligan')
  assert.equal(dropZone({ tag: 'AbilityLabel', messages: [{ tag: 'UseCardAbility' }] }), 'use')
  assert.equal(dropZone({ tag: 'CardLabel', messages: [{ tag: 'ScenarioSpecificSelection' }] }), 'use')
  assert.equal(selectable({ tag: 'InvalidLabel' }), false)
  assert.equal(selectable({ tag: 'CardLabel' }), true)
})

test('the fan is centered for one card and has symmetric arcs for wide hands', () => {
  assert.deepEqual(fanPose(0, 1), { '--fan-angle': '0deg', '--fan-offset': '0px' })
  assert.equal(fanPose(0, 11)['--fan-offset'], fanPose(10, 11)['--fan-offset'])
  assert.equal(fanPose(0, 11)['--fan-angle'], '-11deg')
  assert.equal(fanPose(10, 11)['--fan-angle'], '11deg')
  assert.equal(fanPose(5, 11)['--fan-offset'], '0px')
})

test('nested Haskell SkillTestMessage (SkillTestCommitCard_ ...) still resolves to a commit drop', () => {
  const card = { tag: 'PlayerCard', contents: { id: 'card-id', cardCode: '01025', tokens: [] } }
  const nested = (inner: string) => ({
    tag: 'TargetLabel', target: { tag: 'CardIdTarget', contents: 'card-id' },
    messages: [{ tag: 'SkillTestMessage', contents: { tag: inner, contents: ['investigator-id', card] } }],
  })
  assert.equal(dropZone(nested('SkillTestCommitCard_'), 'skill'), 'commit')
  assert.equal(dropZone(nested('SkillTestCommitCard_'), 'asset'), 'commit')
  assert.equal(dropZone(nested('SkillTestUncommitCard_'), 'skill'), 'use')
  // Array-wrapped (tuple) nesting is unwrapped too.
  assert.equal(dropZone({ ...nested('x'), messages: [{ tag: 'SkillTestMessage', contents: [{ tag: 'SkillTestCommitCard_', contents: [] }] }] }, 'event'), 'commit')
})
