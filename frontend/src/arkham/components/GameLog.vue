<script lang="ts" setup>
/* The game log panel.
 *
 * Owns the open/closed state for the whole list, so the "live tail" rule has
 * one implementation:
 *
 *   The newest top-level entry has its entire spine open; it closes when the
 *   next entry arrives. A click pins an entry against that rule and survives
 *   new arrivals, so you can study an older test while play continues.
 *
 * The rule is applied to the batch, not per entry: entries arrive one frame
 * per action, so the panel lands with the last event of that action open.
 * See docs/game-log/ for why this beats collapsing everything.
 */
import { computed, nextTick, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useDbCardStore } from '@/stores/dbCards'
import GameLogEntry from '@/arkham/components/GameLogEntry.vue'
import LogGroupBlock from '@/arkham/components/LogGroupBlock.vue'
import { groupLogEntries, type LogEntry } from '@/arkham/types/GameLog'
import { buildActionSummarySections } from '@/arkham/logSummary'

const props = withDefaults(
  defineProps<{
    entries: readonly LogEntry[]
    /* Whether entries offer "undo back to here". Off by default so a viewer
       that cannot rewind -- the replay viewer -- has to say nothing. */
    canUndo?: boolean
    /* Whether the compose box is shown. Same default and same reason. */
    canChat?: boolean
    /* This client's seat, for entries addressed to one player.

       Worth being precise about what that is: every investigator's hand is
       already in the payload this client decodes, so an OnlyPlayer entry is a
       presentation choice -- "this line is about your hand, not the table's" --
       and not a confidentiality boundary. Treat it as such. */
    playerId?: string | null
    /* The first game step of the scenario being played. An entry below it is
       from an earlier scenario, so it offers no undo -- undoing to one rewinds
       the campaign out of the scenario it is in (#6079). Null means the log has
       no scenario banners to derive it from, i.e. "cannot tell": the control
       stays, and the server is the one that refuses. */
    scenarioFirstStep?: number | null
  }>(),
  { canUndo: false, canChat: false, playerId: null, scenarioFirstStep: null },
)

const emit = defineEmits<{
  undo: [step: number, label: string, seq: number | null]
  say: [text: string]
  loadOlder: [beforeSeq: number]
}>()

const { t, locale } = useI18n()
const dbCards = useDbCardStore()
const viewMode = ref<'log' | 'summary'>('log')
const isZh = computed(() => locale.value.toLowerCase().startsWith('zh'))

/* The compose box. Deliberately plain: a line of text, Enter to send. Anything
   richer belongs in the log entry, not here. */
const draft = ref('')

function send() {
  const text = draft.value.trim()
  if (!text) return
  draft.value = ''
  emit('say', text)
}

/* An entry addressed to one seat is hidden from the others. With no seat at all
   (a spectator) only the entries meant for everyone show. */
const forThisSeat = computed(() =>
  props.entries.filter(
    (e) => e.audience.tag === 'Everyone' || e.audience.contents === props.playerId,
  ),
)

/* Everything loaded, not a fixed window. The server already bounds the opening
   payload to its tail; once a reader has deliberately paged further back, the
   point is to show what they asked for. */
const visible = computed(() => forThisSeat.value)

/* Consecutive entries sharing a group id are drawn as one block. The grouping
   is done here, not on the server: the stored log stays a flat append-only
   list, which is what lets undo delete by step and leave a partially-undone
   block looking right. */
const items = computed(() => groupLogEntries(visible.value))

/* Concise per-turn / per-phase summary cards built from the same structured
   log entries so any player (AI co-op, human multiplayer, or solo multi-handed)
   can immediately see what teammates did without reading every sub-step. */
const summarySections = computed(() =>
  buildActionSummarySections(visible.value, { t, dbCards, playerId: props.playerId }),
)

/* The newest top-level entry that actually has detail to show. An entry with
   no children cannot be the tail -- but it still ends the previous one's turn
   as tail, which is what makes "or nested" in the rule true.

   Indexed into `items`, not `entries`: the list renders items, and a path is
   that item's position. */
