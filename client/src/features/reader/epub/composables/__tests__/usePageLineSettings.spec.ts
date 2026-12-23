import { effectScope, ref } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { EpubReaderSettings } from '@bookorbit/types'
import type { FoliateRenderer } from '../useFoliate'
import { restylesBook, setStateFields, usePageLineSettings } from '../usePageLineSettings'
import { useReaderState } from '../useReaderState'

const effective = {
  gap: 0.08,
  flow: 'scrolled',
  verticalMargin: 40,
  informationDisplay: 'progress',
  runningHead: 'none',
  footerLeft: 'none',
  footerRight: 'none',
  overrideBookFormatting: true,
} as unknown as EpubReaderSettings

let scope = effectScope()
afterEach(() => {
  scope.stop()
  scope = effectScope()
})

function setup(fixedLayout = false) {
  const readerState = useReaderState()
  const applyLayoutToRenderer = vi.spyOn(readerState, 'applyLayoutToRenderer').mockImplementation(() => {})
  const renderer = {} as FoliateRenderer
  const getRenderer = vi.fn<() => FoliateRenderer | null>(() => renderer)
  const lines = scope.run(() => usePageLineSettings({ readerState, getRenderer, isFixedLayout: ref(fixedLayout) }))!
  return { readerState, renderer, getRenderer, applyLayoutToRenderer, lines }
}

describe('restylesBook', () => {
  it('is false for changes to the lines, margins and flow only', () => {
    expect(restylesBook({ footerRight: 'none', gap: 0.05, flow: 'scrolled' } as never)).toBe(false)
    expect(restylesBook({})).toBe(false)
  })

  it('is true as soon as one change touches the text', () => {
    expect(restylesBook({ gap: 0.05, fontSize: 20 })).toBe(true)
  })
})

describe('usePageLineSettings', () => {
  it('seeds the lines and keeps changes account-wide when the reader styles the book', () => {
    const { lines, readerState } = setup()

    lines.seedPageLines(effective)

    expect(readerState.state.value).toMatchObject({ gap: 0.08, flow: 'scrolled', verticalMargin: 40, informationDisplay: 'progress' })
    expect(lines.settingsScope.value).toBe('all')
  })

  it("keeps changes to this book when the book's own formatting shows", () => {
    const { lines } = setup()

    lines.seedPageLines({ ...effective, overrideBookFormatting: false })

    expect(lines.settingsScope.value).toBe('book')
  })

  it('falls back to the full lines and the default margin for settings saved before they existed', () => {
    const { lines, readerState } = setup()

    lines.seedPageLines({ ...effective, informationDisplay: undefined, verticalMargin: undefined } as unknown as EpubReaderSettings)

    expect(readerState.state.value).toMatchObject({ informationDisplay: 'full', verticalMargin: 24 })
  })

  it('sets fields without touching the renderer', () => {
    const { lines, readerState, applyLayoutToRenderer } = setup()

    setStateFields(lines.pageLineSetters, { verticalMargin: 12, informationDisplay: 'none', fontSize: 99 } as never)

    expect(readerState.state.value).toMatchObject({ verticalMargin: 12, informationDisplay: 'none' })
    expect(readerState.state.value.fontSize).not.toBe(99)
    expect(applyLayoutToRenderer).not.toHaveBeenCalled()
  })

  it('lays out the open book, paginated when its layout is fixed, and waits when there is none', () => {
    const flowing = setup()
    flowing.lines.applyLayout()
    expect(flowing.applyLayoutToRenderer).toHaveBeenCalledWith(flowing.renderer, undefined)

    const fixed = setup(true)
    fixed.lines.applyLayout()
    expect(fixed.applyLayoutToRenderer).toHaveBeenCalledWith(fixed.renderer, { flow: 'paginated' })

    const closed = setup()
    closed.getRenderer.mockReturnValue(null)
    closed.lines.applyLayout()
    expect(closed.applyLayoutToRenderer).not.toHaveBeenCalled()
  })
})
