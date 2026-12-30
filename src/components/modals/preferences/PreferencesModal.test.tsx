import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { writeScopedStorage } from '../../../lib/storageNamespace'
import { orchestratorPlaybooks, orchestratorSavePlaybooks } from '../../../lib/tauri'
import { useUiStore } from '../../../stores/uiStore'
import { PreferencesModal } from './PreferencesModal'

vi.mock('../../../lib/tauri', async (original) => ({
  ...(await original<typeof import('../../../lib/tauri')>()),
  orchestratorPlaybooks: vi.fn(),
  orchestratorSavePlaybooks: vi.fn(),
  getClaudeUsage: vi.fn(async () => {
    throw new Error('off')
  }),
}))

const voicePlugin = vi.hoisted(() => ({ installed: true }))

vi.mock('../../../lib/plugins', async (original) => ({
  ...(await original<typeof import('../../../lib/plugins')>()),
  usePlugins: () =>
    voicePlugin.installed
      ? [
          {
            manifest: { id: 'test.voice', capabilities: ['voice.speak'] },
            source: 'local',
            enabled: true,
            active: true,
            error: null,
          },
        ]
      : [],
}))

const BUNDLED = readFileSync(
  resolve(__dirname, '../../../../src-tauri/assets/skills/daedalus/playbooks.yaml'),
  'utf8',
)
const PATH = 'C:/Users/me/daedalus-playbooks.yaml'

beforeAll(() => {
  Element.prototype.scrollTo = vi.fn()
  Element.prototype.setPointerCapture = vi.fn()
})

beforeEach(() => {
  writeScopedStorage('playbooks.mode', 'advanced')
  vi.mocked(orchestratorPlaybooks).mockResolvedValue({ text: BUNDLED, path: PATH, custom: false })
  vi.mocked(orchestratorSavePlaybooks).mockImplementation(async (text) => ({
    text,
    path: PATH,
    custom: true,
  }))
})

afterEach(() => {
  cleanup()
  useUiStore.getState().closeModal()
  voicePlugin.installed = true
})

const openPlaybooks = async () => {
  useUiStore.getState().openModal_('preferences')
  render(<PreferencesModal />)
  fireEvent.click(screen.getByText('Playbooks'))
  return screen.findByRole(
    'application',
    { name: 'Flow of the selected playbook' },
    { timeout: 10_000 },
  )
}

describe('PreferencesModal', { timeout: 20_000 }, () => {
  it('closes an open dropdown on Escape and keeps the settings open', async () => {
    useUiStore.getState().openModal_('preferences')
    render(<PreferencesModal />)

    fireEvent.click(screen.getByText('Orchestration'))
    fireEvent.click(await screen.findByLabelText('Preferred provider', {}, { timeout: 10_000 }))
    expect(screen.getByRole('listbox', { name: 'Preferred provider' })).toBeInTheDocument()

    fireEvent.keyDown(document, { key: 'Escape' })

    expect(screen.queryByRole('listbox', { name: 'Preferred provider' })).not.toBeInTheDocument()
    expect(useUiStore.getState().openModal).toBe('preferences')
  })

  it('keeps the settings open when Escape is pressed inside the playbooks editor', async () => {
    await openPlaybooks()
    fireEvent.click(screen.getByRole('button', { name: 'New playbook' }))
    expect(screen.getByRole('complementary', { name: 'Details' })).toBeInTheDocument()

    const canvas = screen.getByRole('application', { name: 'Flow of the selected playbook' })
    fireEvent.keyDown(canvas, { key: 'Escape' })

    expect(screen.queryByRole('complementary', { name: 'Details' })).not.toBeInTheDocument()
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(useUiStore.getState().openModal).toBe('preferences')
  })

  it('asks before leaving unsaved playbooks for another page', async () => {
    await openPlaybooks()
    fireEvent.click(screen.getByRole('button', { name: 'New playbook' }))

    fireEvent.click(screen.getByText('Appearance'))
    const dialog = screen.getByRole('alertdialog', { name: 'Unsaved playbook changes' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(screen.getByRole('application', { name: 'Flow of the selected playbook' })).toBeTruthy()

    fireEvent.click(screen.getByText('Appearance'))
    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }))
    expect(screen.getByLabelText('Topbar style')).toBeInTheDocument()
    expect(orchestratorSavePlaybooks).not.toHaveBeenCalled()
  })

  it('saves unsaved playbooks before closing when asked to', async () => {
    await openPlaybooks()
    fireEvent.click(screen.getByRole('button', { name: 'New playbook' }))

    fireEvent.click(screen.getAllByRole('button', { name: 'Close' })[0])
    expect(useUiStore.getState().openModal).toBe('preferences')
    fireEvent.click(screen.getByRole('button', { name: 'Save and continue' }))

    await waitFor(() => expect(useUiStore.getState().openModal).toBeNull())
    expect(orchestratorSavePlaybooks).toHaveBeenCalledTimes(1)
  })
})

describe('PreferencesModal window size', { timeout: 20_000 }, () => {
  beforeEach(() => {
    localStorage.clear()
  })

  const sizeToggle = () =>
    screen.getByRole('button', { name: /Maximize window|Restore window size/ })

  it('keeps the size when moving from another page to Playbooks', async () => {
    useUiStore.getState().openModal_('preferences', { category: 'appearance' })
    render(<PreferencesModal />)
    expect(sizeToggle()).toHaveAccessibleName('Maximize window')

    fireEvent.click(screen.getByRole('button', { name: /^Playbooks/ }))

    await screen.findByRole(
      'application',
      { name: 'Flow of the selected playbook' },
      { timeout: 10_000 },
    )
    expect(sizeToggle()).toHaveAccessibleName('Maximize window')
  })

  it('keeps a maximized window large on every page and on the next opening', () => {
    useUiStore.getState().openModal_('preferences', { category: 'appearance' })
    const { unmount } = render(<PreferencesModal />)
    fireEvent.click(sizeToggle())
    fireEvent.click(screen.getByRole('button', { name: /^Playbooks/ }))
    expect(sizeToggle()).toHaveAccessibleName('Restore window size')
    fireEvent.click(screen.getByText('Appearance'))
    expect(sizeToggle()).toHaveAccessibleName('Restore window size')

    unmount()
    useUiStore.getState().closeModal()
    useUiStore.getState().openModal_('preferences', { category: 'appearance' })
    render(<PreferencesModal />)
    expect(sizeToggle()).toHaveAccessibleName('Restore window size')
  })

  it('opens large on Playbooks when no size was chosen', () => {
    useUiStore.getState().openModal_('preferences', { category: 'playbooks' })
    render(<PreferencesModal />)
    expect(sizeToggle()).toHaveAccessibleName('Restore window size')
  })
})
