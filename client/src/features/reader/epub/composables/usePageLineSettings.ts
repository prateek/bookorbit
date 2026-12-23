import { ref, type Ref } from 'vue'
import type { EpubReaderSettings } from '@bookorbit/types'
import { usePhoneSideMarginRefresh } from '../../layout/usePhoneSideMargin'
import type { ReaderSettingsScope } from '../../shared/composables/useReaderSettings'
import type { FoliateRenderer } from './useFoliate'
import { RUNNING_TEXT_SETTING_KEYS, type ReaderState, type useReaderState } from './useReaderState'

type Setters = Record<string, (v: unknown) => void>

/** True when a change touches the book's own look rather than only the lines and margins around it. */
export function restylesBook(partial: Partial<ReaderState>): boolean {
  return Object.keys(partial).some((key) => !RUNNING_TEXT_SETTING_KEYS.has(key as keyof ReaderState))
}

/** Sets fields without touching the renderer or what is saved. */
export function setStateFields(setters: Setters, partial: Partial<ReaderState>) {
  for (const [key, value] of Object.entries(partial)) setters[key]?.(value)
}

interface PageLineSettingsSources {
  readerState: ReturnType<typeof useReaderState>
  getRenderer: () => FoliateRenderer | null
  isFixedLayout: Ref<boolean>
}

/** The settings for what surrounds the page, which apply whether or not the reader's styles override the book's. */
export function usePageLineSettings({ readerState, getRenderer, isFixedLayout }: PageLineSettingsSources) {
  // In-reader changes become the account default so they carry to the next chapter file; the
  // settings panel can narrow them to this book only.
  const settingsScope = ref<ReaderSettingsScope>('all')

  const pageLineSetters: Setters = {
    verticalMargin: (v) => readerState.setVerticalMargin(v as number),
    informationDisplay: (v) => readerState.setInformationDisplay(v as NonNullable<EpubReaderSettings['informationDisplay']>),
    runningHead: (v) => readerState.setRunningHead(v as ReaderState['runningHead']),
    footerLeft: (v) => readerState.setFooterLeft(v as ReaderState['footerLeft']),
    footerRight: (v) => readerState.setFooterRight(v as ReaderState['footerRight']),
  }

  function seedPageLines(effective: EpubReaderSettings) {
    if (effective.runningHead) readerState.setRunningHead(effective.runningHead)
    if (effective.footerLeft) readerState.setFooterLeft(effective.footerLeft)
    if (effective.footerRight) readerState.setFooterRight(effective.footerRight)
    readerState.setInformationDisplay(effective.informationDisplay ?? 'full')
    readerState.setVerticalMargin(effective.verticalMargin ?? 24)
    readerState.setGap(effective.gap)
    readerState.setFlow(effective.flow)
    // Without the override, a book with no per-book changes renders its own styles, so a change saved
    // only as the default would not show up here: keep changes scoped to this book instead.
    if (!effective.overrideBookFormatting) settingsScope.value = 'book'
  }

  function applyLayout(renderer = getRenderer()) {
    if (renderer) readerState.applyLayoutToRenderer(renderer, isFixedLayout.value ? { flow: 'paginated' } : undefined)
  }

  usePhoneSideMarginRefresh(
    () => readerState.state.value.gap,
    () => applyLayout(),
  )

  function setSettingsScope(scope: ReaderSettingsScope) {
    settingsScope.value = scope
  }

  return { settingsScope, setSettingsScope, pageLineSetters, seedPageLines, applyLayout }
}
