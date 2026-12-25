import { isTauri } from '@tauri-apps/api/core'
import { Plus, RefreshCw } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'

import { useAccountsForAgent } from '../../../lib/agents/claudeAccounts'
import { useT } from '../../../lib/i18n'
import {
  type ClaudeAccountUsage,
  claudeMultiUsage,
  type CodexAccountUsage,
  codexMultiUsage,
  createClaudeAccountDir,
} from '../../../lib/tauri'
import { ClaudeIcon, CodexIcon } from '../../icons/AgentIcons'
import styles from './PreferencesModal.module.css'

export function AccountVaultSection() {
  const t = useT()
  const { accounts: claudeAccounts, reload: reloadClaude } = useAccountsForAgent('claude')
  const { accounts: codexAccounts, reload: reloadCodex } = useAccountsForAgent('codex')
  const [claudeUsages, setClaudeUsages] = useState<Record<string, ClaudeAccountUsage>>({})
  const [codexUsages, setCodexUsages] = useState<Record<string, CodexAccountUsage>>({})
  const [busy, setBusy] = useState(false)

  const refreshAll = useCallback(async () => {
    if (!isTauri()) return
    setBusy(true)
    try {
      const cDirs = claudeAccounts.map((a) => a.configDir)
      const xDirs = codexAccounts.map((a) => a.configDir)
      const [cRes, xRes] = await Promise.all([
        cDirs.length > 0 ? claudeMultiUsage(cDirs).catch(() => []) : Promise.resolve([]),
        xDirs.length > 0 ? codexMultiUsage(xDirs).catch(() => []) : Promise.resolve([]),
      ])
      const nextC: Record<string, ClaudeAccountUsage> = {}
      for (const item of cRes) nextC[item.configDir] = item
      setClaudeUsages(nextC)

      const nextX: Record<string, CodexAccountUsage> = {}
      for (const item of xRes) nextX[item.configDir] = item
      setCodexUsages(nextX)
    } finally {
      setBusy(false)
    }
  }, [claudeAccounts, codexAccounts])

  useEffect(() => {
    void refreshAll()
  }, [refreshAll])

  const onAddClaude = async () => {
    if (!isTauri()) return
    await createClaudeAccountDir().catch(() => null)
    reloadClaude()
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
          const u = claudeUsages[acc.configDir]?.usage
          const pct5 = u ? `${Math.round(u.five_hour.utilization)}%` : '—'
          const pct7 = u ? `${Math.round(u.seven_day.utilization)}%` : '—'
          return (
            <div
              key={`claude:${acc.configDir}`}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
                padding: '8px 10px',
                borderRadius: 8,
                border: '1px solid var(--border-subtle)',
              }}
            >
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
              <span style={{ fontSize: 11, color: 'var(--fg-muted)', whiteSpace: 'nowrap' }}>
                5h {pct5} · 7d {pct7}
              </span>
            </div>
          )
        })}
        {codexAccounts.map((acc) => {
          const u = codexUsages[acc.configDir]?.usage
          const pct5 = u ? `${Math.round(u.primary.used_percent)}%` : '—'
          const pct7 = u ? `${Math.round(u.secondary.used_percent)}%` : '—'
          return (
            <div
              key={`codex:${acc.configDir}`}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
                padding: '8px 10px',
                borderRadius: 8,
                border: '1px solid var(--border-subtle)',
              }}
            >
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
              <span style={{ fontSize: 11, color: 'var(--fg-muted)', whiteSpace: 'nowrap' }}>
                5h {pct5} · 7d {pct7}
              </span>
            </div>
          )
        })}
      </div>
    </div>
  )
}
