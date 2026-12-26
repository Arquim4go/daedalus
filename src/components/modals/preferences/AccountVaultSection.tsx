import { isTauri } from '@tauri-apps/api/core'
import { AlertTriangle, CheckCircle2, LogIn, Plus, RefreshCw } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'

import { isClaudeAgentId, useAccountsForAgent } from '../../../lib/agents/claudeAccounts'
import { useT } from '../../../lib/i18n'
import {
  type AccountAuthStatus,
  type AntigravityUsage,
  type ClaudeAccountUsage,
  claudeMultiUsage,
  type CodexAccountUsage,
  codexMultiUsage,
  createClaudeAccountDir,
  getAntigravityUsage,
  getKimiUsage,
  type KimiUsage,
} from '../../../lib/tauri'
import { useProjectsStore } from '../../../stores/projectsStore'
import { useUiStore } from '../../../stores/uiStore'
import { AntigravityIcon, ClaudeIcon, CodexIcon, KimiIcon } from '../../icons/AgentIcons'
import styles from './PreferencesModal.module.css'

function StatusPill({ status }: { status: AccountAuthStatus | 'ready' | 'no_auth' | 'unavailable' | 'no_cli' }) {
  const t = useT()
  if (status === 'connected' || status === 'ready') {
    return (
      <span
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 4,
          fontSize: 10,
          fontWeight: 600,
          padding: '2px 7px',
          borderRadius: 999,
          background: 'rgba(34, 197, 94, 0.14)',
          color: '#4ade80',
          border: '1px solid rgba(34, 197, 94, 0.3)',
        }}
      >
        <CheckCircle2 size={11} />
        {t('prefs.accountVaultStatusConnected')}
      </span>
    )
  }
  if (status === 'expired' || status === 'unauthorized') {
    return (
      <span
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 4,
          fontSize: 10,
          fontWeight: 600,
          padding: '2px 7px',
          borderRadius: 999,
          background: 'rgba(239, 68, 68, 0.15)',
          color: '#f87171',
          border: '1px solid rgba(239, 68, 68, 0.35)',
        }}
      >
        <AlertTriangle size={11} />
        {t('prefs.accountVaultStatusExpired')}
      </span>
    )
  }
  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        fontSize: 10,
        fontWeight: 500,
        padding: '2px 7px',
        borderRadius: 999,
        background: 'rgba(255, 255, 255, 0.06)',
        color: 'var(--fg-muted)',
        border: '1px solid var(--border-subtle)',
      }}
    >
      {t('prefs.accountVaultStatusNoToken')}
    </span>
  )
}

function normalizeDir(dir?: string): string {
  return (dir ?? '').trim().toLowerCase()
}

