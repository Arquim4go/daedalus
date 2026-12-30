import { isTauri } from '@tauri-apps/api/core'
import { useEffect, useRef } from 'react'

import { isClaudeAgentId } from '../lib/agents/claudeAccounts'
import { translate } from '../lib/i18n'
import {
  claudeMultiUsage,
  codexMultiUsage,
  getAntigravityUsage,
  getKimiUsage,
  listAccountsForAgent,
} from '../lib/tauri'
import { useProjectsStore } from '../stores/projectsStore'
import { useUiStore } from '../stores/uiStore'

const POLL_INTERVAL_MS = 5 * 60_000
const STARTUP_DELAY_MS = 4_000

/**
 * Periodically refreshes OAuth sessions across all AI providers (Claude, Codex,
 * Antigravity, Kimi) and alerts the user via toast if any account cannot be
 * refreshed and requires manual re-login.
 */
export function useAccountHealthMonitor(hydrated: boolean) {
  const notifiedRef = useRef<Set<string>>(new Set())

  useEffect(() => {
    if (!hydrated || !isTauri()) return
    let cancelled = false

    const checkAll = async () => {
      const state = useProjectsStore.getState()
      const lang = state.preferences.language
      const customAgents = state.preferences.customAgents
      const extraClaudeDirs = customAgents
        .filter((a) => isClaudeAgentId(a.id, a.cliCommand))
        .map((a) => a.env?.CLAUDE_CONFIG_DIR?.trim() ?? '')
        .filter(Boolean)
      const extraCodexDirs = customAgents
        .filter(
          (a) =>
            a.id === 'codex' || a.cliCommand?.trim().split(/\s+/)[0]?.toLowerCase() === 'codex',
        )
        .map((a) => a.env?.CODEX_HOME?.trim() ?? '')
        .filter(Boolean)

      const [cAccounts, xAccounts] = await Promise.all([
        listAccountsForAgent('claude', extraClaudeDirs).catch(() => []),
        listAccountsForAgent('codex', extraCodexDirs).catch(() => []),
      ])
      if (cancelled) return

      const cDirs = cAccounts.map((a) => a.configDir)
      const xDirs = xAccounts.map((a) => a.configDir)

      const [cRes, xRes, agyRes, kimiRes] = await Promise.all([
        cDirs.length > 0 ? claudeMultiUsage(cDirs).catch(() => []) : Promise.resolve([]),
        xDirs.length > 0 ? codexMultiUsage(xDirs).catch(() => []) : Promise.resolve([]),
        getAntigravityUsage().catch(() => null),
        getKimiUsage().catch(() => null),
      ])
      if (cancelled) return

      const pushDisconnected = (key: string, provider: string, account: string, agent: string) => {
        if (notifiedRef.current.has(key)) return
        notifiedRef.current.add(key)
        useUiStore.getState().pushToast({
          title: `${provider} — ${account}`,
          body: translate(lang, 'prefs.accountVaultDisconnectedAlert', { provider, account }),
          agent,
          actions: [
            {
              label: translate(lang, 'prefs.accountVaultReconnect'),
              run: () => {
                useUiStore.getState().openModal_('preferences', { tab: 'account' })
              },
            },
          ],
        })
      }

      for (const item of cRes) {
        const key = `claude:${item.configDir}`
        if (item.authStatus === 'expired' || item.authStatus === 'unauthorized') {
          pushDisconnected(key, 'Claude', item.email ?? item.label, 'claude')
        } else if (item.authStatus === 'connected') {
          notifiedRef.current.delete(key)
        }
      }

      for (const item of xRes) {
        const key = `codex:${item.configDir}`
        if (item.authStatus === 'expired' || item.authStatus === 'unauthorized') {
          pushDisconnected(key, 'Codex', item.email ?? item.label, 'codex')
        } else if (item.authStatus === 'connected') {
          notifiedRef.current.delete(key)
        }
      }

      if (agyRes?.status === 'ready') {
        notifiedRef.current.delete('antigravity')
      }
      if (kimiRes?.status === 'ready') {
        notifiedRef.current.delete('kimi')
      }
    }

    const startupTimer = window.setTimeout(() => void checkAll(), STARTUP_DELAY_MS)
    const interval = window.setInterval(() => void checkAll(), POLL_INTERVAL_MS)
    return () => {
      cancelled = true
      window.clearTimeout(startupTimer)
      window.clearInterval(interval)
    }
  }, [hydrated])
}
