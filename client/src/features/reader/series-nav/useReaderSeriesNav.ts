import { computed, type Ref } from 'vue'
import { useRouter } from 'vue-router'
import type { BookDetail } from '@bookorbit/types'
import type { TocItem } from '../epub/composables/useToc'
import { primarySeriesId, useReaderBack } from '../shared/composables/useReaderBack'
import { chapterPanelSeriesId, readerRouteForChapter, type SeriesChapterTarget } from './series-chapter-panel'
import { sidebarHandedOffPinned, sidebarHandoffState } from './sidebar-handoff'

interface ReaderSeriesNavSources {
  bookId: number
  book: Readonly<Ref<BookDetail | null>>
  chapters: Ref<TocItem[]>
  showSidebar: Ref<boolean>
  isSidebarPinned: Ref<boolean>
  setSidebarPinned: (pinned: boolean) => void
  isLoading: () => boolean
  /** Tells the reader why when it refuses. */
  canNavigate: () => boolean
}

/** Moving between a series' chapters and back out of the reader. */
export function useReaderSeriesNav(sources: ReaderSeriesNavSources) {
  const { bookId, book, showSidebar, isSidebarPinned } = sources
  const router = useRouter()
  const { goBack, handoffState } = useReaderBack(bookId, () => book.value)

  if (sidebarHandedOffPinned()) {
    sources.setSidebarPinned(true)
    showSidebar.value = true
  }

  const panelSeriesId = computed(() => (sources.isLoading() ? null : chapterPanelSeriesId(sources.chapters.value, primarySeriesId(book.value))))

  function openChapter(target: SeriesChapterTarget) {
    return router.replace(readerRouteForChapter(target, { ...handoffState(), ...sidebarHandoffState(showSidebar.value, isSidebarPinned.value) }))
  }

  function openChapterFromPanel(target: SeriesChapterTarget) {
    if (!sources.canNavigate()) return
    void openChapter(target)
  }

  return { goBack, panelSeriesId, openChapter, openChapterFromPanel }
}
