export const APP_ROUTES = ['home', 'library', 'workflow', 'studio', 'editor', 'settings'] as const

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
  library: { id: 'library', label: 'Project Library', description: 'Open saved projects' },
  workflow: { id: 'workflow', label: 'AI Edit', description: 'Configure an AI editing workflow' },
  studio: { id: 'studio', label: 'Output Studio', description: 'Preview and refine your generated edit' },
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
