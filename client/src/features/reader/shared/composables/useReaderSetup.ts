import { computed, onMounted, ref, type Ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { isServerUnreachable } from '@/lib/api'

interface ReaderSetupSources {
  bookLoading: Ref<boolean>
  bookError: Ref<string | null>
  flushProgress: () => Promise<unknown>
}

/** Offline, custom fonts and synced settings fall back to what this device already has. */
export function tolerateUnreachable(reason: unknown) {
  if (!isServerUnreachable(reason)) throw reason
}

/**
 * Runs `openBook` once the reader mounts and again on retry. Covers the work before the book starts
 * opening (fonts, progress, settings), which would otherwise leave a blank page, and any failure there,
 * which would otherwise leave nothing at all.
 */
export function useReaderSetup({ bookLoading, bookError, flushProgress }: ReaderSetupSources, openBook: (isRetry: boolean) => Promise<void>) {
  const { t } = useI18n()
  const pending = ref(true)
  const setupError = ref<string | null>(null)
  // Set once this run has the book on screen; a later failure (bookmarks, annotations) is not worth
  // covering a readable book with an error.
  let bookShown = false

  const readerLoading = computed(() => pending.value || bookLoading.value)
  const readerError = computed(() => (readerLoading.value ? null : (setupError.value ?? bookError.value)))

  async function run(isRetry: boolean) {
    pending.value = true
    setupError.value = null
    bookShown = false
    try {
      await openBook(isRetry)
    } catch (e) {
      console.error('[ReaderView] setup failed', e)
      if (!bookShown) setupError.value = e instanceof Error ? e.message : t('reader.failedToLoadBook')
    } finally {
      pending.value = false
    }
  }

  /** Call once the book has been asked to open. False when it failed to, so the rest of the setup must stop. */
  function showOpenedBook(): boolean {
    if (bookError.value) return false
    bookShown = true
    pending.value = false
    return true
  }

  async function retry() {
    await flushProgress()
    await run(true)
  }

  onMounted(() => void run(false))

  return { readerLoading, readerError, showOpenedBook, retry }
}
