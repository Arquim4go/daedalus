import { isTauri } from '@tauri-apps/api/core'
import { useCallback, useEffect, useMemo, useState } from 'react'

import { useAccountsForAgent, useAgentAccounts } from '../../lib/agents/claudeAccounts'
import {
  type ClaudeAccountUsage,
  claudeMultiUsage,
  type CodexAccountUsage,
  codexMultiUsage,
} from '../../lib/tauri'
import { getCachedAntigravityUsage } from '../../lib/usage/antigravityUsageCache'
import { loadClaudeUsage } from '../../lib/usage/claudeUsageCache'
import { getCachedCodexUsage } from '../../lib/usage/codexUsageCache'
import { getCachedKimiUsage } from '../../lib/usage/kimiUsageCache'
import { getCachedOpenCodeUsage } from '../../lib/usage/opencodeUsageCache'
import { getCachedOpenRouterUsage } from '../../lib/usage/openrouterUsageCache'
import { useUiStore } from '../../stores/uiStore'
import { StackedAccountMonitor } from '../modals/usage/StackedAccountMonitor'

export function UsageSidebarPanel() {
  const setCodexUsage = useUiStore((s) => s.setCodexUsage)
  const setAntigravityUsage = useUiStore((s) => s.setAntigravityUsage)
  const setKimiUsage = useUiStore((s) => s.setKimiUsage)
  const setOpenCodeUsage = useUiStore((s) => s.setOpenCodeUsage)
  const setOpenRouterUsage = useUiStore((s) => s.setOpenRouterUsage)

  const { claudeAccounts: discoveredClaude, codexEmail } = useAgentAccounts()
  const { accounts: claudeAgentAccounts } = useAccountsForAgent('claude')
  const { accounts: codexAgentAccounts } = useAccountsForAgent('codex')

  const [extraClaudeAccounts, setExtraClaudeAccounts] = useState<ClaudeAccountUsage[]>([])
  const [extraCodexAccounts, setExtraCodexAccounts] = useState<CodexAccountUsage[]>([])

  const primaryClaudeEmail = useMemo(
    () => discoveredClaude.find((a) => a.configDir === '')?.email ?? null,
    [discoveredClaude],
  )
  const extraClaudeDirs = useMemo(
    () => claudeAgentAccounts.map((a) => a.configDir).filter(Boolean),
    [claudeAgentAccounts],
  )
  const extraCodexDirs = useMemo(
    () => codexAgentAccounts.map((a) => a.configDir).filter(Boolean),
    [codexAgentAccounts],
  )

  const refreshAll = useCallback(async () => {
    if (!isTauri()) return
    void loadClaudeUsage(true)
    void getCachedCodexUsage(true).then(
      (u) => setCodexUsage(u),
      () => {},
    )
    void getCachedAntigravityUsage(true).then(
      (u) => setAntigravityUsage(u),
      () => {},
    )
    void getCachedKimiUsage(true).then(
      (u) => setKimiUsage(u),
      () => {},
    )
    void getCachedOpenCodeUsage(true).then(
      (u) => setOpenCodeUsage(u),
      () => {},
    )
    void getCachedOpenRouterUsage(true).then(
      (u) => setOpenRouterUsage(u),
      () => {},
    )
    if (extraClaudeDirs.length > 0) {
      void claudeMultiUsage(extraClaudeDirs)
        .then((res) => setExtraClaudeAccounts(res))
        .catch(() => {})
    }
    if (extraCodexDirs.length > 0) {
      void codexMultiUsage(extraCodexDirs)
        .then((res) => setExtraCodexAccounts(res))
        .catch(() => {})
    }
  }, [
    extraClaudeDirs,
    extraCodexDirs,
    setAntigravityUsage,
    setCodexUsage,
    setKimiUsage,
    setOpenCodeUsage,
    setOpenRouterUsage,
  ])

  useEffect(() => {
    void refreshAll()
  }, [refreshAll])

  return (
    <div style={{ padding: '10px 10px 18px', overflowY: 'auto', height: '100%' }}>
      <StackedAccountMonitor
        primaryClaudeEmail={primaryClaudeEmail}
        primaryCodexEmail={codexEmail}
        extraClaudeAccounts={extraClaudeAccounts}
        extraCodexAccounts={extraCodexAccounts}
        onRefresh={() => void refreshAll()}
      />
    </div>
  )
}
