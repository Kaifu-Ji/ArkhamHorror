import assert from 'node:assert/strict'
import { test } from 'node:test'
import { turnLog } from './turnLog.ts'

test('groups structured actions into localized turns and preserves legacy chat', () => {
  const text = (contents: string) => ({ tag: 'LogText', contents })
  const event = (kind: string, ...body: unknown[]) => ({ tag: 'LogRowStructured', contents: { kind, body, context: { round: 2 } } })
  const turn = (name: string) => event('Structure', { tag: 'LogI18n', contents: ['log.turn', { investigator: text(name) }] })
  const report = turnLog([
    turn('佐伊'), event('Action', text('获得线索')),
    turn('黛西'), { tag: 'LogRowLegacy', contents: ['建议先调查', 42] },
  ], () => '')
  assert.deepEqual(report.sections.map(({ title, lines }) => [title, lines]), [
    ['第 2 轮 · 黛西的回合', ['建议先调查']],
    ['第 2 轮 · 佐伊的回合', ['获得线索']],
  ])
})
