import { registerAppHandlers } from './appHandlers'
import { registerWindowHandlers } from './windowHandlers'

export function registerIpcHandlers(): void {
  registerAppHandlers()
  registerWindowHandlers()
}