const tailPath = computed(() => {
  for (let i = items.value.length - 1; i >= 0; i -= 1) {
    const item = items.value[i]
    if (item.kind === 'entry' && item.entry.children.length > 0) return String(i)
  }
  return null
})

/* Overrides, keyed by the same index path the entries render with. Recorded
   only where the choice differs from the rule, so an entry falls back to the
   rule the moment they agree again -- that is what stops a pin from going
   stale once the entry it pinned becomes the tail anyway. */
const pinnedOpen = ref(new Set<string>())
const pinnedShut = ref(new Set<string>())

function autoOpen(path: string): boolean {
  const top = path.split('.')[0]
  const item = items.value[Number(top)]
  /* A block stays open until something outside it follows -- and chat does not
     count, because someone typing during a test should not fold the test away
     under them.

     NOT "collapse when the summary arrives": entries keep arriving after the
     result -- the clue the investigation discovered lands after the test is
     resolved -- so closing on the summary shut the block while it was still
     being written to, and the result flashed past. */
  if (item && item.kind === 'group') {
    return !items.value
      .slice(Number(top) + 1)
      .some((next) => next.kind === 'group' || next.entry.kind !== 'Chat')
  }
  return tailPath.value !== null && top === tailPath.value
}

function isOpen(path: string): boolean {
  if (pinnedShut.value.has(path)) return false
  if (pinnedOpen.value.has(path)) return true
  return autoOpen(path)
}

function isTail(path: string): boolean {
  return path === tailPath.value
}

function isPinned(path: string): boolean {
  return pinnedOpen.value.has(path) || pinnedShut.value.has(path)
}

function onToggle(path: string, open: boolean) {
  pinnedOpen.value.delete(path)
  pinnedShut.value.delete(path)
  if (open !== autoOpen(path)) {
    ;(open ? pinnedOpen : pinnedShut).value.add(path)
  }
  /* Sets are not deeply reactive about membership through a ref, so nudge them. */
  pinnedOpen.value = new Set(pinnedOpen.value)
  pinnedShut.value = new Set(pinnedShut.value)
}

const scroller = ref<HTMLElement | null>(null)
const pinnedToBottom = ref(true)

/* Only follow the log when the reader is already at the bottom. Yanking them
   back down while they are reading scrollback is the classic chat-log bug. */
/* The oldest structured entry we hold, which is the cursor for the next page
   back. Legacy rows carry no seq and sort before every structured one, so they
   are not reachable this way -- see getGameLogBefore. */
const oldestSeq = computed(() => {
  for (const entry of props.entries) {
    if (entry.seq > 0) return entry.seq
  }
  return null
})

const loadingOlder = ref(false)

function onScroll() {
  const el = scroller.value
  if (!el) return
  pinnedToBottom.value = el.scrollHeight - el.scrollTop - el.clientHeight < 40

  /* Near the top: ask for the page before what we hold. Guarded by a flag
     rather than by scroll position alone, because prepending keeps the reader
     near the top and would otherwise fire again immediately. */
  if (el.scrollTop < 80 && !loadingOlder.value && oldestSeq.value !== null) {
    loadingOlder.value = true
    emit('loadOlder', oldestSeq.value)
  }
}

/* Clear the guard once the prepend has landed, and hold the reader's place:
   without this the view jumps, because the content above them just grew. */
watch(
  () => props.entries.length,
  async (now, before) => {
    if (!loadingOlder.value) return
    const el = scroller.value
    const heightBefore = el?.scrollHeight ?? 0
    await nextTick()
    if (el && now > before) el.scrollTop = el.scrollHeight - heightBefore
    loadingOlder.value = false
  },
)

watch(
  /* Length plus the newest seq, not a deep watch: entries are append-only, so
     these are the only two things that should move the scroll. A legacy-only
     log has no seq to change, which is why length is in here too. */
  () => [props.entries.length, props.entries[props.entries.length - 1]?.seq ?? 0] as const,
  async () => {
    if (!pinnedToBottom.value) return
    await nextTick()
    const el = scroller.value
    if (el) el.scrollTop = el.scrollHeight
  },
  { immediate: true, flush: 'post' },
)
</script>

