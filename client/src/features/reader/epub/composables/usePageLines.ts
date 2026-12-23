import { computed, watch, type ComputedRef, type Ref } from 'vue'
import type { BookDetail, EpubFooterRightItem } from '@bookorbit/types'
import { useReadingPace } from '../../shared/composables/useReadingPace'
import type { useReaderProgress } from '../../shared/composables/useReaderProgress'
import { joinFoot } from '../../shared/lib/running-text'
import type { ThemeMode } from '../constants/themes'
import { readerChromeThemeStyle } from './readerPageContext'
import type { FoliateRenderer } from './useFoliate'
import type { ReaderState } from './useReaderState'
import { useRunningText } from './useRunningText'

interface PageLinesSources {
  state: ComputedRef<ReaderState>
  mode: ComputedRef<ThemeMode>
  book: Readonly<Ref<BookDetail | null>>
  progress: ReturnType<typeof useReaderProgress>
  unreadAfter: Ref<number | null>
  isFixedLayout: () => boolean
  getRenderer: () => FoliateRenderer | null
  setFooterRight: (item: EpubFooterRightItem) => void
}

/** The lines above and below the page, and the room they and the safe areas take. */
export function usePageLines({ state, mode, book, progress, unreadAfter, isFixedLayout, getRenderer, setFooterRight }: PageLinesSources) {
  const pace = useReadingPace()
  const { text, toolbarTitle, render, nextFooterRight } = useRunningText({
    state,
    mode,
    book,
    chapterLabel: progress.chapterTitle,
    page: progress.sectionPage,
    pages: progress.sectionPages,
    chapterFraction: progress.sectionFraction,
    bookFraction: progress.fraction,
    minutesLeftInChapter: computed(() => (progress.sectionFraction.value !== null ? pace.minutesAtPace(progress.timeSection.value) : null)),
    unreadAfter,
    onFootTap: cycleFooterMode,
  })

  const footSummary = computed(() => joinFoot(text.value))
  const isScrolledText = computed(() => state.value.flow === 'scrolled' && !isFixedLayout())
  const bottomPadding = computed(() => {
    if (isScrolledText.value && state.value.informationDisplay === 'full' && footSummary.value) {
      return 'pb-[calc(env(safe-area-inset-bottom)+1.75rem)]'
    }
    if (state.value.informationDisplay === 'progress' || (isScrolledText.value && state.value.informationDisplay === 'full')) {
      return 'pb-[calc(env(safe-area-inset-bottom)+0.125rem)]'
    }
    return 'pb-[env(safe-area-inset-bottom)]'
  })
  const chromeStyle = computed(() => readerChromeThemeStyle(mode.value))

  function cycleFooterMode() {
    setFooterRight(nextFooterRight())
  }

  /** Call on every relocate. `atOwnPace` is false while a voice turns the pages or nothing is tracked. */
  function updatePageLines(atOwnPace: boolean) {
    if (atOwnPace) pace.record(progress.timeTotal.value)
    render(getRenderer())
  }

  watch([text, mode, () => state.value.fontSize], () => render(getRenderer()))

  return { toolbarTitle, footSummary, isScrolledText, bottomPadding, chromeStyle, cycleFooterMode, updatePageLines }
}
