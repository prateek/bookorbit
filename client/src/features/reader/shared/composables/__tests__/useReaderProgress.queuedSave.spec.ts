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

import { useReaderProgress } from '../useReaderProgress'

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
