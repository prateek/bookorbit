import { flushPromises } from '@vue/test-utils'
import { ref } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { trackOpenedBook } from '@/features/offline/offline-session'
import { BOOK_REFRESH_WAIT_MS, refreshOpenedBook } from '../opened-book-refresh'

vi.mock('@/features/offline/offline-session', () => ({ trackOpenedBook: vi.fn<() => Promise<void>>() }))

const mark = (cfi: string | null) => ({ cfi, color: 'yellow', style: 'highlight' })
const track = vi.mocked(trackOpenedBook)

function page(known: ReturnType<typeof mark>[], afterLoad: ReturnType<typeof mark>[]) {
  const annotations = ref(known)
  const load = vi.fn<() => Promise<void>>(async () => {
    annotations.value = afterLoad
  })
  return { annotations, load, add: vi.fn<(marks: object[]) => void>() }
}

beforeEach(() => {
  vi.useFakeTimers()
  track.mockReset()
})
afterEach(() => vi.useRealTimers())

describe('refreshOpenedBook', () => {
  it('draws nothing late when the server answers in time', async () => {
    track.mockResolvedValue(undefined)
    const { drawLate } = await refreshOpenedBook(1, 10, true)
    const marks = page([mark('a')], [mark('a'), mark('b')])

    drawLate(marks)
    await flushPromises()

    expect(marks.load).not.toHaveBeenCalled()
  })

  it('stops waiting for a slow server, then draws only what was not on the page', async () => {
    let answer!: () => void
    track.mockReturnValue(new Promise<void>((resolve) => (answer = resolve)) as never)
    const opening = refreshOpenedBook(1, 10, true)
    await vi.advanceTimersByTimeAsync(BOOK_REFRESH_WAIT_MS)
    const { drawLate } = await opening
    const marks = page([mark('a')], [mark('a'), mark('b'), mark(null)])

    drawLate(marks)
    expect(marks.add).not.toHaveBeenCalled()
    answer()
    await vi.advanceTimersByTimeAsync(0)

    expect(marks.add).toHaveBeenCalledExactlyOnceWith([mark('b')])
  })

  it('asks the server nothing when reading is not tracked', async () => {
    await refreshOpenedBook(1, 10, false)

    expect(track).not.toHaveBeenCalled()
  })
})
