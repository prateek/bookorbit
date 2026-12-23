import { nextTick } from 'vue'
import { describe, expect, it } from 'vitest'
import type { RouteLocationNormalizedLoaded } from 'vue-router'
import { useReaderRouteTracking } from '../useReaderTracking'

function open(mode?: string) {
  const route = { query: mode ? { mode } : {}, path: '/read/1/10' } as unknown as RouteLocationNormalizedLoaded
  return useReaderRouteTracking(route)
}

describe('useReaderRouteTracking', () => {
  it('decides once the book has loaded and hands the format readers the same answer', async () => {
    const tracking = open()
    expect(tracking.resolved.value).toBe(false)

    tracking.onBookSettled({ readStatus: { status: 'read' } })
    await tracking.whenResolved()
    await nextTick()

    expect(tracking.peeking.value).toBe(true)
    expect(tracking.formatReaderProps.value).toEqual({
      peekMode: true,
      loadsPosition: tracking.loadsPosition.value,
      startTracking: tracking.startTracking,
    })
  })

  it('tracks when the book could not be loaded', async () => {
    const tracking = open()

    tracking.onBookSettled(null)
    await tracking.whenResolved()

    expect(tracking.trackingEnabled.value).toBe(true)
  })

  it('takes the mode from the route', async () => {
    const tracking = open('peek')

    tracking.onBookSettled({ readStatus: { status: 'reading' } })
    await tracking.whenResolved()

    expect(tracking.formatReaderProps.value.peekMode).toBe(true)
    expect(tracking.trackingEnabled.value).toBe(false)
  })
})
