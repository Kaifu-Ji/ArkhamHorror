<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import CardArt from './CardArt.vue'
import { type CardCatalog, type CardRef } from './cards'
import { boardCard, fixedValue, titleFor, tokensOf } from './table'
import { items, list, num, obj, str, type Wire } from './wire'

const props = defineProps<{ game: Wire; catalog: CardCatalog; activeId: string; actionable: Set<string> }>()
const emit = defineEmits<{ inspect: [card: CardRef] }>()
const viewport = ref<HTMLElement>()
const scale = ref(1)
const pan = ref({ x: 0, y: 0 })
const pointers = new Map<number, { x: number; y: number }>()
let dragged = false
let suppressClick = false
let previousDistance = 0
let resizeObserver: ResizeObserver
const investigators = computed(() => items(props.game.investigators))
const enemies = computed(() => items(props.game.enemies))
const nodes = computed(() => {
  const locations = items(props.game.locations)
  const columns = Math.min(4, Math.max(1, Math.ceil(Math.sqrt(locations.length))))
  return locations.flatMap((location, index) => {
    const card = boardCard(location, 'location')
    if (!card) return []
    const row = Math.floor(index / columns)
    const rowLength = Math.min(columns, locations.length - row * columns)
    return [{ location, card, x: (index % columns - (rowLength - 1) / 2) * 245, y: (row - (Math.ceil(locations.length / columns) - 1) / 2) * 230 }]
  })
})
const edges = computed(() => {
  const seen = new Set<string>()
  return nodes.value.flatMap((node) => list(node.location.connectedLocations).flatMap((id) => {
    const to = nodes.value.find((candidate) => candidate.location.id === id)
    if (!to || to === node) return []
    const key = [str(id), str(node.location.id)].sort().join(':')
    if (seen.has(key)) return []
    seen.add(key)
    return [{ key, from: node, to }]
  }))
})
function atLocation(entity: Wire, location: unknown): boolean {
  const placement = obj(entity.placement)
  if (entity.location === location || (placement.tag === 'AtLocation' && placement.contents === location)) return true
  return placement.tag === 'InThreatArea' && investigators.value.some((investigator) => investigator.id === placement.contents && atLocation(investigator, location))
}
function fit() {
  const width = viewport.value?.clientWidth ?? 640
  const height = viewport.value?.clientHeight ?? 360
  const worldWidth = Math.max(182, ...nodes.value.map(({ x }) => Math.abs(x) * 2 + 190))
  const worldHeight = Math.max(190, ...nodes.value.map(({ y }) => Math.abs(y) * 2 + 210))
  scale.value = Math.max(.45, Math.min(1, (width - 30) / worldWidth, (height - 30) / worldHeight))
  pan.value = { x: 0, y: 0 }
}
watch(() => nodes.value.map((node) => node.location.id).join(), fit, { flush: 'post' })
onMounted(() => {
  resizeObserver = new ResizeObserver(fit)
  if (viewport.value) resizeObserver.observe(viewport.value)
})
onUnmounted(() => resizeObserver?.disconnect())
function zoom(factor: number) { scale.value = Math.min(2.4, Math.max(.4, scale.value * factor)) }
function down(event: PointerEvent) {
  if (event.button !== 0) return
  if (!pointers.size) { dragged = false; suppressClick = false }
  pointers.set(event.pointerId, { x: event.clientX, y: event.clientY })
  if (pointers.size === 2) {
    dragged = true
    const [a, b] = [...pointers.values()]
    previousDistance = Math.hypot(a.x - b.x, a.y - b.y)
  }
}
function move(event: PointerEvent) {
  const before = pointers.get(event.pointerId)
  if (!before) return
  const dx = event.clientX - before.x, dy = event.clientY - before.y
  if (!dragged && Math.hypot(dx, dy) < 6) return
  dragged = true
  viewport.value?.setPointerCapture(event.pointerId)
  pointers.set(event.pointerId, { x: event.clientX, y: event.clientY })
  if (pointers.size === 1) pan.value = { x: pan.value.x + dx, y: pan.value.y + dy }
  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()]
    const distance = Math.hypot(a.x - b.x, a.y - b.y)
    if (previousDistance > 0) zoom(distance / previousDistance)
    previousDistance = distance
  }
}
function up(event: PointerEvent) {
  pointers.delete(event.pointerId)
  if (dragged) suppressClick = true
}
function inspect(card: CardRef) {
  if (!suppressClick) emit('inspect', card)
}
</script>

<template>
  <section class="map" aria-label="调查地图">
    <div ref="viewport" class="map-viewport" @pointerdown="down" @pointermove="move" @pointerup="up" @pointercancel="up" @pointerleave="up">
      <div v-if="!nodes.length" class="map-empty">
        <img src="/seal.svg" alt="" aria-hidden="true"><p>等待调查地点出现</p>
        <span>继续下方的当前决定，布置调查桌。</span>
      </div>
      <div v-else class="map-world" :style="{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${scale})`, '--map-target': `${44 / scale}px` }">
        <svg class="map-lines" width="1" height="1" aria-hidden="true">
          <line v-for="line in edges" :key="line.key" :x1="line.from.x" :y1="line.from.y" :x2="line.to.x" :y2="line.to.y" />
        </svg>
        <article v-for="node in nodes" :key="node.card.id" class="location-node" :style="{ left: `${node.x}px`, top: `${node.y}px` }">
          <button class="location-tile" :class="{ actionable: actionable.has(node.card.id), occupied: investigators.some((i) => i.id === activeId && atLocation(i, node.location.id)) }" @click="inspect(node.card)">
            <CardArt :card="node.card" :name="titleFor(node.card, catalog)" eager />
            <strong>{{ titleFor(node.card, catalog) }}</strong>
            <span class="location-meta">{{ node.location.revealed ? `隐藏值 ${num(node.location.modifiedShroud) ?? fixedValue(node.location.shroud) ?? '—'}` : '未揭示' }} <span v-if="tokensOf(node.location.tokens).Clue">· 线索 {{ tokensOf(node.location.tokens).Clue }}</span></span>
          </button>
          <div class="map-occupants">
            <template v-for="entity in [...investigators, ...enemies].filter((occupant) => atLocation(occupant, node.location.id))" :key="str(entity.id)">
              <button v-if="boardCard(entity, '')" class="occupant" :class="{ hostile: enemies.includes(entity), actionable: actionable.has(boardCard(entity, '')!.id) }" @click="inspect(boardCard(entity, '')!)">
                <CardArt :card="boardCard(entity, '')!" :name="titleFor(boardCard(entity, '')!, catalog)" />
                <span>{{ titleFor(boardCard(entity, '')!, catalog) }}<small v-if="enemies.includes(entity)"> · {{ tokensOf(entity.tokens).Damage ?? 0 }}/{{ num(entity.modifiedHealth) ?? fixedValue(entity.health) ?? '—' }}</small></span>
              </button>
            </template>
          </div>
        </article>
      </div>
    </div>
    <div v-if="nodes.length" class="map-controls" aria-label="调整地图">
      <button aria-label="缩小地图" @click="zoom(1 / 1.2)">−</button><button aria-label="放大地图" @click="zoom(1.2)">＋</button><button @click="fit">居中复位</button>
    </div>
  </section>
</template>
