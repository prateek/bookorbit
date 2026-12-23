import { onBeforeRouteLeave, onBeforeRouteUpdate } from 'vue-router'

export async function flushProgressBeforeNavigation(flush: () => Promise<unknown>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      Promise.resolve()
        .then(flush)
        .catch(() => undefined),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, 750)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

/** Saves progress before the route moves on, without letting a slow save hold the navigation. */
export function useProgressFlushOnNavigation(flush: () => Promise<unknown>, enabled: boolean) {
  if (!enabled) return
  onBeforeRouteLeave(() => flushProgressBeforeNavigation(flush))
  onBeforeRouteUpdate(() => flushProgressBeforeNavigation(flush))
}
