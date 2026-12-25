import { isTauri } from '@tauri-apps/api/core'
import { useCallback, useEffect, useMemo, useState } from 'react'

import { useProjectsStore } from '../../stores/projectsStore'
import {
  type AgentAccountsInfo,
  type ClaudeAccountEntry,
  listAccountsForAgent,
  listAgentAccounts,
} from '../tauri'

const EMPTY_INFO: AgentAccountsInfo = {
  claudeAccounts: [],
  codexEmail: null,
}

export function isClaudeAgentId(agentId: string, cliCommand?: string): boolean {
  if (agentId === 'claude') return true
  const cmd = cliCommand?.trim().split(/\s+/)[0]?.toLowerCase()
  return cmd === 'claude'
}

export function isolatedAccountEnv(
  agentType: string,
  configDir?: string,
): Record<string, string> | undefined {
  const dir = configDir?.trim()
  if (!dir) return undefined
  if (agentType === 'claude' || agentType.startsWith('claude-')) {
    return { CLAUDE_CONFIG_DIR: dir }
  }
  if (agentType === 'codex') {
    return { CODEX_HOME: dir }
  }
  return {
    CLAUDE_CONFIG_DIR: dir,
    CODEX_HOME: dir,
    GEMINI_CLI_HOME: dir,
    XDG_CONFIG_HOME: `${dir}/.config`,
    XDG_DATA_HOME: `${dir}/.local/share`,
    XDG_STATE_HOME: `${dir}/.local/state`,
  }
}

export function useAccountsForAgent(
  agentId: string,
  refreshKey?: unknown,
): {
  accounts: ClaudeAccountEntry[]
  reload: () => void
} {
  const customAgents = useProjectsStore((state) => state.preferences.customAgents)
  const [accounts, setAccounts] = useState<ClaudeAccountEntry[]>([])
  const [nonce, setNonce] = useState(0)

  const extraDirs = useMemo(
    () =>
      customAgents
        .filter((agent) => agent.id === agentId || isClaudeAgentId(agent.id, agent.cliCommand))
        .map((agent) => agent.env?.CLAUDE_CONFIG_DIR?.trim() ?? '')
        .filter(Boolean),
    [agentId, customAgents],
  )

  const dirsKey = useMemo(() => extraDirs.join('|'), [extraDirs])
  const reload = useCallback(() => setNonce((n) => n + 1), [])

  useEffect(() => {
    if (!isTauri() || !agentId || agentId === 'shell') {
      setAccounts([])
      return
    }
    let cancelled = false
    listAccountsForAgent(agentId, extraDirs)
      .then((res) => {
        if (!cancelled && Array.isArray(res)) setAccounts(res)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [agentId, dirsKey, extraDirs, nonce, refreshKey])

  useEffect(() => {
    if (!isTauri() || refreshKey !== undefined) return
    const timer = window.setInterval(() => {
      setNonce((n) => n + 1)
    }, 5000)
    return () => window.clearInterval(timer)
  }, [refreshKey])

  return { accounts, reload }
}

export function useAgentAccounts(refreshKey?: unknown): {
  claudeAccounts: ClaudeAccountEntry[]
  codexEmail: string | null
  reload: () => void
} {
  const customAgents = useProjectsStore((state) => state.preferences.customAgents)
  const [info, setInfo] = useState<AgentAccountsInfo>(EMPTY_INFO)
  const [nonce, setNonce] = useState(0)

  const extraClaudeDirs = useMemo(
    () =>
      customAgents
        .filter((agent) => isClaudeAgentId(agent.id, agent.cliCommand))
        .map((agent) => agent.env?.CLAUDE_CONFIG_DIR?.trim() ?? '')
        .filter(Boolean),
    [customAgents],
  )

  const dirsKey = useMemo(() => extraClaudeDirs.join('|'), [extraClaudeDirs])
  const reload = useCallback(() => setNonce((n) => n + 1), [])

  useEffect(() => {
    if (!isTauri()) return
    let cancelled = false
    listAgentAccounts(extraClaudeDirs)
      .then((res) => {
        if (!cancelled && res) setInfo(res)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [dirsKey, extraClaudeDirs, nonce, refreshKey])

  useEffect(() => {
    if (!isTauri() || refreshKey !== undefined) return
    const timer = window.setInterval(() => {
      setNonce((n) => n + 1)
    }, 5000)
    return () => window.clearInterval(timer)
  }, [refreshKey])

  return {
    claudeAccounts: info.claudeAccounts,
    codexEmail: info.codexEmail,
    reload,
  }
}

export function useClaudeAccountEmails(refreshKey?: unknown): {
  byAgent: Record<string, string>
  byDir: Record<string, string>
  codexEmail: string | null
} {
  const customAgents = useProjectsStore((state) => state.preferences.customAgents)
  const { claudeAccounts, codexEmail } = useAgentAccounts(refreshKey)

  return useMemo(() => {
    const byDir: Record<string, string> = {}
    for (const acc of claudeAccounts) {
      if (acc.email) byDir[acc.configDir] = acc.email
    }
    const byAgent: Record<string, string> = {}
    if (byDir['']) byAgent.claude = byDir['']
    if (codexEmail) byAgent.codex = codexEmail
    for (const agent of customAgents) {
      if (isClaudeAgentId(agent.id, agent.cliCommand)) {
        const dir = agent.env?.CLAUDE_CONFIG_DIR?.trim() ?? ''
        if (byDir[dir]) byAgent[agent.id] = byDir[dir]
      }
    }
    return { byAgent, byDir, codexEmail }
  }, [claudeAccounts, codexEmail, customAgents])
}

export type QuotaReading = {
  configDir: string
  usage: {
    five_hour?: { utilization: number }
    seven_day?: { utilization: number }
    primary?: { used_percent: number }
    secondary?: { used_percent: number }
  } | null
}

/** Picks the account `configDir` with the lowest peak quota utilization (< 95%), or null if unavailable. */
export function pickBestAccountByQuota(
  accounts: readonly ClaudeAccountEntry[],
  readings: readonly QuotaReading[],
): string | null {
  if (accounts.length === 0) return null
  const byDir = new Map<string, number>()
  for (const r of readings) {
    if (!r.usage) continue
    const five = r.usage.five_hour?.utilization ?? r.usage.primary?.used_percent ?? 0
    const week = r.usage.seven_day?.utilization ?? r.usage.secondary?.used_percent ?? 0
    byDir.set(r.configDir, Math.max(five, week))
  }
  let bestDir: string | null = null
  let bestPeak = Number.POSITIVE_INFINITY
  for (const acc of accounts) {
    const peak = byDir.get(acc.configDir)
    if (peak === undefined || peak >= 95) continue
    if (peak < bestPeak) {
      bestPeak = peak
      bestDir = acc.configDir
    }
  }
  return bestDir
}
