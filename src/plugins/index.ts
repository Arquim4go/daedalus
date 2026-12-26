import type { PluginModule } from '../lib/plugins/types'
import type { PluginManifest } from '../lib/tauri'

export type BundledPlugin = {
  manifest: PluginManifest
  /** Code-split entry. Same origin, so it needs no CSP allowance. */
  load: () => Promise<PluginModule>
}

/**
 * Built-in features (Git Control, Todo List, Themes) are integrated directly
 * into the Daedalus shell so the Plugins tab stays clean for user-added plugins.
 */
export const BUNDLED_PLUGINS: readonly BundledPlugin[] = []
