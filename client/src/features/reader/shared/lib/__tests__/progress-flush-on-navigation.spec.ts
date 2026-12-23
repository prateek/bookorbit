import { mount } from '@vue/test-utils'
import { defineComponent, h } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import { useProgressFlushOnNavigation } from '../bounded-progress-flush'

async function openReader(enabled: boolean) {
  const flush = vi.fn<() => Promise<void>>(() => Promise.resolve())
  const Reader = defineComponent({
    setup() {
      useProgressFlushOnNavigation(flush, enabled)
      return () => h('div')
    },
  })
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/read/:book', component: Reader },
      { path: '/library', component: { render: () => h('div') } },
    ],
  })
  await router.push('/read/1')
  mount(RouterView, { global: { plugins: [router] } })
  return { router, flush }
}

describe('useProgressFlushOnNavigation', () => {
  it('saves when the reader changes book and when it closes', async () => {
    const { router, flush } = await openReader(true)

    await router.push('/read/2')
    expect(flush).toHaveBeenCalledTimes(1)

    await router.push('/library')
    expect(flush).toHaveBeenCalledTimes(2)
  })

  it('leaves saving to the readers that do it themselves', async () => {
    const { router, flush } = await openReader(false)

    await router.push('/library')

    expect(flush).not.toHaveBeenCalled()
  })
})
