<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { cardImages, type CardRef } from './cards'
import { artPosition } from './artFraming'

const props = defineProps<{ card: CardRef; name: string; eager?: boolean; crop?: boolean; type?: string }>()
const imageKey = computed(() => [props.card.facedown, props.card.code, props.card.back, props.card.art].join(':'))
const urls = computed(() => props.card.facedown ? [] : cardImages(props.card.code, props.card.back, props.card.art))
const attempt = ref(0)
const loaded = ref(false)
watch(imageKey, () => { attempt.value = 0; loaded.value = false })
function failed(event: Event) {
  if ((event.currentTarget as HTMLImageElement).getAttribute('src') !== urls.value[attempt.value]) return
  loaded.value = false
  attempt.value++
}
</script>

<template>
  <span v-if="urls[attempt]" :class="crop ? ['card-art', 'card-crop', { 'card-loading': !loaded, 'portrait-crop': type === 'investigator' }] : 'card-image-contents'" :style="crop ? { '--art-position': artPosition(type) } : undefined">
    <img :key="urls[attempt]" :class="crop ? 'card-crop-image' : ['card-art', { 'card-loading': !loaded }]" :src="urls[attempt]" :alt="name" :loading="eager ? 'eager' : 'lazy'" decoding="async" referrerpolicy="no-referrer" @load="loaded = true" @error="failed">
  </span>
  <span v-else class="card-art card-placeholder" role="img" :aria-label="card.facedown ? '未公开的卡牌' : name">
    <span aria-hidden="true">◇</span><small>{{ card.facedown ? '未公开' : name }}</small>
  </span>
</template>
