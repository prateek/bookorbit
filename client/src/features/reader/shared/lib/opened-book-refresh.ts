import type { Ref } from 'vue'
import { trackOpenedBook } from '@/features/offline/offline-session'

export const BOOK_REFRESH_WAIT_MS = 4_000

interface DrawableMark {
  cfi: string | null
  color: string
  style: string
}

interface LateMarks<T extends DrawableMark> {
  annotations: Readonly<Ref<readonly T[]>>
  load: () => Promise<unknown>
  add: (marks: { cfi: string; color: T['color']; style: T['style'] }[]) => void
}

/**
 * Brings a book's highlights and bookmarks up to date from the server before they are drawn, but only
 * for a moment: a server that is slow to fail must not hold back a readable book. Whatever arrives
 * later is drawn by `drawLate`, called once the marks known so far are on the page.
 */
export async function refreshOpenedBook(bookId: number, fileId: number, tracking: boolean) {
  const refreshed = tracking ? trackOpenedBook(bookId, fileId) : Promise.resolve()
  const inTime = await Promise.race([
    refreshed.then(() => true),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), BOOK_REFRESH_WAIT_MS)),
  ])

  function drawLate<T extends DrawableMark>({ annotations, load, add }: LateMarks<T>) {
    if (inTime) return
    const drawn = new Set(annotations.value.map((mark) => mark.cfi))
    void refreshed.then(async () => {
      await load()
      const late = annotations.value.flatMap(({ cfi, color, style }) => (cfi != null && !drawn.has(cfi) ? [{ cfi, color, style }] : []))
      if (late.length > 0) add(late)
    })
  }

  return { drawLate }
}
