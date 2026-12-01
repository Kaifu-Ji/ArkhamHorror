import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cardKeywords } from './glossary.ts'

test('matches Chinese and English printings as distinct rule terms', () => {
  assert.deepEqual(cardKeywords('<b>猎手。</b> Alert. 胜利 1。').map((term) => term.name), ['猎手', '警戒', '胜利'])
})

test('does not match ordinary words that only contain a keyword', () => {
  assert.deepEqual(cardKeywords('这张牌会快速移动。 An alertness bonus.'), [])
})
