import { fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'

import { DEFAULT_PREFERENCES } from '../../../lib/types'
import { useProjectsStore } from '../../../stores/projectsStore'
import { useUiStore } from '../../../stores/uiStore'
import { UsageAccessStep } from '../onboarding/UsageAccessStep'
import { TopbarSettingsModal } from '../preferences/TopbarSettingsModal'
import { ClaudeCard } from '../../HomeView/ProviderUsageCards'
import { AiUsageModal } from './AiUsageModal'

const PROVIDERS = ['Claude Code', 'Codex', 'Antigravity', 'Kimi Code', 'OpenCode', 'OpenRouter']

beforeEach(() => {
  useProjectsStore.setState({ preferences: { ...DEFAULT_PREFERENCES, language: 'en' } })
  useUiStore.setState({ openModal: null })
})

describe('OpenRouter sits with the other usage providers', () => {
  it('has its own usage reading switch, off at first, that turns on like the others', () => {
    render(<UsageAccessStep />)
    const rows = screen.getAllByRole('button')
    expect(rows.map((row) => row.textContent)).toEqual(
      PROVIDERS.map((name) => expect.stringContaining(name)),
    )
    const openrouter = rows[5]
    expect(openrouter).toHaveAttribute('aria-pressed', 'false')
    fireEvent.click(openrouter)
    expect(useProjectsStore.getState().preferences.usageAccess.openrouter).toBe(true)
  })

  it('has a topbar switch like the other providers', () => {
    useUiStore.setState({ openModal: 'topbarSettings' })
    render(<TopbarSettingsModal />)
    expect(screen.getByText('OpenRouter balance')).toBeInTheDocument()
    expect(screen.getByText('Antigravity status')).toBeInTheDocument()
  })

  it('has panel and topbar switches in the usage modal editor', () => {
    useUiStore.setState({ openModal: 'aiUsage' })
    render(<AiUsageModal />)
    fireEvent.click(screen.getByRole('button', { name: /customize/i }))
    for (const name of PROVIDERS) {
      const row = screen.getByText(name).closest('div')!
      expect(within(row).getAllByRole('switch')).toHaveLength(2)
    }
    const openrouterRow = screen.getByText('OpenRouter').closest('div')!
    const [panel, topbar] = within(openrouterRow).getAllByRole('switch')
    fireEvent.click(topbar)
    expect(useProjectsStore.getState().preferences.topbarShowOpenRouterUsage).toBe(false)
    fireEvent.click(panel)
    expect(useProjectsStore.getState().preferences.usageShowOpenRouter).toBe(false)
  })
})

describe('ClaudeCard multi-account quota', () => {
  it('renders additional connected Claude accounts with email and 5h/week bars', () => {
    render(
      <ClaudeCard
        usage={{
          five_hour: { utilization: 25, resets_at: '2026-12-24T22:00:00Z' },
          seven_day: { utilization: 40, resets_at: '2026-12-30T00:00:00Z' },
          seven_day_opus: { utilization: 10, resets_at: '2026-12-30T00:00:00Z' },
        }}
        extraAccounts={[
          {
            configDir: 'D:\\ClaudeContas\\conta2',
            label: 'Conta 2',
            email: 'second@example.com',
            usage: {
              five_hour: { utilization: 62, resets_at: '2026-12-24T23:00:00Z' },
              seven_day: { utilization: 81, resets_at: '2026-12-30T00:00:00Z' },
              seven_day_opus: { utilization: 0, resets_at: '2026-12-30T00:00:00Z' },
            },
          },
        ]}
      />,
    )

    expect(screen.getByText('second@example.com')).toBeInTheDocument()
    expect(screen.getByText('62%')).toBeInTheDocument()
    expect(screen.getByText('81%')).toBeInTheDocument()
  })

  it('safely renders only the primary account when extraAccounts is empty', () => {
    render(
      <ClaudeCard
        usage={{
          five_hour: { utilization: 15, resets_at: '2026-12-24T22:00:00Z' },
          seven_day: { utilization: 30, resets_at: '2026-12-30T00:00:00Z' },
          seven_day_opus: { utilization: 5, resets_at: '2026-12-30T00:00:00Z' },
        }}
        extraAccounts={[]}
      />,
    )

    expect(screen.getByText('claude code')).toBeInTheDocument()
    expect(screen.queryByText('second@example.com')).not.toBeInTheDocument()
  })
})
