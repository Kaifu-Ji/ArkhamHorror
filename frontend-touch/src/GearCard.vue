<script setup lang="ts">
import CardArt from './CardArt.vue'
import type { CardRef } from './cards'

defineProps<{ card: CardRef; title: string; type?: string; stats: string; actionable: boolean }>()
defineEmits<{ open: [anchor: HTMLElement] }>()
</script>

<template>
  <button class="gear-card" :class="{ actionable, exhausted: card.entity?.exhausted }" :aria-label="[title, stats].filter(Boolean).join(' · ')" @click="$emit('open', $event.currentTarget as HTMLElement)">
    <CardArt :card="card" :name="title" :type="type" crop eager />
    <span>{{ title }}</span><small v-if="stats">{{ stats }}</small>
  </button>
</template>
