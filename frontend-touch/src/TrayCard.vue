<script setup lang="ts">
import { onBeforeUnmount, watch } from 'vue'
import CardArt from './CardArt.vue'
import { gestureDirection } from './cardGesture'
import type { CardRef } from './cards'

const props = defineProps<{ card: CardRef; title: string; actionable: boolean; canDrag: boolean; enabled: boolean; question: string }>()
const emit = defineEmits<{
  inspect: []; actions: []; drag: [point: { x: number; y: number }]; drop: [point: { x: number; y: number }]; cancel: []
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
  timer = setTimeout(() => {
    suppressClick = true
    clear()
    emit('actions')
  }, 480)
}
function move(event: PointerEvent) {
  if (event.pointerId !== pointer) return
  if (!dragging) {
    const direction = gestureDirection(event.clientX - origin.x, event.clientY - origin.y, props.canDrag)
    if (direction === 'wait') return
    suppressClick = true
    if (direction === 'cancel') { clear(); return }
    clearTimeout(timer)
    dragging = true
    ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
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
  <button class="tray-card" :class="{ actionable, 'can-drag': canDrag }" :aria-label="title"
    @pointerdown="start" @pointermove="move" @pointerup="end" @pointercancel="cancel" @pointerleave="!dragging && cancel()"
    @lostpointercapture="cancel" @click="click" @contextmenu.prevent
    @keydown.shift.f10.prevent="emit('actions')" @dragstart.prevent>
    <CardArt :card="card" :name="title" eager /><span>{{ title }}</span>
  </button>
</template>
