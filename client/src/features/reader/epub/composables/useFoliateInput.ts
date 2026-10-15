const LEFT_ZONE = 0.3
const RIGHT_ZONE = 0.7
const DOUBLE_CLICK_MS = 300
const ANNOTATION_CLICK_SUPPRESSION_MS = DOUBLE_CLICK_MS + 100
// A touch tap waits only long enough for the synthesized click to reach the annotation
// hit test, which suppresses the tap when it lands on a highlight.
const TOUCH_TAP_SETTLE_MS = 50
const SWIPE_THRESHOLD = 50
const TAP_MOVEMENT_THRESHOLD = 10

interface FoliateInputView {
  prev?: () => void
  next?: () => void
  goLeft?: () => void
  goRight?: () => void
  getBoundingClientRect?: () => DOMRect
  renderer?: {
    getAttribute?: (name: string) => string | null
    atEnd?: boolean
    viewSize?: number
    end?: number
  }
}

export function useFoliateInput(
  getView: () => unknown,
  onMiddleTap: (() => void) | undefined,
  handleSelectionEnd: (doc: Document) => void,
  handleSelectionChange: (doc: Document) => void,
  canNavigate: (() => boolean) | undefined = undefined,
  handleSelectionInteractionStart: ((doc: Document) => void) | undefined = undefined,
  handleSelectionInteractionEnd: ((doc: Document) => void) | undefined = undefined,
) {
  const clickedDocs = new WeakSet<Document>()

  let lastClickTime = 0
  let lastClickZone: 'left' | 'middle' | 'right' | null = null
  let isNavigating = false
  let suppressClickNavigationUntil = 0
  let touchStartX = 0
  let touchStartY = 0
  let touchStartScreenX = 0
  let touchStartScreenY = 0
  let touchStartTime = 0
  let touchStartedAtScrolledEnd = false
  let lastTouchTime = 0
  let isTextSelectionInProgress = false
  let longHoldTimeout: ReturnType<typeof setTimeout> | null = null

  function getViewEl() {
    return getView() as FoliateInputView | null
  }

  function isScrolledFlow() {
    return getViewEl()?.renderer?.getAttribute?.('flow') === 'scrolled'
  }

  function navigateLeft() {
    const view = getViewEl()
    if (view?.goLeft) view.goLeft()
    else view?.prev?.()
  }

  function navigateRight() {
    const view = getViewEl()
    if (view?.goRight) view.goRight()
    else view?.next?.()
  }

  function navigatePrev() {
    getViewEl()?.prev?.()
  }

  function navigateNext() {
    getViewEl()?.next?.()
  }

  // Same 2px slack the paginator's own scrolled-flow turn uses for the bottom.
  function isAtScrolledEnd() {
    if (!isScrolledFlow()) return false
    try {
      const renderer = getViewEl()?.renderer
      if (renderer?.atEnd !== true || typeof renderer.viewSize !== 'number' || typeof renderer.end !== 'number') return false
      return renderer.viewSize - renderer.end <= 2
    } catch {
      return false
    }
  }

  // Scrolled flow has no page-turn gesture on touch, so a pull up from the very bottom of the
  // book is the turn past its end.
  function pullPastScrolledEnd() {
    if (!canProceedNavigation()) return
    navigateNext()
  }

  function suppressNextTapNavigation() {
    suppressClickNavigationUntil = Date.now() + ANNOTATION_CLICK_SUPPRESSION_MS
    lastClickTime = 0
    lastClickZone = null
  }

  function isTapNavigationSuppressed() {
    return Date.now() < suppressClickNavigationUntil
  }

  function canProceedNavigation(): boolean {
    return canNavigate ? canNavigate() : true
  }

  // Foliate follows these links from its own click handler, so the same tap must not also turn
  // the page or toggle the reader chrome. The selector matches the one Foliate follows.
  function isOnFollowedLink(target: EventTarget | null): boolean {
    const el = target as Element | null
    return typeof el?.closest === 'function' && el.closest('a[href]') !== null
  }

  function handleTouchStart(e: TouchEvent, doc: Document) {
    if (e.touches.length !== 1) {
      touchStartedAtScrolledEnd = false
      return
    }
    handleSelectionInteractionStart?.(doc)
    const touch = e.touches[0]!
    touchStartX = touch.clientX
    touchStartY = touch.clientY
    touchStartScreenX = touch.screenX
    touchStartScreenY = touch.screenY
    touchStartTime = Date.now()
    touchStartedAtScrolledEnd = isAtScrolledEnd()
    isTextSelectionInProgress = false
    if (longHoldTimeout) clearTimeout(longHoldTimeout)
    longHoldTimeout = setTimeout(() => {
      longHoldTimeout = null
    }, 500)
  }

  function handleTouchMove(e: TouchEvent, doc: Document) {
    if (e.touches.length !== 1) {
      touchStartedAtScrolledEnd = false
      return
    }
    const touch = e.touches[0]!
    const deltaX = Math.abs(touch.clientX - touchStartX)
    const deltaY = Math.abs(touch.clientY - touchStartY)
    const selection = doc.defaultView?.getSelection()
    if (selection && !selection.isCollapsed && selection.rangeCount > 0) {
      isTextSelectionInProgress = true
      return
    }
    if (deltaX > 10 && deltaX > deltaY && !isTextSelectionInProgress) return
  }

  function handleTouchEnd(e: TouchEvent, doc: Document, cancelled = false) {
    const touchEndTime = Date.now()
    const touchDuration = touchEndTime - touchStartTime
    lastTouchTime = touchEndTime
    handleSelectionInteractionEnd?.(doc)

    const selection = doc.defaultView?.getSelection()
    const hasSelection = selection && !selection.isCollapsed && selection.rangeCount > 0

    if (hasSelection) {
      isTextSelectionInProgress = false
      if (!handleSelectionInteractionEnd) setTimeout(() => handleSelectionEnd(doc), 50)
      return
    }

    if (!cancelled && !isTextSelectionInProgress && e.changedTouches.length === 1) {
      const touch = e.changedTouches[0]!
      const deltaX = touch.clientX - touchStartX
      const deltaY = Math.abs(touch.clientY - touchStartY)

      if (Math.abs(deltaX) >= SWIPE_THRESHOLD && Math.abs(deltaX) > deltaY) {
        // Scrolled flow scrolls the iframe along with its container, so the content stays
        // under the finger and deltaY collapses to roughly zero. Any sideways drift while
        // scrolling would then read as a swipe and turn the page.
        if (isScrolledFlow()) return
        turnPage(deltaX < 0 ? 'right' : 'left')
        return
      }

      // Client coordinates move with the scrolling container, so only screen coordinates
      // separate a stationary tap from a flick that scrolled the page under the finger.
      const screenDeltaX = Math.abs(touch.screenX - touchStartScreenX)
      const screenDeltaY = Math.abs(touch.screenY - touchStartScreenY)

      const pulledUp = touchStartScreenY - touch.screenY
      if (touchStartedAtScrolledEnd && e.touches.length === 0 && pulledUp >= SWIPE_THRESHOLD && pulledUp > screenDeltaX) {
        pullPastScrolledEnd()
        return
      }

      if (touchDuration < 500 && screenDeltaX < TAP_MOVEMENT_THRESHOLD && screenDeltaY < TAP_MOVEMENT_THRESHOLD && !isOnFollowedLink(e.target)) {
        const iframe = doc.defaultView?.frameElement as HTMLIFrameElement | null
        if (!iframe) return
        const iframeRect = iframe.getBoundingClientRect()
        const viewportX = iframeRect.left + touch.clientX
        window.postMessage(
          {
            type: 'foliate-click',
            clientX: viewportX,
            clientY: iframeRect.top + touch.clientY,
            iframeLeft: iframeRect.left,
            iframeWidth: iframeRect.width,
            eventClientX: touch.clientX,
            pointerType: 'touch',
          },
          window.location.origin,
        )
      }
    }

    isTextSelectionInProgress = false
  }

  function attachIframeClicks(doc: Document) {
    if (clickedDocs.has(doc)) return
    clickedDocs.add(doc)

    // Keep keyboard navigation active when focus moves into the EPUB iframe.
    doc.addEventListener('keydown', handleKeydown)

    doc.addEventListener(
      'mousedown',
      () => {
        handleSelectionInteractionStart?.(doc)
        if (longHoldTimeout) clearTimeout(longHoldTimeout)
        longHoldTimeout = setTimeout(() => {
          longHoldTimeout = null
        }, 500)
      },
      true,
    )

    doc.addEventListener('mouseup', () => {
      if (handleSelectionInteractionEnd) handleSelectionInteractionEnd(doc)
      else handleSelectionEnd(doc)
    })

    doc.addEventListener(
      'click',
      (e: MouseEvent) => {
        if (Date.now() - lastTouchTime < 500) return
        if (!longHoldTimeout) return
        if (isOnFollowedLink(e.target)) return
        const iframe = doc.defaultView?.frameElement as HTMLIFrameElement | null
        if (!iframe) return
        const rect = iframe.getBoundingClientRect()
        const viewportX = rect.left + e.clientX
        const viewportY = rect.top + e.clientY
        window.postMessage(
          {
            type: 'foliate-click',
            clientX: viewportX,
            clientY: viewportY,
            iframeLeft: rect.left,
            iframeWidth: rect.width,
            eventClientX: e.clientX,
          },
          window.location.origin,
        )
      },
      true,
    )

    doc.addEventListener('touchstart', (e: TouchEvent) => handleTouchStart(e, doc), { passive: true })
    doc.addEventListener('touchmove', (e: TouchEvent) => handleTouchMove(e, doc), { passive: true })
    doc.addEventListener('touchend', (e: TouchEvent) => handleTouchEnd(e, doc), { passive: true })
    doc.addEventListener('touchcancel', (e: TouchEvent) => handleTouchEnd(e, doc, true), { passive: true })

    doc.addEventListener('selectionchange', () => handleSelectionChange(doc))
  }

  function isTouchDevice() {
    return 'ontouchstart' in window || navigator.maxTouchPoints > 0
  }

  function turnPage(zone: 'left' | 'right') {
    if (isNavigating) return
    if (!canProceedNavigation()) return
    isNavigating = true
    if (zone === 'left') navigateLeft()
    else navigateRight()
    setTimeout(() => (isNavigating = false), 300)
  }

  function handleTouchTap(zone: 'left' | 'middle' | 'right') {
    setTimeout(() => {
      if (isTapNavigationSuppressed()) return
      // Scrolled flow keeps the whole page as a controls toggle so a tap never jumps the text.
      if (zone === 'middle' || isScrolledFlow()) {
        onMiddleTap?.()
        return
      }
      turnPage(zone)
    }, TOUCH_TAP_SETTLE_MS)
  }

  function handleWindowMessage(e: MessageEvent) {
    if (e.origin !== window.location.origin) return
    if (e.data?.type !== 'foliate-click') return
    if (isTapNavigationSuppressed()) return
    const view = getViewEl()
    if (!view) return

    const now = Date.now()
    const timeSinceLastClick = now - lastClickTime

    const viewRect = view.getBoundingClientRect?.()
    if (!viewRect) return

    const x = e.data.clientX - viewRect.left
    const width = viewRect.width

    const leftThreshold = width * LEFT_ZONE
    const rightThreshold = width * RIGHT_ZONE

    let currentZone: 'left' | 'middle' | 'right'
    if (x < leftThreshold) currentZone = 'left'
    else if (x > rightThreshold) currentZone = 'right'
    else currentZone = 'middle'

    // Double taps carry no meaning on touch, so taps act at once instead of waiting one out.
    // A mouse on a touch-capable laptop still takes the path below, so a double-click that
    // selects a word never turns the page.
    if (e.data.pointerType === 'touch') {
      lastClickTime = 0
      lastClickZone = null
      handleTouchTap(currentZone)
      return
    }

    if (timeSinceLastClick < DOUBLE_CLICK_MS && lastClickZone === currentZone) {
      lastClickTime = now
      lastClickZone = currentZone
      return
    }

    lastClickTime = now
    lastClickZone = currentZone

    setTimeout(() => {
      if (isTapNavigationSuppressed()) return
      if (Date.now() - lastClickTime < DOUBLE_CLICK_MS) return
      if (isNavigating) return

      const y = e.data.clientY
      const height = window.innerHeight

      if (y < 64 || y > height - 64) {
        onMiddleTap?.()
      } else if (currentZone === 'left' || currentZone === 'right') {
        turnPage(currentZone)
      } else if (isTouchDevice()) {
        // Without touch the middle zone is deliberately inert; on a touch-capable device a
        // mouse click there still toggles, matching what a tap does.
        onMiddleTap?.()
      }
    }, DOUBLE_CLICK_MS)
  }

  function isInteractive(el: HTMLElement | null): boolean {
    if (!el) return false
    if (typeof el.closest === 'function') {
      if (el.closest('[role="menu"]') || el.closest('[role="dialog"]') || el.closest('.bg-card')) {
        return true
      }
    }
    let current: HTMLElement | null = el
    while (current && current !== document.body) {
      const tagName = typeof current.tagName === 'string' ? current.tagName.toLowerCase() : ''
      if (tagName === 'button' || tagName === 'input' || tagName === 'select' || tagName === 'a' || tagName === 'textarea') {
        return true
      }
      if (typeof current.getAttribute === 'function') {
        const role = current.getAttribute('role')
        if (role === 'button' || role === 'link' || role === 'checkbox' || role === 'switch') {
          return true
        }
      }
      if (current.classList && typeof current.classList.contains === 'function') {
        if (current.classList.contains('cursor-pointer')) {
          return true
        }
      }
      current = current.parentElement
    }
    return false
  }

  function handleParentClick(e: MouseEvent) {
    if (Date.now() - lastTouchTime < 500) return
    const view = getViewEl() as unknown as HTMLElement | null
    if (!view) return

    const target = e.target as HTMLElement | null
    if (!target) return

    const isInsideView = target === view || (view.contains && typeof view.contains === 'function' && view.contains(target))
    const headerEl = document.querySelector('header')
    const footerEl = document.querySelector('footer')
    const isInsideHeader = headerEl && typeof headerEl.contains === 'function' && headerEl.contains(target)
    const isInsideFooter = footerEl && typeof footerEl.contains === 'function' && footerEl.contains(target)

    if (!isInsideView && !isInsideHeader && !isInsideFooter) return
    if (isInteractive(target)) return

    if (!isTouchDevice()) {
      const y = e.clientY
      const height = window.innerHeight
      if (y < 64 || y > height - 64) {
        onMiddleTap?.()
      }
    }
  }

  function handleKeydown(e: KeyboardEvent) {
    const target = (e.composedPath?.()[0] || e.target) as HTMLElement | null
    if (target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA' || target?.isContentEditable) return
    const view = getViewEl()
    if (!view) return
    if (e.key === 'ArrowLeft') {
      e.preventDefault()
      if (!canProceedNavigation()) return
      navigateLeft()
    } else if (e.key === 'ArrowRight') {
      e.preventDefault()
      if (!canProceedNavigation()) return
      navigateRight()
    } else if (e.key === 'PageUp') {
      e.preventDefault()
      if (!canProceedNavigation()) return
      navigatePrev()
    } else if (e.key === 'PageDown') {
      e.preventDefault()
      if (!canProceedNavigation()) return
      navigateNext()
    } else if (e.key === ' ' && e.shiftKey) {
      e.preventDefault()
      if (!canProceedNavigation()) return
      navigatePrev()
    } else if (e.key === ' ') {
      e.preventDefault()
      if (!canProceedNavigation()) return
      navigateNext()
    }
  }

  window.addEventListener('message', handleWindowMessage)
  document.addEventListener('keydown', handleKeydown)
  document.addEventListener('click', handleParentClick, true)

  function cleanup() {
    window.removeEventListener('message', handleWindowMessage)
    document.removeEventListener('keydown', handleKeydown)
    document.removeEventListener('click', handleParentClick, true)
  }

  return { attachIframeClicks, suppressNextTapNavigation, cleanup }
}
