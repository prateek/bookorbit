import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ref, toValue, type MaybeRefOrGetter, type Ref } from 'vue'
import type { BookDetail } from '@bookorbit/types'

const mocks = vi.hoisted(() => ({
  detail: null as unknown as Ref<BookDetail | null>,
  error: null as unknown as Ref<string | null>,
  getBookSnapshot: vi.fn<(bookId: number) => Promise<{ detail: unknown } | null>>(),
  fetchBook: vi.fn<(bookId: number) => Promise<void>>(),
  pageTitle: null as MaybeRefOrGetter<string | null | undefined> | null,
}))

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string, params?: Record<string, unknown>) => {
      if (key === 'views.bookDetail.titleWithId') return `Book #${String(params?.id)}`
      if (key === 'views.bookDetail.title') return 'Book'
      return key
    },
  }),
}))

vi.mock('@/features/book/composables/useBookDetail', () => ({
  useBookDetail: () => ({ detail: mocks.detail, error: mocks.error, fetch: mocks.fetchBook }),
}))

vi.mock('@/features/offline/offline-session', () => ({ getBookSnapshot: mocks.getBookSnapshot }))

vi.mock('@/composables/usePageTitle', () => ({
  usePageTitle: (title: MaybeRefOrGetter<string | null | undefined>) => {
    mocks.pageTitle = title
  },
}))

const { useReaderPageTitle } = await import('../useReaderPageTitle')

describe('useReaderPageTitle', () => {
  beforeEach(() => {
    mocks.detail = ref<BookDetail | null>(null)
    mocks.error = ref<string | null>(null)
    mocks.fetchBook.mockReset().mockResolvedValue()
    mocks.getBookSnapshot.mockReset().mockResolvedValue(null)
    mocks.pageTitle = null
  })

  it('loads the requested book and uses its title when available', () => {
    useReaderPageTitle(42)

    expect(mocks.fetchBook).toHaveBeenCalledExactlyOnceWith(42)
    expect(toValue(mocks.pageTitle)).toBe('Book #42')

    mocks.detail.value = { id: 42, title: '  The Left Hand of Darkness  ' } as BookDetail

    expect(toValue(mocks.pageTitle)).toBe('The Left Hand of Darkness')
  })

  it('keeps the localized ID fallback when the book title is blank', () => {
    mocks.detail.value = { id: 42, title: '   ' } as BookDetail

    useReaderPageTitle(42)

    expect(toValue(mocks.pageTitle)).toBe('Book #42')
  })

  it('falls back to the copy saved with a download when the server cannot answer', async () => {
    mocks.fetchBook.mockImplementation(async () => {
      mocks.error.value = 'Failed to fetch'
    })
    mocks.getBookSnapshot.mockResolvedValue({ detail: { id: 42, title: 'Downloaded' } })

    const detail = useReaderPageTitle(42)

    await vi.waitFor(() => expect(detail.value?.title).toBe('Downloaded'))
  })

  it('does not look for a saved copy when the server answered', async () => {
    useReaderPageTitle(42)
    await Promise.resolve()
    await Promise.resolve()

    expect(mocks.getBookSnapshot).not.toHaveBeenCalled()
  })

  it('reports the record once it is known, or null when neither the server nor a download has it', async () => {
    const onSettled = vi.fn<(book: BookDetail | null) => void>()
    mocks.fetchBook.mockImplementationOnce(async () => {
      mocks.detail.value = { id: 42, title: 'Served' } as BookDetail
    })
    useReaderPageTitle(42, onSettled)
    expect(onSettled).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(onSettled).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ title: 'Served' })))

    onSettled.mockClear()
    mocks.detail.value = null
    mocks.error.value = 'Failed to fetch'
    useReaderPageTitle(42, onSettled)
    await vi.waitFor(() => expect(onSettled).toHaveBeenCalledExactlyOnceWith(null))
  })

  it('uses the generic book fallback when the route ID is invalid', () => {
    useReaderPageTitle(Number.NaN)

    expect(toValue(mocks.pageTitle)).toBe('Book')
    expect(mocks.fetchBook).not.toHaveBeenCalled()
  })
})
