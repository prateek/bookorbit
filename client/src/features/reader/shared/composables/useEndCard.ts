import { computed, reactive, ref, watch, type Ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import type { BookDetail } from '@bookorbit/types'
import type { FoliateRenderer } from '../../epub/composables/useFoliate'
import type { SeriesChapterTarget } from '../../series-nav/series-chapter-panel'
import { canShowEndCard, isEndCardVisible, useEndCardRequest } from './useEndCardRequest'
import { finishChapter, handOffToNextChapter, useEndCardReadState, type FinishChapterSteps } from './useEndCardReadState'
import { primarySeriesId } from './useReaderBack'
import { useSeriesNextBook } from './useSeriesNextBook'

const END_FRACTION = 0.9999

type EndAwareRenderer = FoliateRenderer & { atEnd?: boolean; scrolled?: boolean }

interface EndCardSources {
  bookId: number
  /** False for formats that open in their own reader. */
  enabled: boolean
  book: Readonly<Ref<BookDetail | null>>
  progress: { fraction: Ref<number>; percentage: Ref<number>; save: () => Promise<unknown>; flush: () => Promise<unknown> }
  trackingEnabled: Ref<boolean>
  endSession: () => void
  /** True while something else owns the screen, such as loading, an error or narration. */
  isBusy: () => boolean
  openChapter: (target: SeriesChapterTarget) => Promise<unknown>
}

/**
 * A web serial is one file per chapter, so the end of the book is the end of the chapter: offers the
 * next one in the series and an explicit "Mark as read".
 */
export function useEndCard({ bookId, enabled, book, progress, trackingEnabled, endSession, isBusy, openChapter }: EndCardSources) {
  const { t } = useI18n()
  const { nextBook, unreadAfter, load: loadNextBook } = useSeriesNextBook('epub')
  const { requested, request, dismiss, syncAtEnd } = useEndCardRequest()
  const { markedRead, sync, refresh, markRead } = useEndCardReadState(bookId)
  const markingRead = ref(false)
  const openingNext = ref(false)

  const available = computed(() => canShowEndCard({ tracking: trackingEnabled.value, hasNextBook: nextBook.value !== null }))
  const visible = computed(() =>
    isEndCardVisible({
      requested: requested.value,
      readerBusy: isBusy(),
      tracking: trackingEnabled.value,
      hasNextBook: nextBook.value !== null,
    }),
  )
  const caughtUpSince = computed(() => (unreadAfter.value === 0 ? (book.value?.addedAt ?? null) : null))
  const peek = computed(() => !trackingEnabled.value)

  watch(
    book,
    (loaded) => {
      if (!loaded || !enabled) return
      sync(loaded.readStatus?.status)
      void loadNextBook(primarySeriesId(loaded), bookId)
    },
    { immediate: true },
  )

  watch(requested, (asked) => {
    if (asked) void progress.flush().then(refresh)
  })

  /** Call on every relocate. */
  function onRelocate(current: FoliateRenderer | null) {
    const renderer = current as EndAwareRenderer | null
    // The paginator knows exactly when the last page is showing; in scrolled flow (and for renderers
    // without `atEnd`) the reported fraction reaches 1 at the bottom of the last section.
    const reachedEnd =
      renderer && !renderer.scrolled && typeof renderer.atEnd === 'boolean' ? renderer.atEnd : progress.fraction.value >= END_FRACTION
    syncAtEnd(reachedEnd, { scrolled: renderer?.scrolled === true })
  }

  const steps: FinishChapterSteps = {
    saveEndPosition: () => {
      progress.percentage.value = 100
      return progress.save()
    },
    endSession,
    isRead: () => markedRead.value,
    canMarkRead: () => trackingEnabled.value,
    markRead,
  }

  async function openNext() {
    const target = nextBook.value
    if (!target || openingNext.value) return
    openingNext.value = true
    try {
      await handOffToNextChapter({
        ...steps,
        open: () => openChapter(target),
        onMarkFailed: () => toast.error(t('reader.endCard.markFailed')),
      })
    } finally {
      openingNext.value = false
    }
  }

  async function markChapterRead() {
    if (markingRead.value || markedRead.value) return
    markingRead.value = true
    try {
      await finishChapter(steps)
    } catch {
      toast.error(t('reader.endCard.markFailed'))
    } finally {
      markingRead.value = false
    }
  }

  const card = reactive({ nextBook, caughtUpSince, markedRead, peek, markingRead, openingNext })

  return { card, visible, available, unreadAfter, request, dismiss, onRelocate, openNext, markChapterRead }
}

export type EndCard = ReturnType<typeof useEndCard>