export function AccountVaultSection() {
  const t = useT()
  const projects = useProjectsStore((s) => s.projects)
  const customAgents = useProjectsStore((s) => s.preferences.customAgents)
  const createAgentTerminal = useProjectsStore((s) => s.createAgentTerminal)
  const closeModal = useUiStore((s) => s.closeModal)

  const { accounts: claudeAccounts, reload: reloadClaude } = useAccountsForAgent('claude')
  const { accounts: codexAccounts, reload: reloadCodex } = useAccountsForAgent('codex')
  const [claudeUsages, setClaudeUsages] = useState<Record<string, ClaudeAccountUsage>>({})
  const [codexUsages, setCodexUsages] = useState<Record<string, CodexAccountUsage>>({})
  const [agyUsage, setAgyUsage] = useState<AntigravityUsage | null>(null)
  const [kimiUsage, setKimiUsage] = useState<KimiUsage | null>(null)
  const [busy, setBusy] = useState(false)

  const refreshAll = useCallback(async () => {
    if (!isTauri()) return
    setBusy(true)
    try {
      const cDirs = claudeAccounts.map((a) => a.configDir)
      const xDirs = codexAccounts.map((a) => a.configDir)
      const [cRes, xRes, agy, kimi] = await Promise.all([
        cDirs.length > 0 ? claudeMultiUsage(cDirs).catch(() => []) : Promise.resolve([]),
        xDirs.length > 0 ? codexMultiUsage(xDirs).catch(() => []) : Promise.resolve([]),
        getAntigravityUsage().catch(() => null),
        getKimiUsage().catch(() => null),
      ])
      const nextC: Record<string, ClaudeAccountUsage> = {}
      for (const item of cRes) nextC[item.configDir] = item
      setClaudeUsages(nextC)

      const nextX: Record<string, CodexAccountUsage> = {}
      for (const item of xRes) nextX[item.configDir] = item
      setCodexUsages(nextX)

      setAgyUsage(agy)
      setKimiUsage(kimi)
    } finally {
      setBusy(false)
    }
  }, [claudeAccounts, codexAccounts])

  useEffect(() => {
    void refreshAll()
  }, [refreshAll])

  const activeAgentsMap = useMemo(() => {
    const byKey = new Map<string, string[]>()
    const push = (key: string, label: string) => {
      const list = byKey.get(key) ?? []
      if (!list.includes(label)) list.push(label)
      byKey.set(key, list)
    }

    for (const project of projects) {
      for (const pane of project.terminals) {
        for (const tab of pane.tabs) {
          const tabLabel = `${pane.name} (${tab.type})`
          if (isClaudeAgentId(tab.type)) {
            push(`claude:${normalizeDir(tab.claudeConfigDir)}`, tabLabel)
          } else if (tab.type === 'codex') {
            push(`codex:${normalizeDir(tab.claudeConfigDir)}`, tabLabel)
          } else if (tab.type === 'antigravity') {
            push('antigravity', tabLabel)
          } else if (tab.type === 'kimi') {
            push('kimi', tabLabel)
          }
        }
      }
    }

    for (const agent of customAgents) {
      if (isClaudeAgentId(agent.id, agent.cliCommand)) {
        push(`claude:${normalizeDir(agent.env?.CLAUDE_CONFIG_DIR)}`, agent.label)
      } else if (agent.id === 'codex' || agent.cliCommand?.trim().split(/\s+/)[0]?.toLowerCase() === 'codex') {
        push(`codex:${normalizeDir(agent.env?.CODEX_HOME)}`, agent.label)
      }
    }
    return byKey
  }, [projects, customAgents])

  const onAddClaude = async () => {
    if (!isTauri()) return
    await createClaudeAccountDir().catch(() => null)
    reloadClaude()
  }

  const reconnectAgent = async (agentType: 'claude' | 'codex' | 'antigravity' | 'kimi', configDir?: string) => {
    const targetProject = projects[0]
    if (!targetProject) return
    const cwd = targetProject.defaultCwd ?? ''
    await createAgentTerminal(targetProject.id, {
      name: `${agentType} login`,
      cwd,
      firstTab: {
        type: agentType,
        cwd,
        claudeConfigDir: configDir || undefined,
      },
    })
    closeModal()
  }

  const cardStyle: React.CSSProperties = {
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
    padding: '9px 11px',
    borderRadius: 8,
    border: '1px solid var(--border-subtle)',
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button type="button" className={styles.secondaryButton} onClick={() => void onAddClaude()}>
          <Plus size={14} />
          {t('prefs.accountVaultAddClaude')}
        </button>
        <button
          type="button"
          className={styles.secondaryButton}
          disabled={busy}
          onClick={() => {
            reloadClaude()
            reloadCodex()
            void refreshAll()
          }}
        >
          <RefreshCw size={14} />
          {t('prs.refresh')}
        </button>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        {claudeAccounts.map((acc) => {
          const reading = claudeUsages[acc.configDir]
          const u = reading?.usage
          const status = reading?.authStatus ?? (u ? 'connected' : 'no_token')
          const pct5 = u ? `${Math.round(u.five_hour.utilization)}%` : '—'
          const pct7 = u ? `${Math.round(u.seven_day.utilization)}%` : '—'
          const linked = activeAgentsMap.get(`claude:${normalizeDir(acc.configDir)}`) ?? []
          const needsReconnect = status === 'expired' || status === 'unauthorized' || status === 'no_token'
          return (
            <div key={`claude:${acc.configDir}`} style={cardStyle}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                  <ClaudeIcon size={16} />
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 12, fontWeight: 600 }}>
                      {acc.email ?? (acc.configDir === '' ? t('term.accountDefault') : acc.label)}
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--fg-muted)' }}>
                      {acc.configDir || '~/.claude'}
                    </div>
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <StatusPill status={status} />
                  <span style={{ fontSize: 11, color: 'var(--fg-muted)', whiteSpace: 'nowrap' }}>
                    5h {pct5} · 7d {pct7}
                  </span>
                  {needsReconnect && projects[0] ? (
                    <button
                      type="button"
                      className={styles.secondaryButton}
                      style={{ padding: '3px 8px', fontSize: 11 }}
                      onClick={() => void reconnectAgent('claude', acc.configDir)}
                    >
                      <LogIn size={12} />
                      {t('prefs.accountVaultReconnect')}
                    </button>
                  ) : null}
                </div>
              </div>
              <div style={{ fontSize: 11, color: 'var(--fg-muted)' }}>
                {linked.length > 0
                  ? t('prefs.accountVaultUsedBy', { agents: linked.join(', ') })
                  : t('prefs.accountVaultNoAgents')}
              </div>
            </div>
          )
        })}

        {codexAccounts.map((acc) => {
          const reading = codexUsages[acc.configDir]
          const u = reading?.usage
          const status = reading?.authStatus ?? (u ? 'connected' : 'no_token')
          const pct5 = u ? `${Math.round(u.primary.used_percent)}%` : '—'
          const pct7 = u ? `${Math.round(u.secondary.used_percent)}%` : '—'
          const linked = activeAgentsMap.get(`codex:${normalizeDir(acc.configDir)}`) ?? []
          const needsReconnect = status === 'expired' || status === 'unauthorized' || status === 'no_token'
          return (
            <div key={`codex:${acc.configDir}`} style={cardStyle}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                  <CodexIcon size={16} />
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 12, fontWeight: 600 }}>
                      {acc.email ?? (acc.configDir === '' ? t('term.accountDefault') : acc.label)}
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--fg-muted)' }}>
                      {acc.configDir || '~/.codex'}
                    </div>
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <StatusPill status={status} />
                  <span style={{ fontSize: 11, color: 'var(--fg-muted)', whiteSpace: 'nowrap' }}>
                    5h {pct5} · 7d {pct7}
                  </span>
                  {needsReconnect && projects[0] ? (
                    <button
                      type="button"
                      className={styles.secondaryButton}
                      style={{ padding: '3px 8px', fontSize: 11 }}
                      onClick={() => void reconnectAgent('codex', acc.configDir)}
                    >
                      <LogIn size={12} />
                      {t('prefs.accountVaultReconnect')}
                    </button>
                  ) : null}
                </div>
              </div>
              <div style={{ fontSize: 11, color: 'var(--fg-muted)' }}>
                {linked.length > 0
                  ? t('prefs.accountVaultUsedBy', { agents: linked.join(', ') })
                  : t('prefs.accountVaultNoAgents')}
              </div>
            </div>
          )
        })}

        {agyUsage ? (
          <div style={cardStyle}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <AntigravityIcon size={16} />
                <div>
                  <div style={{ fontSize: 12, fontWeight: 600 }}>Antigravity</div>
                  <div style={{ fontSize: 11, color: 'var(--fg-muted)' }}>Keyring / OAuth</div>
                </div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <StatusPill status={agyUsage.status} />
                <span style={{ fontSize: 11, color: 'var(--fg-muted)' }}>
                  {Math.round(agyUsage.used_percent)}%
                </span>
              </div>
            </div>
            <div style={{ fontSize: 11, color: 'var(--fg-muted)' }}>
              {(activeAgentsMap.get('antigravity') ?? []).length > 0
                ? t('prefs.accountVaultUsedBy', { agents: (activeAgentsMap.get('antigravity') ?? []).join(', ') })
                : t('prefs.accountVaultNoAgents')}
            </div>
          </div>
        ) : null}

        {kimiUsage ? (
          <div style={cardStyle}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <KimiIcon size={16} />
                <div>
                  <div style={{ fontSize: 12, fontWeight: 600 }}>Kimi Code</div>
                  <div style={{ fontSize: 11, color: 'var(--fg-muted)' }}>~/.kimi-code</div>
                </div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <StatusPill status={kimiUsage.status} />
              </div>
            </div>
            <div style={{ fontSize: 11, color: 'var(--fg-muted)' }}>
              {(activeAgentsMap.get('kimi') ?? []).length > 0
                ? t('prefs.accountVaultUsedBy', { agents: (activeAgentsMap.get('kimi') ?? []).join(', ') })
                : t('prefs.accountVaultNoAgents')}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  )
}
