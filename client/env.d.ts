/// <reference types="vite/client" />

import 'vue-router'
import type { Permission } from '@bookorbit/types'
import type { RouteLocationNormalizedLoaded } from 'vue-router'

declare module 'vue-router' {
  interface RouteMeta {
    public?: boolean
    /** A list is any of them: one is enough. */
    requiredPermission?: Permission | readonly Permission[]
    forbiddenPermission?: Permission
    permissionFallback?: string
    maxWidth?: string
    title?: string | ((to: RouteLocationNormalizedLoaded) => string)
    /** The view opens with a PageTitleRow, which carries the phone menu and search buttons itself. */
    titleRow?: boolean
    /** Renders from local data, so it stays reachable when the app launched without the server. */
    offlineCapable?: boolean
  }
}

declare global {
  /** Every file of the foliate reader engine under `/assets/foliate/`, listed at build time. */
  const __FOLIATE_ASSETS__: string[]
}
