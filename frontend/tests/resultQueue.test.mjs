import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import test from 'node:test'
import { ref, watch } from 'vue'
import { createServer } from 'vite'

async function loadModules(t) {
  const server = await createServer({
    root: resolve('.'),
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  })
  t.after(() => server.close())
  const rq = await server.ssrLoadModule('/src/arkham/resultQueue.ts')
  return { ...rq, ref, watch }
}

test('other-player GameDrewCards and GameCardOnly short-circuit before touching uiLock', async (t) => {
  const { shouldIgnoreTargetedOverlay } = await loadModules(t)
  const ctx = {
    spectate: false,
    solo: false,
    playerId: 'human-seat',
    drawSpotlight: 'all',
  }

  // AI teammate draws cards -> human client must ignore immediately
  assert.equal(
    shouldIgnoreTargetedOverlay(
      { tag: 'GameDrewCards', player: 'ai-seat', kind: 'action' },
      ctx,
    ),
    true,
  )
  assert.equal(
    shouldIgnoreTargetedOverlay(
      { tag: 'GameCardOnly', player: 'ai-seat' },
      ctx,
    ),
    true,
  )

  // Own draw -> handled
  assert.equal(
    shouldIgnoreTargetedOverlay(
      { tag: 'GameDrewCards', player: 'human-seat', kind: 'action' },
      ctx,
    ),
    false,
  )

  // Upkeep-only setting ignores non-upkeep draw for own seat too
  assert.equal(
    shouldIgnoreTargetedOverlay(
      { tag: 'GameDrewCards', player: 'human-seat', kind: 'action' },
      { ...ctx, drawSpotlight: 'upkeep' },
    ),
    true,
  )
  assert.equal(
    shouldIgnoreTargetedOverlay(
      { tag: 'GameDrewCards', player: 'human-seat', kind: 'upkeep' },
      { ...ctx, drawSpotlight: 'upkeep' },
    ),
    false,
  )

  // Solo mode receives all seats
  assert.equal(
    shouldIgnoreTargetedOverlay(
      { tag: 'GameDrewCards', player: 'ai-seat', kind: 'action' },
      { ...ctx, solo: true },
    ),
    false,
  )
})

test('same-tick uiLock false -> true -> false drains queued GameUpdate and restores actionable question without F5', async (t) => {
  const { ResultQueueController, ref, watch } = await loadModules(t)
  const ctrl = new ResultQueueController()
  const uiLock = ref(false)
  let currentBoard = { scenarioSteps: 1, question: {} }

  const applyUpdate = (contents, arrivalSeq) => {
    if (ctrl.isStaleUpdate(arrivalSeq)) return
    const locked = uiLock.value
    if (locked) {
      ctrl.push({ tag: 'GameUpdate', contents, arrivalSeq })
      currentBoard = { ...contents, question: {} }
    } else {
      ctrl.markAppliedUnlocked(arrivalSeq)
      currentBoard = contents
    }
  }

  let drainScheduled = false
  const scheduleDrain = () => {
    if (drainScheduled) return
    drainScheduled = true
    queueMicrotask(() => {
      drainScheduled = false
      if (uiLock.value) return
      ctrl.drain(
        () => uiLock.value,
        (r) => {
          if (r.tag === 'GameUpdate') applyUpdate(r.contents, r.arrivalSeq)
        },
      )
    })
  }

  // Exact pattern wired in Game.vue: flush: 'sync' catches same-tick flips
  watch(
    uiLock,
    (locked) => {
      if (!locked) scheduleDrain()
    },
    { flush: 'sync' },
  )

  // Simulate: overlay acquires lock synchronously, GameUpdate arrives and gets blanked,
  // then overlay releases lock in the SAME tick (e.g. empty spotlight or decode reject).
  uiLock.value = true
  const seq = ctrl.nextUpdateSeq()
  const incomingGame = {
    scenarioSteps: 28,
    question: { 'human-seat': { tag: 'ChooseOne', choices: [{ tag: 'EndTurnButton' }] } },
  }
  ctrl.push({ tag: 'GameUpdate', contents: incomingGame, arrivalSeq: seq })
  applyUpdate(incomingGame, seq)
  assert.deepEqual(currentBoard.question, {})

  uiLock.value = false
  // Wait one microtask turn
  await Promise.resolve()
  await Promise.resolve()

  assert.equal(currentBoard.scenarioSteps, 28)
  assert.ok(currentBoard.question['human-seat'], 'Actionable question must be restored without page refresh')
  assert.equal(ctrl.size, 0)
})

test('ResultQueueController coalesces multiple queued GameUpdates, blocks stale replay, and resets head on clear()', async (t) => {
  const { ResultQueueController } = await loadModules(t)
  const ctrl = new ResultQueueController()

  const seq1 = ctrl.nextUpdateSeq()
  const seq2 = ctrl.nextUpdateSeq()
  const seq3 = ctrl.nextUpdateSeq()

  ctrl.push({ tag: 'GameUpdate', contents: { step: 10 }, arrivalSeq: seq1 })
  ctrl.push({ tag: 'GameCard', title: 'Revelation' })
  ctrl.push({ tag: 'GameUpdate', contents: { step: 11 }, arrivalSeq: seq2 })
  ctrl.push({ tag: 'GameUpdate', contents: { step: 12 }, arrivalSeq: seq3 })

  // Only GameCard + newest GameUpdate (seq3) remain
  assert.equal(ctrl.size, 2)
  const first = ctrl.pop()
  assert.equal(first.tag, 'GameCard')
  const second = ctrl.pop()
  assert.equal(second.tag, 'GameUpdate')
  assert.equal(second.arrivalSeq, seq3)
  assert.equal(ctrl.pop(), undefined)

  // Once seq3 is applied unlocked, an older queued seq2 is rejected as stale
  ctrl.markAppliedUnlocked(seq3)
  assert.equal(ctrl.isStaleUpdate(seq2), true)
  ctrl.push({ tag: 'GameUpdate', contents: { step: 11 }, arrivalSeq: seq2 })
  assert.equal(ctrl.size, 0)

  // Undo decreases scenarioSteps (e.g. 12 -> 8) but gets a fresh arrivalSeq > clear floor
  const seqPreUndo = ctrl.nextUpdateSeq()
  ctrl.push({ tag: 'GameUpdate', contents: { step: 13 }, arrivalSeq: seqPreUndo })
  ctrl.clear()
  assert.equal(ctrl.size, 0)
  assert.equal(ctrl.isStaleUpdate(seqPreUndo), true)

  const seqPostUndo = ctrl.nextUpdateSeq()
  assert.equal(ctrl.isStaleUpdate(seqPostUndo), false)
  ctrl.push({ tag: 'GameUpdate', contents: { step: 8 }, arrivalSeq: seqPostUndo })
  const popped = ctrl.pop()
  assert.equal(popped?.contents.step, 8)
})
