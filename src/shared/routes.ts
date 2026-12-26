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
    description: 'Start a project or review planned editing workflows.'
  },
  editor: {
    id: 'editor',
    label: 'Editor',
    description: 'Workspace shell layout for media, preview, inspector, and timeline.'
  },
  settings: {
    id: 'settings',
    label: 'Settings',
    description: 'Local system diagnostics, media toolchain status, and security posture.'
  }
}
