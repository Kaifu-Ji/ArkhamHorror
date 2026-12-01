<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { cardImages, type CardRef } from './cards'

const props = defineProps<{ card: CardRef; name: string; eager?: boolean }>()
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
  <img v-if="urls[attempt]" :key="urls[attempt]" class="card-art" :class="{ 'card-loading': !loaded }" :src="urls[attempt]" :alt="name" :loading="eager ? 'eager' : 'lazy'" decoding="async" referrerpolicy="no-referrer" @load="loaded = true" @error="failed">
  <span v-else class="card-art card-placeholder" role="img" :aria-label="card.facedown ? '未公开的卡牌' : name">
    <span aria-hidden="true">◇</span><small>{{ card.facedown ? '未公开' : name }}</small>
  </span>
</template>
