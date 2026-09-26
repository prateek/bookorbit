import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, ref, type EffectScope } from 'vue'
import { deleteOfflineDb, openOfflineDb } from '@/features/offline/lib/offline-db'
import { ReaderReplica } from '@/features/offline/lib/replica'
import { SyncEngine } from '@/features/offline/lib/sync-engine'
import type { OfflineSession } from '@/features/offline/offline-session'

const apiMock = vi.hoisted(() => vi.fn<(input: string, init?: RequestInit) => Promise<Response>>())
const sessionRef = vi.hoisted(() => ({ current: null as OfflineSession | null }))

vi.mock('@/lib/api', () => ({ api: apiMock, isServerUnreachable: () => false }))
vi.mock('@/features/offline/offline-session', () => ({
  currentOfflineSession: () => sessionRef.current,
  whenOfflineSession: async () => sessionRef.current,
}))

import { useReaderProgress, type NewerPosition } from '../useReaderProgress'

const FILE_ID = 9
let userId = 900

interface Row {
  cfi: string
  percentage: number
  lastReadAt: string
  textUpdatedAt: string
}

const cfiAt = (percentage: number) => `epubcfi(/6/${percentage})`
const secondsFromNow = (seconds: number) => new Date(Date.now() + seconds * 1000).toISOString()

describe('checkForNewerPosition with saves going through the outbox', () => {
  let replica: ReaderReplica
  let engine: SyncEngine
  let scope: EffectScope
  let progress: ReturnType<typeof useReaderProgress>
  let row: Row
  let offline: boolean
  let clock: number

  /** The server keeps whatever position arrives last, stamped by its own clock. */
  function store(percentage: number) {
    clock += 60
    row = { cfi: cfiAt(percentage), percentage, lastReadAt: secondsFromNow(clock), textUpdatedAt: secondsFromNow(clock) }
  }

  beforeEach(async () => {
    clock = -3600
    offline = false
    store(10)
    apiMock.mockReset()
    apiMock.mockImplementation(async (path, init) => {
      if (offline) throw new TypeError('Failed to fetch')
      if (init?.method === 'POST') store((JSON.parse(init.body as string) as { percentage: number }).percentage)
      const { cfi, percentage, textUpdatedAt } = row
      const listed = { items: [{ fileId: FILE_ID, percentage, updatedAt: textUpdatedAt, text: { cfi, page: null, updatedAt: textUpdatedAt } }] }
      return new Response(JSON.stringify(path.startsWith('/api/v1/reading-progress') ? listed : row), { status: 200 })
    })
    replica = new ReaderReplica(await openOfflineDb(++userId), userId)
    engine = new SyncEngine(replica)
    sessionRef.current = { userId, replica, engine } as unknown as OfflineSession
    scope = effectScope()
    progress = scope.run(() => useReaderProgress(3, FILE_ID, ref(0)))!
  })

  afterEach(async () => {
    scope.stop()
    replica.close()
    await deleteOfflineDb(userId)
    sessionRef.current = null
  })

  async function turnTo(percentage: number) {
    progress.onRelocate({ cfi: cfiAt(percentage), fraction: percentage / 100 })
    await progress.flush()
  }

  /** Lays the page out again, which moves the reported location without saving it. */
  function reflowTo(percentage: number) {
    progress.onRelocate({ cfi: cfiAt(percentage), fraction: percentage / 100, reason: 'anchor' } as never)
  }

  it('does not offer the last delivered page while a later one is queued', async () => {
    await progress.load()
    await turnTo(20)
    await engine.push()
    await turnTo(30)

    expect(row.percentage).toBe(20)
    expect(await progress.checkForNewerPosition()).toBeNull()
  })

  it('does not offer the old page to a reader opened offline', async () => {
    await progress.load()
    offline = true
    await progress.load()
    await turnTo(20)
    offline = false

    expect(await progress.checkForNewerPosition()).toBeNull()
  })

  it('does not offer the page it opened offline at, once a reflow has moved the location', async () => {
    await progress.load()
    offline = true
    await progress.load()
    reflowTo(11)
    offline = false

    expect(await progress.checkForNewerPosition()).toBeNull()
  })

  it('does not offer a delivered page once a reflow has moved the location', async () => {
    await progress.load()
    await turnTo(20)
    await engine.push()
    reflowTo(21)

    expect(await progress.checkForNewerPosition()).toBeNull()
  })

  it('still offers a page another device saved after the queue was delivered', async () => {
    await progress.load()
    await turnTo(20)
    await engine.push()
    store(80)

    expect((await progress.checkForNewerPosition())?.percentage).toBe(80)
  })
})

