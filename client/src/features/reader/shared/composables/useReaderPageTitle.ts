import { computed, type Ref } from 'vue'
import type { BookDetail } from '@bookorbit/types'
import { useI18n } from 'vue-i18n'
import { usePageTitle } from '@/composables/usePageTitle'
import { useBookDetail } from '@/features/book/composables/useBookDetail'
import { getBookSnapshot } from '@/features/offline/offline-session'

/**
 * Sets the tab title from the book, and hands the reader the record it fetched for that, or the one
 * saved with a download when the server cannot answer.
 */
export function useReaderPageTitle(bookId: number): Readonly<Ref<BookDetail | null>> {
  const { t } = useI18n()
  const { detail, error, fetch } = useBookDetail()
  const pageTitle = computed(() => {
    const title = detail.value?.title?.trim()
    const fallback = Number.isFinite(bookId) ? t('views.bookDetail.titleWithId', { id: bookId }) : t('views.bookDetail.title')
    return title || fallback
  })

  async function load() {
    await fetch(bookId)
    if (!error.value || detail.value) return
    const snapshot = await getBookSnapshot(bookId).catch(() => null)
    if (snapshot) detail.value ??= snapshot.detail as BookDetail
  }

  usePageTitle(pageTitle)
  if (Number.isFinite(bookId)) void load()
  return detail
}
