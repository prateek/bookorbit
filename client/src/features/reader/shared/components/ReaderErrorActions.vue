<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { ArrowLeft, RotateCw } from '@lucide/vue'

const emit = defineEmits<{ back: []; retry: [] }>()

const { t } = useI18n()

function handleBack() {
  emit('back')
}

function handleRetry() {
  emit('retry')
}
</script>

<template>
  <div class="mt-5 flex items-center justify-center gap-2">
    <button
      type="button"
      class="inline-flex h-11 min-w-24 items-center justify-center gap-1.5 rounded-lg border border-border px-4 text-sm font-medium text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/55"
      data-testid="reader-error-back"
      @click="handleBack"
    >
      <ArrowLeft :size="16" aria-hidden="true" />
      {{ t('reader.header.goBack') }}
    </button>
    <button
      type="button"
      class="inline-flex h-11 min-w-24 items-center justify-center gap-1.5 rounded-lg bg-primary px-4 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/55"
      data-testid="reader-error-retry"
      @click="handleRetry"
    >
      <RotateCw :size="16" aria-hidden="true" />
      {{ t('reader.retry') }}
    </button>
  </div>
</template>