<template>
  <div class="game-log">
    <div class="game-log__tabs" role="tablist" :aria-label="isZh ? '日志视图切换' : 'Log view mode'">
      <button
        type="button"
        role="tab"
        class="game-log__tab"
        :class="{ active: viewMode === 'log' }"
        :aria-selected="viewMode === 'log'"
        @click="viewMode = 'log'"
      >
        {{ isZh ? '详细日志' : 'Full Log' }}
      </button>
      <button
        type="button"
        role="tab"
        class="game-log__tab"
        :class="{ active: viewMode === 'summary' }"
        :aria-selected="viewMode === 'summary'"
        @click="viewMode = 'summary'"
      >
        {{ isZh ? '行动摘要' : 'Turn Summary' }}
        <span v-if="summarySections.length" class="game-log__tab-count">{{ summarySections.length }}</span>
      </button>
    </div>

    <div ref="scroller" class="game-log__scroll" @scroll.passive="onScroll">
      <ul v-if="viewMode === 'log'" class="game-log__list">
        <template v-for="(item, i) in items" :key="item.kind === 'group' ? `g${item.id}` : `e${i}`">
          <GameLogEntry
            v-if="item.kind === 'entry'"
            :entry="item.entry"
            :path="String(i)"
            :depth="0"
            :is-open="isOpen"
            :is-tail="isTail"
            :is-pinned="isPinned"
            :can-undo="canUndo"
            :scenario-first-step="scenarioFirstStep"
            @toggle="onToggle"
            @undo="(step, label, seq) => emit('undo', step, label, seq)"
          />
          <LogGroupBlock
            v-else
            :group="item"
            :path="String(i)"
            :is-open="isOpen"
            :is-tail="isTail"
            :is-pinned="isPinned"
            :can-undo="canUndo"
            :scenario-first-step="scenarioFirstStep"
            @toggle="onToggle"
            @undo="(step, label, seq) => emit('undo', step, label, seq)"
          />
        </template>
      </ul>

      <div v-else class="game-log__summary">
        <p v-if="summarySections.length === 0" class="game-log__summary-empty">
          {{ isZh ? '暂无可汇总的行动记录。' : 'No actions recorded yet.' }}
        </p>
        <section
          v-for="sec in summarySections"
          :key="sec.id"
          class="game-log__summary-card"
        >
          <header class="game-log__summary-head">
            <span class="game-log__summary-title">{{ sec.title }}</span>
            <span v-if="sec.round" class="game-log__summary-round">
              {{ isZh ? `第 ${sec.round} 轮` : `Round ${sec.round}` }}
            </span>
          </header>
          <ul class="game-log__summary-items">
            <li
              v-for="it in sec.items"
              :key="it.id"
              class="game-log__summary-item"
              :class="[
                `is-${it.kind.toLowerCase()}`,
                it.tone ? `tone-${it.tone.toLowerCase()}` : '',
              ]"
            >
              <span class="game-log__summary-text">{{ it.text }}</span>
              <span v-if="it.detail" class="game-log__summary-detail"> → {{ it.detail }}</span>
            </li>
          </ul>
        </section>
      </div>
    </div>

    <form v-if="canChat" class="game-log__compose" @submit.prevent="send">
      <input
        v-model="draft"
        class="game-log__input"
        type="text"
        maxlength="500"
        :placeholder="$t('log.sayPlaceholder')"
        :aria-label="$t('log.sayPlaceholder')"
      />
      <button class="game-log__send" type="submit" :disabled="draft.trim().length === 0">
        {{ $t('log.say') }}
      </button>
    </form>
  </div>
</template>

<style scoped>
/* No box inside a box. The sidebar is already a panel, and the log used to sit
   in a second rounded, inset card inside it, with a third around every entry.
   The log IS the panel now: it keeps the dark surface (the entries are light
   text, and the sidebar itself is pale in a light theme) but fills its parent
   with no margin, no radius and no second edge. */
