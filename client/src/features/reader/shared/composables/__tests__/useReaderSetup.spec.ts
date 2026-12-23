import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, h, ref } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useReaderSetup } from '../useReaderSetup'

vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))

type Setup = ReturnType<typeof useReaderSetup>

function start(openBook: (setup: Setup, isRetry: boolean) => Promise<void>) {
  const bookLoading = ref(false)
  const bookError = ref<string | null>(null)
  const flushProgress = vi.fn<() => Promise<void>>(() => Promise.resolve())
  let setup!: Setup
  mount(
    defineComponent({
      setup() {
        setup = useReaderSetup({ bookLoading, bookError, flushProgress }, (isRetry) => openBook(setup, isRetry))
        return () => h('div')
      },
    }),
  )
  return { setup, bookLoading, bookError, flushProgress }
}

beforeEach(() => vi.spyOn(console, 'error').mockImplementation(() => {}))
afterEach(() => vi.restoreAllMocks())

describe('useReaderSetup', () => {
  it('stops loading as soon as the book is open, before the rest of the setup ends', async () => {
    let finish!: () => void
    let opened: boolean | undefined
    const { setup } = start(async (current) => {
      opened = current.showOpenedBook()
      await new Promise<void>((resolve) => {
        finish = resolve
      })
    })

    expect(opened).toBe(true)
    expect(setup.readerLoading.value).toBe(false)
    finish()
    await flushPromises()
    expect(setup.readerError.value).toBeNull()
  })

  it('shows a failure before the book is open, and clears it on a retry that works', async () => {
    const runs: boolean[] = []
    const { setup, flushProgress } = start(async (current, isRetry) => {
      runs.push(isRetry)
      if (!isRetry) throw new Error('no fonts')
      current.showOpenedBook()
    })
    await flushPromises()
    expect(setup.readerError.value).toBe('no fonts')
    expect(setup.readerLoading.value).toBe(false)

    await setup.retry()

    expect(flushProgress).toHaveBeenCalledOnce()
    expect(runs).toEqual([false, true])
    expect(setup.readerError.value).toBeNull()
  })

  it('does not cover an open book with a later failure', async () => {
    const { setup } = start(async (current) => {
      current.showOpenedBook()
      throw new Error('no bookmarks')
    })
    await flushPromises()

    expect(setup.readerError.value).toBeNull()
  })

  it('stops the setup and shows the reason when the book fails to open', async () => {
    let opened: boolean | undefined
    const { setup, bookError } = start(async (current) => {
      // The first run starts inside start(), before bookError is assigned here.
      await Promise.resolve()
      bookError.value = 'bad file'
      opened = current.showOpenedBook()
    })
    await flushPromises()

    expect(opened).toBe(false)
    expect(setup.readerError.value).toBe('bad file')
    expect(console.error).not.toHaveBeenCalled()
  })
})
