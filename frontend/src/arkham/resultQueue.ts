/* Coordinates incoming websocket results with `uiLock` (revelations, draw
 * spotlights, tarot spreads, smoke-puff animations).
 *
 * Extracted from Game.vue so every ordering/coalescing invariant is tested
 * directly:
 * - Other-player targeted overlays (`GameCardOnly`, `GameDrewCards`) short-
 *   circuit BEFORE taking `uiLock`.
 * - Queued `GameUpdate` frames coalesce so only the newest one replays on
 *   unlock, and a stale queued `GameUpdate` can never overwrite a newer
 *   unlocked update (tracked via monotonic arrival sequence, NOT
 *   `scenarioSteps`, because Undo legitimately lowers `scenarioSteps`).
 * - Clearing on Undo resets both queue head and minimum valid arrival sequence
 *   so pre-undo decodes cannot overwrite post-undo state.
 */

export interface QueuedGameUpdate {
  tag: 'GameUpdate'
  contents: unknown
  arrivalSeq: number
}

export type QueuedResult =
  | QueuedGameUpdate
  | { tag: string; [key: string]: unknown }

export interface OverlayFilterContext {
  spectate: boolean
  solo: boolean
  playerId: string | null
  drawSpotlight: string
}

export function shouldIgnoreTargetedOverlay(
  result: { tag: string; player?: unknown; kind?: unknown },
  ctx: OverlayFilterContext,
): boolean {
  if (ctx.spectate) return true

  if (result.tag === 'GameCardOnly') {
    if (typeof result.player === 'string' && !ctx.solo && result.player !== ctx.playerId) {
      return true
    }
    return false
  }

  if (result.tag === 'GameDrewCards') {
    if (ctx.drawSpotlight === 'off') return true
    if (typeof result.player === 'string' && !ctx.solo && result.player !== ctx.playerId) {
      return true
    }
    if (ctx.drawSpotlight === 'upkeep' && typeof result.kind === 'string' && result.kind !== 'upkeep') {
      return true
    }
    return false
  }

  return false
}

export class ResultQueueController {
  private items: QueuedResult[] = []
  private head = 0
  private seqCounter = 0
  private minValidSeq = 0
  private lastAppliedUnlockedSeq = 0

  nextUpdateSeq(): number {
    this.seqCounter += 1
    return this.seqCounter
  }

  get size(): number {
    return Math.max(0, this.items.length - this.head)
  }

  /**
   * Returns true if a `GameUpdate` with `arrivalSeq` is already superseded by
   * a cleared/undone generation or an equal/newer unlocked apply.
   */
  isStaleUpdate(arrivalSeq: number): boolean {
    return arrivalSeq <= this.minValidSeq || arrivalSeq <= this.lastAppliedUnlockedSeq
  }

  /**
   * Returns true if a `GameUpdate` was invalidated by an explicit `clear()`
   * (e.g. Undo) while its async decode was in flight.
   */
  isInvalidated(arrivalSeq: number): boolean {
    return arrivalSeq <= this.minValidSeq
  }

  markAppliedUnlocked(arrivalSeq: number): void {
    if (arrivalSeq > this.lastAppliedUnlockedSeq) {
      this.lastAppliedUnlockedSeq = arrivalSeq
    }
  }

  push(item: QueuedResult): void {
    if (item.tag === 'GameUpdate' && typeof item.arrivalSeq === 'number') {
      const incoming = item as QueuedGameUpdate
      if (this.isStaleUpdate(incoming.arrivalSeq)) return

      // Coalesce: keep only the newest GameUpdate in the pending queue.
      let maxQueuedSeq = 0
      const active = this.items.slice(this.head)
      for (const existing of active) {
        if (existing.tag === 'GameUpdate' && typeof existing.arrivalSeq === 'number') {
          if (existing.arrivalSeq > maxQueuedSeq) maxQueuedSeq = existing.arrivalSeq
        }
      }
      if (incoming.arrivalSeq <= maxQueuedSeq) return

      this.items = active.filter((existing) => existing.tag !== 'GameUpdate')
      this.head = 0
      this.items.push(incoming)
      return
    }

    this.items.push(item)
  }

  pop(): QueuedResult | undefined {
    while (this.head < this.items.length) {
      const next = this.items[this.head++]
      if (this.head >= this.items.length) {
        this.items = []
        this.head = 0
      }
      if (next.tag === 'GameUpdate' && typeof next.arrivalSeq === 'number') {
        if (this.isStaleUpdate(next.arrivalSeq)) continue
      }
      return next
    }
    this.items = []
    this.head = 0
    return undefined
  }

  /**
   * Drops all queued items, resets `head`, and advances the invalidation floor
   * so pre-clear in-flight decodes cannot overwrite post-clear state.
   */
  clear(): void {
    this.items = []
    this.head = 0
    this.minValidSeq = this.nextUpdateSeq()
  }

  /**
   * Drains queued items while `isLocked()` stays false.
   */
  drain(isLocked: () => boolean, handle: (item: QueuedResult) => void): number {
    let processed = 0
    while (!isLocked()) {
      const next = this.pop()
      if (!next) break
      handle(next)
      processed += 1
      if (isLocked()) break
    }
    return processed
  }
}
