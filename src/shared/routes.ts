export const APP_ROUTES = ['home', 'editor', 'settings'] as const

export type AppRoute = (typeof APP_ROUTES)[number]

export interface RouteMeta {
  id: AppRoute
  label: string
  description: string
}

export const ROUTE_METADATA: Record<AppRoute, RouteMeta> = {
  home: {
    id: 'home',
    label: 'Home',
    description: 'Create or reopen a video project.'
  },
  editor: {
    id: 'editor',
    label: 'Studio',
    description: 'Generate AI edits or refine the editable timeline.'
  },
  settings: {
    id: 'settings',
    label: 'Settings',
    description: 'Local system diagnostics, media toolchain status, and security posture.'
  }
}
