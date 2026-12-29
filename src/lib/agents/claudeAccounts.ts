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

const ACCOUNT_POLL_MS = 20_000

type AgentAccountsCacheEntry = {
  value: AgentAccountsInfo
  json: string
  inflight: Promise<void> | null
  extraDirs: string[]
  listeners: Set<() => void>
}

type ForAgentCacheEntry = {
  value: ClaudeAccountEntry[]
  json: string
  inflight: Promise<void> | null
  agentId: string
  extraDirs: string[]
  listeners: Set<() => void>
}

const agentAccountsCache = new Map<string, AgentAccountsCacheEntry>()
const forAgentCache = new Map<string, ForAgentCacheEntry>()
let sharedPollTimer: number | null = null

function totalAccountListeners(): number {
  let count = 0
  for (const entry of agentAccountsCache.values()) count += entry.listeners.size
  for (const entry of forAgentCache.values()) count += entry.listeners.size
  return count
}

function refreshAgentAccountsEntry(entry: AgentAccountsCacheEntry): Promise<void> {
  if (!isTauri()) return Promise.resolve()
  if (entry.inflight) return entry.inflight
  entry.inflight = listAgentAccounts(entry.extraDirs)
    .then((res) => {
      if (!res) return
      const nextJson = JSON.stringify(res)
      if (nextJson !== entry.json) {
        entry.json = nextJson
        entry.value = res
        for (const listener of entry.listeners) listener()
      }
    })
    .catch(() => {})
    .finally(() => {
      entry.inflight = null
    })
  return entry.inflight
}

function refreshForAgentEntry(entry: ForAgentCacheEntry): Promise<void> {
  if (!isTauri() || !entry.agentId || entry.agentId === 'shell') return Promise.resolve()
  if (entry.inflight) return entry.inflight
  entry.inflight = listAccountsForAgent(entry.agentId, entry.extraDirs)
    .then((res) => {
      if (!Array.isArray(res)) return
      const nextJson = JSON.stringify(res)
      if (nextJson !== entry.json) {
        entry.json = nextJson
        entry.value = res
        for (const listener of entry.listeners) listener()
      }
    })
    .catch(() => {})
    .finally(() => {
      entry.inflight = null
    })
  return entry.inflight
}

function syncSharedPollTimer(): void {
  if (typeof window === 'undefined' || !isTauri()) return
  if (totalAccountListeners() > 0) {
    if (sharedPollTimer === null) {
      sharedPollTimer = window.setInterval(() => {
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
        for (const entry of agentAccountsCache.values()) {
          if (entry.listeners.size > 0) void refreshAgentAccountsEntry(entry)
        }
        for (const entry of forAgentCache.values()) {
          if (entry.listeners.size > 0) void refreshForAgentEntry(entry)
        }
      }, ACCOUNT_POLL_MS)
    }
  } else if (sharedPollTimer !== null) {
    window.clearInterval(sharedPollTimer)
    sharedPollTimer = null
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
  const [, setTick] = useState(0)

  const extraDirs = useMemo(
    () =>
      customAgents
        .filter((agent) => agent.id === agentId || isClaudeAgentId(agent.id, agent.cliCommand))
        .map((agent) => agent.env?.CLAUDE_CONFIG_DIR?.trim() ?? '')
        .filter(Boolean),
    [agentId, customAgents],
  )

  const cacheKey = useMemo(() => `${agentId}::${extraDirs.join('|')}`, [agentId, extraDirs])

  const getEntry = useCallback((): ForAgentCacheEntry => {
    let entry = forAgentCache.get(cacheKey)
    if (!entry) {
      entry = {
        value: [],
        json: '[]',
        inflight: null,
        agentId,
        extraDirs,
        listeners: new Set(),
      }
      forAgentCache.set(cacheKey, entry)
    } else {
      entry.agentId = agentId
      entry.extraDirs = extraDirs
    }
    return entry
  }, [agentId, cacheKey, extraDirs])

  const reload = useCallback(() => {
    void refreshForAgentEntry(getEntry())
  }, [getEntry])

  useEffect(() => {
    if (!isTauri() || !agentId || agentId === 'shell') return
    const entry = getEntry()
    const listener = () => setTick((n) => n + 1)
    entry.listeners.add(listener)
    if (refreshKey === undefined) syncSharedPollTimer()
    void refreshForAgentEntry(entry)
    return () => {
      entry.listeners.delete(listener)
      syncSharedPollTimer()
    }
  }, [agentId, getEntry, refreshKey])

  const accounts = !isTauri() || !agentId || agentId === 'shell' ? [] : getEntry().value
  return { accounts, reload }
}

export function useAgentAccounts(refreshKey?: unknown): {
  claudeAccounts: ClaudeAccountEntry[]
  codexEmail: string | null
  reload: () => void
} {
  const customAgents = useProjectsStore((state) => state.preferences.customAgents)
  const [, setTick] = useState(0)

  const extraClaudeDirs = useMemo(
    () =>
      customAgents
        .filter((agent) => isClaudeAgentId(agent.id, agent.cliCommand))
        .map((agent) => agent.env?.CLAUDE_CONFIG_DIR?.trim() ?? '')
        .filter(Boolean),
    [customAgents],
  )

  const dirsKey = useMemo(() => extraClaudeDirs.join('|'), [extraClaudeDirs])

  const getEntry = useCallback((): AgentAccountsCacheEntry => {
    let entry = agentAccountsCache.get(dirsKey)
    if (!entry) {
      entry = {
        value: EMPTY_INFO,
        json: JSON.stringify(EMPTY_INFO),
        inflight: null,
        extraDirs: extraClaudeDirs,
        listeners: new Set(),
      }
      agentAccountsCache.set(dirsKey, entry)
    } else {
      entry.extraDirs = extraClaudeDirs
    }
    return entry
  }, [dirsKey, extraClaudeDirs])

  const reload = useCallback(() => {
    void refreshAgentAccountsEntry(getEntry())
  }, [getEntry])

  useEffect(() => {
    if (!isTauri()) return
    const entry = getEntry()
    const listener = () => setTick((n) => n + 1)
    entry.listeners.add(listener)
    if (refreshKey === undefined) syncSharedPollTimer()
    void refreshAgentAccountsEntry(entry)
    return () => {
      entry.listeners.delete(listener)
      syncSharedPollTimer()
    }
  }, [getEntry, refreshKey])

  const info = isTauri() ? getEntry().value : EMPTY_INFO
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
