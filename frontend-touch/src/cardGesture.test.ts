import assert from 'node:assert/strict'
import test from 'node:test'
import { dropZone, gestureDirection } from './cardGesture.ts'

test('only upward movement picks up a legal card; sideways motion leaves native tray scrolling alone', () => {
  assert.equal(gestureDirection(4, -7, true), 'wait')
  assert.equal(gestureDirection(18, -12, true), 'cancel')
  assert.equal(gestureDirection(4, -18, false), 'cancel')
  assert.equal(gestureDirection(5, -18, true), 'drag')
})

test('drag targets come from exact engine choices rather than a card having skills or an ability', () => {
  const choice = (tag: string) => ({ tag: 'TargetLabel', target: { tag: 'CardIdTarget', contents: 'card-id' }, messages: [{ tag }] })
  assert.equal(dropZone(choice('InitiatePlayCardWithWindows'), 'asset'), 'asset')
  assert.equal(dropZone(choice('InitiatePlayCardWithWindows'), 'event'), 'event')
  assert.equal(dropZone(choice('SkillTestCommitCard'), 'asset'), 'commit')
  assert.equal(dropZone(choice('SkillTestUncommitCard'), 'skill'), undefined)
  assert.equal(dropZone(choice('DiscardCard'), 'event'), undefined)
  assert.equal(dropZone({ ...choice('InitiatePlayCard'), target: { tag: 'AssetTarget' } }, 'asset'), undefined)
})
