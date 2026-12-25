import { setPluginEnabled } from './host'
import { createPluginStorage } from './storage'

export const GIT_CONTROL_PLUGIN_ID = 'daedalus.git-control'
export const TODOS_PLUGIN_ID = 'daedalus.todos'
export const JEV_PLUGIN_ID = 'daedalus.jev'
const GIT_DEFAULTS_KEY = 'defaultsVersion'
const GIT_DEFAULTS_VERSION = 1

let pendingGitFlag: boolean | undefined
let pendingTodosFlag: boolean | undefined

/**
 * Records the pre-plugin `enabledFeatures.git` value seen while loading a
 * profile. Called during preference normalization, which runs before the
 * plugin host knows anything about this profile.
 */
export function recordLegacyGitFlag(value: boolean | undefined): void {
  if (value === undefined) return
  pendingGitFlag = value
}

export function recordLegacyTodosFlag(value: boolean | undefined): void {
  if (value === undefined) return
  pendingTodosFlag = value
}

export function recordLegacyVoicePreferences(_raw: Record<string, unknown> | undefined): void {}

export async function applyLegacyPluginMigrations(): Promise<void> {
  const gitFlag = pendingGitFlag
  const todosFlag = pendingTodosFlag
  pendingGitFlag = undefined
  pendingTodosFlag = undefined
  if (gitFlag === false) await setPluginEnabled(GIT_CONTROL_PLUGIN_ID, false)
  if (todosFlag === false) await setPluginEnabled(TODOS_PLUGIN_ID, false)
}

// Source Control is on and in the left sidebar for everyone once, then each person's choice holds
export async function applyGitControlDefaults(placeOnLeft: () => void): Promise<void> {
  const storage = createPluginStorage(GIT_CONTROL_PLUGIN_ID)
  if ((await storage.get(GIT_DEFAULTS_KEY, 0)) >= GIT_DEFAULTS_VERSION) return
  await setPluginEnabled(GIT_CONTROL_PLUGIN_ID, true)
  placeOnLeft()
  await storage.set(GIT_DEFAULTS_KEY, GIT_DEFAULTS_VERSION)
}
