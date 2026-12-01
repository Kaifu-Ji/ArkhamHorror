<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import CardArt from './CardArt.vue'
import { type CardCatalog, type CardRef } from './cards'
import { boardCard, fixedValue, titleFor, tokensOf } from './table'
import { items, list, num, obj, str, type Wire } from './wire'
import { mapCoordinates } from './scenarioLayouts'

type MapAction = { index: number; label: string }
const props = defineProps<{ game: Wire; catalog: CardCatalog; activeId: string; actions: ReadonlyMap<string, MapAction[]>; pending: boolean }>()
const emit = defineEmits<{ inspect: [card: CardRef]; choose: [index: number]; actions: [card: CardRef, anchor: HTMLElement] }>()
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
  const locations = items(props.game.locations).flatMap((location) => {
    const card = boardCard(location, 'location')
    return card ? [{ location, card }] : []
  })
  const points = mapCoordinates(str(obj(props.game.scenario).id), locations.map(({ card }) => card.code))
  return locations.map((node, index) => ({ ...node, ...points[index] }))
})
const edges = computed(() => {
  const seen = new Set<string>()
  return nodes.value.flatMap((node) => list(node.location.connectedLocations).flatMap((id) => {
    const to = nodes.value.find((candidate) => candidate.location.id === id)
    if (!to || to === node) return []
    const key = [str(id), str(node.location.id)].sort().join(':')
    if (seen.has(key)) return []
    seen.add(key)
    const bend = Math.hypot(node.x - to.x, node.y - to.y) * 0.1
    return [{ key, path: `M${node.x},${node.y} Q${(node.x + to.x) / 2 + bend},${(node.y + to.y) / 2 - bend} ${to.x},${to.y}` }]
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
  const worldHeight = Math.max(200, ...nodes.value.map(({ y }) => Math.abs(y) * 2 + 225))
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
function action(card: CardRef, event: MouseEvent) {
  if ((event.detail && suppressClick) || props.pending) return
  const choices = props.actions.get(card.id) ?? []
  if (choices.length === 1) emit('choose', choices[0].index)
  else if (choices.length) emit('actions', card, event.currentTarget as HTMLElement)
}
function actionTitle(card: CardRef) {
  const choices = props.actions.get(card.id) ?? []
  const labels = [...new Set(choices.map(({ label }) => label))]
  return choices.length === 1 ? labels[0] : labels.length > 1 ? labels.slice(0, 3).join(' / ') : `${labels[0]} · ${choices.length}`
}
</script>

<template>
  <section class="map" aria-label="调查地图">
    <div ref="viewport" class="map-viewport" @pointerdown="down" @pointermove="move" @pointerup="up" @pointercancel="up" @pointerleave="up">
      <div v-if="!nodes.length" class="map-empty">
        <img src="/seal.svg" alt="" aria-hidden="true"><p>等待调查地点出现</p>
        <span>完成当前决定后，地点会在这里出现。</span>
      </div>
      <div v-else class="map-world" :style="{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${scale})`, '--map-target': `${44 / scale}px` }">
        <svg class="map-lines" width="1" height="1" aria-hidden="true">
          <path v-for="line in edges" :key="line.key" :d="line.path" />
        </svg>
        <article v-for="node in nodes" :key="node.card.id" class="location-node" :style="{ left: `${node.x}px`, top: `${node.y}px` }">
          <button class="location-tile" :class="{ actionable: actions.has(node.card.id), occupied: investigators.some((i) => i.id === activeId && atLocation(i, node.location.id)) }" @click="!$event.detail ? emit('inspect', node.card) : inspect(node.card)">
            <CardArt :card="node.card" :name="titleFor(node.card, catalog)" type="location" crop eager />
            <strong>{{ titleFor(node.card, catalog) }}</strong>
            <span class="location-meta"><span class="map-shroud">{{ node.location.revealed ? `隐藏 ${num(node.location.modifiedShroud) ?? fixedValue(node.location.shroud) ?? '—'}` : '未揭示' }}</span><span v-if="node.location.revealed" class="map-clue">线索 {{ tokensOf(node.location.tokens).Clue ?? 0 }}</span></span>
          </button>
          <button v-if="actions.has(node.card.id)" class="map-action map-location-action" :disabled="pending" @click="action(node.card, $event)">{{ actionTitle(node.card) }}</button>
          <div class="map-occupants">
            <template v-for="entity in [...investigators, ...enemies].filter((occupant) => atLocation(occupant, node.location.id))" :key="str(entity.id)">
              <div v-if="boardCard(entity, '')" class="map-entity">
                <button class="occupant" :class="{ hostile: enemies.includes(entity), actionable: actions.has(boardCard(entity, '')!.id) }" :title="titleFor(boardCard(entity, '')!, catalog)" @click="!$event.detail ? emit('inspect', boardCard(entity, '')!) : inspect(boardCard(entity, '')!)">
                  <CardArt :card="boardCard(entity, '')!" :name="titleFor(boardCard(entity, '')!, catalog)" :type="enemies.includes(entity) ? 'enemy' : 'investigator'" crop eager />
                  <span v-if="enemies.includes(entity)">{{ titleFor(boardCard(entity, '')!, catalog) }}<small class="map-health">伤害 {{ tokensOf(entity.tokens).Damage ?? 0 }}/{{ num(entity.modifiedHealth) ?? fixedValue(entity.health) ?? '—' }}</small></span>
                </button>
                <button v-if="enemies.includes(entity) && actions.has(boardCard(entity, '')!.id)" class="map-action" :disabled="pending" @click="action(boardCard(entity, '')!, $event)">{{ actionTitle(boardCard(entity, '')!) }}</button>
              </div>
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