describe('narration saves going through the outbox', () => {
  const SECONDS: Record<string, number> = { s1: 0, s2: 20, s3: 200, s4: 400 }
  let replica: ReaderReplica
  let engine: SyncEngine
  let scope: EffectScope
  let progress: ReturnType<typeof useReaderProgress>
  let row: { cfi: string; percentage: number; fragment: string; at: string }
  let clock: number
  const movedBack = vi.fn<(position: NewerPosition) => void>()

  /** The server works out the page a narrated sentence is on, so the CFI is never the reader's own. */
  function store(fragment: string) {
    clock += 60_000
    row = { cfi: `epubcfi(/6/2!/4/${fragment})`, percentage: SECONDS[fragment]! / 10, fragment, at: new Date(clock).toISOString() }
  }

  beforeEach(async () => {
    clock = Date.now() - 3_600_000
    store('s1')
    movedBack.mockReset()
    apiMock.mockReset()
    apiMock.mockImplementation(async (path, init) => {
      if (init?.method === 'POST') store((JSON.parse(init.body as string) as { mediaOverlayFragment: string }).mediaOverlayFragment)
      const { cfi, percentage, fragment, at } = row
      const narration = { fragment, sectionIndex: 1, seconds: SECONDS[fragment], percentage, updatedAt: at }
      const listed = { items: [{ fileId: FILE_ID, percentage, updatedAt: at, text: { cfi, page: null, updatedAt: at }, narration }] }
      const flat = { cfi, percentage, mediaOverlayFragment: fragment, mediaOverlaySectionIndex: 1, lastReadAt: at, narrationUpdatedAt: at }
      const body = JSON.stringify(path.startsWith('/api/v1/reading-progress') ? listed : flat)
      return new Response(body, { status: 200, headers: { date: new Date(clock).toUTCString() } })
    })
    replica = new ReaderReplica(await openOfflineDb(++userId), userId)
    engine = new SyncEngine(replica)
    sessionRef.current = { userId, replica, engine } as unknown as OfflineSession
    scope = effectScope()
    progress = open()
    await progress.load()
  })

  afterEach(async () => {
    scope.stop()
    replica.close()
    await deleteOfflineDb(userId)
    sessionRef.current = null
  })

  function open() {
    return scope.run(() =>
      useReaderProgress(3, FILE_ID, ref(0), 0, {
        narrationSeconds: async (fragment) => SECONDS[fragment] ?? null,
        onNarrationMovedBack: movedBack,
      }),
    )!
  }

  async function narrate(fragment: string) {
    progress.onRelocate({ cfi: `epubcfi(/6/2!/4/2/1:${SECONDS[fragment]})`, fraction: SECONDS[fragment]! / 1000 }, 'narration')
    progress.setMediaOverlayProgress(fragment, 1, SECONDS[fragment])
    await progress.flush()
  }

  it('does not offer its own delivered narration', async () => {
    await narrate('s2')
    await engine.push()

    expect(row.fragment).toBe('s2')
    expect(await progress.checkForNewerPosition()).toBeNull()
  })

  it('saves a skip ahead of its own delivered narration without asking', async () => {
    await narrate('s2')
    await engine.push()
    await narrate('s3')
    await engine.push()

    expect(movedBack).not.toHaveBeenCalled()
    expect(row.fragment).toBe('s3')
  })

  it('saves a skip while its last narration is on the server but not yet retired from the outbox', async () => {
    await narrate('s2')
    const [entry] = await replica.listOutbox(1)
    await replica.markSending(entry!.seq!)
    store('s2')
    await narrate('s3')

    expect(movedBack).not.toHaveBeenCalled()
    expect(await replica.countOutbox()).toBe(2)
  })

  it('recognizes narration it saved before being reopened, delivered while it was open', async () => {
    await narrate('s2')
    progress = open()
    await progress.load()
    await engine.push()

    expect(await progress.checkForNewerPosition()).toBeNull()
  })

  it('asks when another device moves narration back after its own save was delivered', async () => {
    await narrate('s3')
    await engine.push()
    store('s1')
    await narrate('s4')

    expect(movedBack).toHaveBeenCalledOnce()
    expect(row.fragment).toBe('s1')
  })

  it('asks when another device returns to a sentence this reader saved earlier', async () => {
    await narrate('s2')
    await engine.push()
    await narrate('s3')
    await engine.push()
    store('s2')
    await narrate('s4')

    expect(movedBack).toHaveBeenCalledOnce()
  })

  it('offers what another tab of this device narrated', async () => {
    const other = open()
    await other.load()
    other.setMediaOverlayProgress('s3', 1, SECONDS.s3)
    await other.flush()
    await engine.push()

    expect((await progress.checkForNewerPosition())?.data.mediaOverlayFragment).toBe('s3')
  })
})
