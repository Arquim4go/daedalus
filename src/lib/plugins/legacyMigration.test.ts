import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const setPluginEnabledMock = vi.fn(async () => {})
vi.mock('./host', () => ({
  setPluginEnabled: (id: string, enabled: boolean) => setPluginEnabledMock(id, enabled),
}))

const records: Record<string, Record<string, unknown>> = {}
vi.mock('./storage', () => ({
  createPluginStorage: (id: string) => ({
    read: async () => ({ ...(records[id] ?? {}) }),
    get: async (key: string, fallback: unknown) => records[id]?.[key] ?? fallback,
    set: async (key: string, value: unknown) => {
      records[id] = { ...(records[id] ?? {}), [key]: value }
    },
  }),
}))

const keychain: { openrouter?: string } = {}
const setKeyMock = vi.fn(async (_provider: string, key: string) => {
  keychain.openrouter = key
})
vi.mock('../tauri/voiceProviders', () => ({
  voiceProviderKeyStatus: async () => keychain.openrouter !== undefined,
  voiceProviderSetKey: (provider: string, key: string) => setKeyMock(provider, key),
}))

const installed: { id: string; version: string }[] = []
vi.mock('../tauri/plugins', () => ({
  pluginsList: async () => installed,
}))

const {
  applyGitControlDefaults,
  applyLegacyPluginMigrations,
  GIT_CONTROL_PLUGIN_ID,
  recordLegacyGitFlag,
} = await import('./legacyMigration')

beforeEach(() => setPluginEnabledMock.mockClear())
afterEach(async () => {
  // Drain anything a test recorded but did not apply.
  recordLegacyGitFlag(undefined)
  await applyLegacyPluginMigrations()
  setPluginEnabledMock.mockClear()
})

describe('legacy git feature migration', () => {
  it('disables the plugin when the old feature toggle was off', async () => {
    recordLegacyGitFlag(false)
    await applyLegacyPluginMigrations()
    expect(setPluginEnabledMock).toHaveBeenCalledWith(GIT_CONTROL_PLUGIN_ID, false)
  })

  it('leaves the plugin alone when the old toggle was on', async () => {
    recordLegacyGitFlag(true)
    await applyLegacyPluginMigrations()
    expect(setPluginEnabledMock).not.toHaveBeenCalled()
  })

  it('does nothing for a profile that never carried the flag', async () => {
    await applyLegacyPluginMigrations()
    expect(setPluginEnabledMock).not.toHaveBeenCalled()
  })

  it('runs only once per recorded flag', async () => {
    recordLegacyGitFlag(false)
    await applyLegacyPluginMigrations()
    await applyLegacyPluginMigrations()
    expect(setPluginEnabledMock).toHaveBeenCalledTimes(1)
  })

  it('ignores an undefined flag rather than clearing a recorded one', async () => {
    recordLegacyGitFlag(false)
    recordLegacyGitFlag(undefined)
    await applyLegacyPluginMigrations()
    expect(setPluginEnabledMock).toHaveBeenCalledWith(GIT_CONTROL_PLUGIN_ID, false)
  })
})

describe('Source Control defaults', () => {
  it('turns Source Control on and moves it left once, then leaves the choice alone', async () => {
    const placeOnLeft = vi.fn()
    await applyGitControlDefaults(placeOnLeft)
    expect(setPluginEnabledMock).toHaveBeenCalledWith(GIT_CONTROL_PLUGIN_ID, true)
    expect(placeOnLeft).toHaveBeenCalledTimes(1)
    setPluginEnabledMock.mockClear()
    await applyGitControlDefaults(placeOnLeft)
    expect(setPluginEnabledMock).not.toHaveBeenCalled()
    expect(placeOnLeft).toHaveBeenCalledTimes(1)
  })
})
