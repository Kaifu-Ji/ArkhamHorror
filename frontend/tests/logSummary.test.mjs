import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import test from 'node:test'
import { createServer } from 'vite'

function mkEntry(overrides) {
  return {
    seq: 1,
    step: 1,
    kind: 'Action',
    body: [{ tag: 'LogText', contents: '' }],
    source: null,
    children: [],
    audience: { tag: 'Everyone' },
    context: { round: 1, phase: 'InvestigationPhase', turn: 'Roland Banks' },
    tone: null,
    group: null,
    ...overrides,
  }
}

test('buildActionSummarySections groups structured log by turn/phase and collapses skill tests', async (t) => {
  const server = await createServer({
    root: resolve('.'),
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  })
  t.after(() => server.close())

  const { buildActionSummarySections } = await server.ssrLoadModule('/src/arkham/logSummary.ts')

  const entries = [
    mkEntry({
      seq: 1,
      kind: 'Structure',
      body: [{ tag: 'LogI18n', contents: ['log.turn', { name: { tag: 'LogText', contents: '罗兰·班克斯' } }] }],
    }),
    mkEntry({
      seq: 2,
      kind: 'Action',
      body: [{ tag: 'LogText', contents: '罗兰·班克斯打出了大砍刀' }],
    }),
    mkEntry({
      seq: 3,
      kind: 'Action',
      body: [{ tag: 'LogText', contents: '罗兰·班克斯攻击食尸鬼随从' }],
      group: { id: 'test-1', role: 'GroupHeader' },
    }),
    mkEntry({
      seq: 4,
      kind: 'Mechanic',
      body: [{ tag: 'LogText', contents: '抽出混乱标记 -1' }],
      group: { id: 'test-1', role: 'GroupMember' },
    }),
    mkEntry({
      seq: 5,
      kind: 'Test',
      tone: 'Good',
      body: [{ tag: 'LogText', contents: '检定成功，击败了食尸鬼随从' }],
      group: { id: 'test-1', role: 'GroupSummary' },
    }),
    mkEntry({
      seq: 6,
      kind: 'Notice',
      body: [{ tag: 'LogText', contents: '低优先级内部提示' }],
    }),
    mkEntry({
      seq: 7,
      kind: 'Chat',
      body: [{ tag: 'LogText', contents: '这回合我打出了大砍刀并击败了食尸鬼随从。' }],
    }),
  ]

  const sections = buildActionSummarySections(entries, {
    t: (k, vars) => (k === 'log.turn' ? `${vars?.name} 的回合` : k),
    dbCards: { getDbCard: () => undefined },
  })

  assert.equal(sections.length, 1)
  assert.equal(sections[0].title, '罗兰·班克斯 的回合')
  assert.equal(sections[0].round, 1)
  // Notice excluded, grouped test collapsed to 1 summary item -> 3 total items
  assert.equal(sections[0].items.length, 3)
  assert.equal(sections[0].items[0].text, '罗兰·班克斯打出了大砍刀')
  assert.equal(sections[0].items[1].text, '罗兰·班克斯攻击食尸鬼随从')
  assert.equal(sections[0].items[1].detail, '检定成功，击败了食尸鬼随从')
  assert.equal(sections[0].items[1].tone, 'Good')
  assert.equal(sections[0].items[2].kind, 'Chat')
})