.game-log {
  background: var(--neutral-dark);
  width: 100%;
  height: 100%;
  min-height: 0;
  flex: 1 1 auto;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.game-log__tabs {
  flex: none;
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 4px;
  padding: 6px 10px;
  border-bottom: 1px solid var(--box-border);
  background: rgba(0, 0, 0, 0.24);
}

.game-log__tab {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  padding: 5px 8px;
  border-radius: 5px;
  border: 1px solid transparent;
  background: transparent;
  color: #9ba5b8;
  font: inherit;
  font-size: 0.76em;
  font-weight: 600;
  cursor: pointer;
  transition: background 120ms ease, color 120ms ease, border-color 120ms ease;
}

.game-log__tab:hover {
  color: #e6ecf5;
  background: rgba(255, 255, 255, 0.06);
}

.game-log__tab.active {
  color: #fff;
  background: rgba(255, 255, 255, 0.11);
  border-color: var(--box-border);
}

.game-log__tab-count {
  font-size: 0.85em;
  padding: 0 5px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.12);
  color: #dbe4f0;
}

.game-log__summary {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.game-log__summary-empty {
  color: #8b95a7;
  font-size: 0.82em;
  text-align: center;
  padding: 18px 8px;
  margin: 0;
}

.game-log__summary-card {
  background: rgba(255, 255, 255, 0.04);
  border: 1px solid rgba(255, 255, 255, 0.09);
  border-radius: 6px;
  padding: 8px 10px;
}

.game-log__summary-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 5px;
  padding-bottom: 4px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.07);
}

.game-log__summary-title {
  font-size: 0.8em;
  font-weight: 700;
  color: #e8edf5;
}

.game-log__summary-round {
  font-size: 0.72em;
  color: #9ba5b8;
  flex: none;
}

.game-log__summary-items {
  list-style: disc;
  margin: 0;
  padding-left: 16px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.game-log__summary-item {
  font-size: 0.79em;
  line-height: 1.4;
  color: #d6deea;
}

.game-log__summary-item.is-chat {
  color: #93c5fd;
}

.game-log__summary-item.tone-good {
  color: #86efac;
}

.game-log__summary-item.tone-bad {
  color: #fca5a5;
}

.game-log__summary-detail {
  color: #9fb0c7;
}

.game-log__scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  /* The padding lives here, not on a wrapper, so a phase banner can cancel it
     and run edge to edge. */
  padding: 10px 12px 14px;
}

.game-log__list {
  list-style: none;
  margin: 0;
  padding: 0;
}

.game-log__compose {
  flex: none;
  display: flex;
  gap: 6px;
  padding: 8px 10px;
  border-top: 1px solid var(--box-border);
  background: rgba(0, 0, 0, 0.25);
}

.game-log__input {
  flex: 1 1 auto;
  min-width: 0;
  padding: 7px 9px;
  font: inherit;
  font-size: 0.8em;
  color: #fff;
  background: rgba(0, 0, 0, 0.35);
  border: 1px solid var(--box-border);
  border-radius: 4px;
}

.game-log__input::placeholder {
  color: #7f8798;
}

.game-log__input:focus-visible {
  outline: 2px solid var(--important);
  outline-offset: -1px;
}

/* Its own styles, because Question.vue puts blanket rules on bare `button`.
   Muted on purpose: it sits under the log all game and should not compete with
   the entries for attention. */
.game-log__send {
  flex: none;
  padding: 7px 12px;
  font: inherit;
  font-size: 0.74em;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: #cfd6e2;
  background: rgba(255, 255, 255, 0.07);
  border: 1px solid var(--box-border);
  border-radius: 4px;
  cursor: pointer;
  transition: background 120ms ease, color 120ms ease;
}

.game-log__send:hover:not(:disabled) {
  color: #fff;
  background: rgba(255, 255, 255, 0.13);
}

.game-log__send:disabled {
  opacity: 0.4;
  cursor: default;
}

@media (prefers-reduced-motion: reduce) {
  .game-log__send {
    transition: none;
  }
}
</style>
