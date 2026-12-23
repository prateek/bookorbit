<script setup lang="ts">
import type { EndCard } from '../composables/useEndCard'
import NextChapterCard from './NextChapterCard.vue'

defineProps<{ endCard: EndCard }>()
</script>

<template>
  <div
    v-if="endCard.visible.value"
    class="pointer-events-none absolute inset-x-0 bottom-[calc(env(safe-area-inset-bottom)+5rem)] z-[45] flex justify-center px-3"
  >
    <NextChapterCard
      v-bind="endCard.card"
      class="pointer-events-auto"
      @open-next="endCard.openNext"
      @mark-read="endCard.markChapterRead"
      @dismiss="endCard.dismiss"
    />
  </div>
</template>
