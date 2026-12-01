<script setup lang="ts">
import { onBeforeUnmount, watch } from 'vue'
import CardArt from './CardArt.vue'
import { gestureDirection } from './cardGesture'
import type { CardRef } from './cards'

const props = defineProps<{ card: CardRef; title: string; type?: string; cost?: number; actionable: boolean; enabled: boolean; question: string }>()
const emit = defineEmits<{
  inspect: []; actions: [anchor: HTMLElement]; drag: [point: { x: number; y: number }]; drop: [point: { x: number; y: number }]; cancel: []
}>()
let pointer: number | undefined
let origin = { x: 0, y: 0 }
let timer: ReturnType<typeof setTimeout> | undefined
let dragging = false
let suppressClick = false

function clear() {
  clearTimeout(timer)
  timer = undefined
  pointer = undefined
  dragging = false
}
function cancel() {
  if (dragging) emit('cancel')
  clear()
}
function start(event: PointerEvent) {
  if (!event.isPrimary || event.button !== 0 || !props.enabled) return
  cancel()
  suppressClick = false
  pointer = event.pointerId
  origin = { x: event.clientX, y: event.clientY }
  const anchor = event.currentTarget as HTMLElement
  anchor.setPointerCapture(event.pointerId)
  timer = setTimeout(() => {
    suppressClick = true
    clear()
    emit('actions', anchor)
  }, 480)
}
function move(event: PointerEvent) {
  if (event.pointerId !== pointer) return
  if (!dragging) {
    const direction = gestureDirection(event.clientX - origin.x, event.clientY - origin.y, props.actionable)
    if (direction === 'wait') return
    suppressClick = true
    if (direction === 'cancel') { clear(); return }
    clearTimeout(timer)
    dragging = true
  }
  emit('drag', { x: event.clientX, y: event.clientY })
}
function end(event: PointerEvent) {
  if (event.pointerId !== pointer) return
  const dropped = dragging
  clear()
  if (dropped) emit('drop', { x: event.clientX, y: event.clientY })
}
function click(event: MouseEvent) {
  if (event.detail === 0 || !suppressClick) emit('inspect')
  suppressClick = false
}
watch(() => props.enabled, (enabled) => { if (!enabled) cancel() })
watch(() => props.question, cancel)
onBeforeUnmount(cancel)
</script>

<template>
  <button class="tray-card" :class="{ actionable, 'can-drag': actionable, 'card-pending': actionable && !enabled }" :aria-label="title"
    @pointerdown="start" @pointermove="move" @pointerup="end" @pointercancel="cancel" @pointerleave="!dragging && cancel()"
    @lostpointercapture="cancel" @click="click" @contextmenu.prevent
    @keydown.shift.f10.prevent="emit('actions', $event.currentTarget as HTMLElement)" @dragstart.prevent>
    <CardArt :card="card" :name="title" :type="type" crop eager /><span v-if="cost !== undefined && cost >= 0" class="card-cost" :aria-label="`费用 ${cost}`">{{ cost }}</span><span class="tray-title">{{ title }}</span>
  </button>
</template>
