import {
  ArrowDown,
  ArrowUp,
  Check,
  Eye,
  EyeOff,
  LogIn,
  Palette,
  Pencil,
  RefreshCw,
  X,
} from 'lucide-react'
import { useMemo, useState } from 'react'

import { useT } from '../../../lib/i18n'
import type { AccountAuthStatus, ClaudeAccountUsage, CodexAccountUsage } from '../../../lib/tauri'
import { useProjectsStore } from '../../../stores/projectsStore'
import { useUiStore } from '../../../stores/uiStore'
import { Meter } from '../../HomeView/UsageCard'
import { formatResetMs, formatResetTime, pctNum } from '../../HomeView/usageCard.helpers'
import { AntigravityIcon, ClaudeIcon, CodexIcon, KimiIcon } from '../../icons/AgentIcons'

const ORDER_STORAGE_KEY = 'daedalus.usageAccountOrder'
const CUSTOM_STORAGE_KEY = 'daedalus.usageAccountCustom'

const DEFAULT_COLORS: Record<string, string> = {
  claude: '#d97757',
  codex: '#60a5fa',
  antigravity: '#a78bfa',
  kimi: '#34d399',
  opencode: '#f472b6',
  openrouter: '#fbbf24',
}

type AccountCustomPrefs = {
  name?: string
  color?: string
  hidden?: boolean
}

type StackedAccountItem = {
  key: string
  provider: 'claude' | 'codex' | 'antigravity' | 'kimi' | 'opencode' | 'openrouter'
  configDir?: string
  agentLabel: string
  defaultAccountLabel: string
  subLabel: string
  status:
    AccountAuthStatus | 'ready' | 'no_auth' | 'unavailable' | 'no_cli' | 'no_go' | 'not_installed'
  meters: { label: string; value: string; util: number; reset: string }[]
}

function loadOrder(): string[] {
  try {
    const raw = window.localStorage.getItem(ORDER_STORAGE_KEY)
    const parsed = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}

function saveOrder(order: string[]) {
  try {
    window.localStorage.setItem(ORDER_STORAGE_KEY, JSON.stringify(order))
  } catch {
    // ignore storage failures
  }
}

function loadCustom(): Record<string, AccountCustomPrefs> {
  try {
    const raw = window.localStorage.getItem(CUSTOM_STORAGE_KEY)
    const parsed = raw ? JSON.parse(raw) : {}
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function saveCustom(map: Record<string, AccountCustomPrefs>) {
  try {
    window.localStorage.setItem(CUSTOM_STORAGE_KEY, JSON.stringify(map))
  } catch {
    // ignore storage failures
  }
}

function ProviderBadgeIcon({ provider }: { provider: StackedAccountItem['provider'] }) {
  if (provider === 'claude') return <ClaudeIcon size={16} />
  if (provider === 'codex') return <CodexIcon size={16} />
  if (provider === 'antigravity') return <AntigravityIcon size={16} />
  if (provider === 'kimi') return <KimiIcon size={16} />
  return <span style={{ fontSize: 12, fontWeight: 700 }}>{provider.slice(0, 2).toUpperCase()}</span>
}

export function StackedAccountMonitor({
  primaryClaudeEmail,
  primaryCodexEmail,
  extraClaudeAccounts,
  extraCodexAccounts,
  onRefresh,
}: {
  primaryClaudeEmail?: string | null
  primaryCodexEmail?: string | null
  extraClaudeAccounts: ClaudeAccountUsage[]
  extraCodexAccounts: CodexAccountUsage[]
  onRefresh: () => void
}) {
  const t = useT()
  const claudeUsage = useUiStore((s) => s.claudeUsage)
  const codexUsage = useUiStore((s) => s.codexUsage)
  const antigravityUsage = useUiStore((s) => s.antigravityUsage)
  const openrouterUsage = useUiStore((s) => s.openrouterUsage)
  const kimiUsage = useUiStore((s) => s.kimiUsage)
  const opencodeUsage = useUiStore((s) => s.opencodeUsage)

  const projects = useProjectsStore((s) => s.projects)
  const createAgentTerminal = useProjectsStore((s) => s.createAgentTerminal)
  const closeModal = useUiStore((s) => s.closeModal)
  const highlightedAccount = useUiStore((s) => s.highlightedAccount)
  const setHighlightedAccount = useUiStore((s) => s.setHighlightedAccount)

  const [order, setOrder] = useState<string[]>(loadOrder)
  const [custom, setCustom] = useState<Record<string, AccountCustomPrefs>>(loadCustom)
  const [renamingKey, setRenamingKey] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const [dragKey, setDragKey] = useState<string | null>(null)
  const [showHidden, setShowHidden] = useState(false)

  const rawItems = useMemo<StackedAccountItem[]>(() => {
    const list: StackedAccountItem[] = []

    // Primary Claude
    if (claudeUsage || primaryClaudeEmail) {
      list.push({
        key: 'claude:',
        provider: 'claude',
        agentLabel: 'Claude Code',
        defaultAccountLabel: primaryClaudeEmail ?? t('term.accountDefault'),
        subLabel: '~/.claude',
        status: claudeUsage ? 'connected' : 'no_token',
        meters: claudeUsage
          ? [
              {
                label: '5h',
                value: `${pctNum(claudeUsage.five_hour.utilization)}%`,
                util: claudeUsage.five_hour.utilization,
                reset: formatResetTime(claudeUsage.five_hour.resets_at),
              },
              {
                label: t('widget.week'),
                value: `${pctNum(claudeUsage.seven_day.utilization)}%`,
                util: claudeUsage.seven_day.utilization,
                reset: formatResetTime(claudeUsage.seven_day.resets_at),
              },
            ]
          : [],
      })
    }

    // Extra Claude accounts
    for (const acc of extraClaudeAccounts) {
      if (!acc.configDir) continue
      list.push({
        key: `claude:${acc.configDir}`,
        provider: 'claude',
        configDir: acc.configDir,
        agentLabel: 'Claude Code',
        defaultAccountLabel: acc.email ?? acc.label,
        subLabel: acc.configDir,
        status: acc.authStatus ?? (acc.usage ? 'connected' : 'no_token'),
        meters: acc.usage
          ? [
              {
                label: '5h',
                value: `${pctNum(acc.usage.five_hour.utilization)}%`,
                util: acc.usage.five_hour.utilization,
                reset: formatResetTime(acc.usage.five_hour.resets_at),
              },
              {
                label: t('widget.week'),
                value: `${pctNum(acc.usage.seven_day.utilization)}%`,
                util: acc.usage.seven_day.utilization,
                reset: formatResetTime(acc.usage.seven_day.resets_at),
              },
            ]
          : [],
      })
    }

    // Primary Codex
    if (codexUsage || primaryCodexEmail) {
      list.push({
        key: 'codex:',
        provider: 'codex',
        agentLabel: 'Codex',
        defaultAccountLabel: primaryCodexEmail ?? t('term.accountDefault'),
        subLabel: '~/.codex',
        status: codexUsage ? 'connected' : 'no_token',
        meters: codexUsage
          ? [
              {
                label: '5h',
                value: `${pctNum(codexUsage.primary.used_percent)}%`,
                util: codexUsage.primary.used_percent,
                reset: formatResetMs(codexUsage.primary.resets_at_ms),
              },
              {
                label: t('widget.week'),
                value: `${pctNum(codexUsage.secondary.used_percent)}%`,
                util: codexUsage.secondary.used_percent,
                reset: formatResetMs(codexUsage.secondary.resets_at_ms),
              },
            ]
          : [],
      })
    }

    // Extra Codex accounts
    for (const acc of extraCodexAccounts) {
      if (!acc.configDir) continue
      list.push({
        key: `codex:${acc.configDir}`,
        provider: 'codex',
        configDir: acc.configDir,
        agentLabel: 'Codex',
        defaultAccountLabel: acc.email ?? acc.label,
        subLabel: acc.configDir,
        status: acc.authStatus ?? (acc.usage ? 'connected' : 'no_token'),
        meters: acc.usage
          ? [
              {
                label: '5h',
                value: `${pctNum(acc.usage.primary.used_percent)}%`,
                util: acc.usage.primary.used_percent,
                reset: formatResetMs(acc.usage.primary.resets_at_ms),
              },
              {
                label: t('widget.week'),
                value: `${pctNum(acc.usage.secondary.used_percent)}%`,
                util: acc.usage.secondary.used_percent,
                reset: formatResetMs(acc.usage.secondary.resets_at_ms),
              },
            ]
          : [],
      })
    }

    if (antigravityUsage) {
      list.push({
        key: 'antigravity:default',
        provider: 'antigravity',
        agentLabel: 'Antigravity',
        defaultAccountLabel: 'Google / Keyring',
        subLabel: antigravityUsage.cli_path || 'agy',
        status: antigravityUsage.status,
        meters: [
          {
            label: 'Total',
            value: `${pctNum(antigravityUsage.used_percent)}%`,
            util: antigravityUsage.used_percent,
            reset: '',
          },
        ],
      })
    }

    if (kimiUsage && kimiUsage.status !== 'no_auth') {
      list.push({
        key: 'kimi:default',
        provider: 'kimi',
        agentLabel: 'Kimi Code',
        defaultAccountLabel: '~/.kimi-code',
        subLabel: 'OAuth',
        status: kimiUsage.status,
        meters: kimiUsage.windows.slice(0, 2).map((w) => ({
          label: w.label,
          value: `${pctNum(w.used_percent)}%`,
          util: w.used_percent,
          reset: formatResetTime(w.resets_at),
        })),
      })
    }

    if (opencodeUsage && opencodeUsage.status === 'ready') {
      list.push({
        key: 'opencode:default',
        provider: 'opencode',
        agentLabel: 'OpenCode',
        defaultAccountLabel: opencodeUsage.workspace ?? 'Local',
        subLabel: 'OpenCode',
        status: opencodeUsage.status,
        meters: opencodeUsage.windows.slice(0, 2).map((w) => ({
          label: w.label,
          value: `${pctNum(w.used_percent)}%`,
          util: w.used_percent,
          reset: formatResetTime(w.resets_at),
        })),
      })
    }

    if (openrouterUsage && openrouterUsage.status === 'ready') {
      list.push({
        key: 'openrouter:default',
        provider: 'openrouter',
        agentLabel: 'OpenRouter',
        defaultAccountLabel: 'API Key',
        subLabel: 'OpenRouter',
        status: 'connected',
        meters: [],
      })
    }

    return list
  }, [
    claudeUsage,
    primaryClaudeEmail,
    extraClaudeAccounts,
    codexUsage,
    primaryCodexEmail,
    extraCodexAccounts,
    antigravityUsage,
    kimiUsage,
    opencodeUsage,
    openrouterUsage,
    t,
  ])

  const orderedItems = useMemo(() => {
    const pos = new Map<string, number>()
    order.forEach((k, idx) => pos.set(k, idx))
    return [...rawItems].sort((a, b) => {
      const pa = pos.get(a.key)
      const pb = pos.get(b.key)
      if (pa !== undefined && pb !== undefined) return pa - pb
      if (pa !== undefined) return -1
      if (pb !== undefined) return 1
      return 0
    })
  }, [rawItems, order])

  const moveItem = (key: string, delta: -1 | 1) => {
    const keys = orderedItems.map((i) => i.key)
    const idx = keys.indexOf(key)
    const target = idx + delta
    if (idx < 0 || target < 0 || target >= keys.length) return
    const next = [...keys]
    const [moved] = next.splice(idx, 1)
    next.splice(target, 0, moved)
    setOrder(next)
    saveOrder(next)
  }

  const dropOn = (targetKey: string) => {
    if (!dragKey || dragKey === targetKey) return
    const keys = orderedItems.map((i) => i.key)
    const from = keys.indexOf(dragKey)
    const to = keys.indexOf(targetKey)
    if (from < 0 || to < 0) return
    const next = [...keys]
    const [moved] = next.splice(from, 1)
    next.splice(to, 0, moved)
    setOrder(next)
    saveOrder(next)
    setDragKey(null)
  }

  const updateCustom = (key: string, patch: Partial<AccountCustomPrefs>) => {
    setCustom((prev) => {
      const next = { ...prev, [key]: { ...prev[key], ...patch } }
      saveCustom(next)
      return next
    })
  }

  const visibleItems = useMemo(
    () => (showHidden ? orderedItems : orderedItems.filter((i) => !custom[i.key]?.hidden)),
    [orderedItems, custom, showHidden],
  )
  const hiddenCount =
    orderedItems.length - orderedItems.filter((i) => !custom[i.key]?.hidden).length

  const reconnectAccount = async (item: StackedAccountItem) => {
    const targetProject = projects[0]
    if (!targetProject) return
    if (item.provider !== 'claude' && item.provider !== 'codex') return
    const cwd = targetProject.defaultCwd ?? ''
    await createAgentTerminal(targetProject.id, {
      name: `${item.provider} login`,
      cwd,
      firstTab: {
        type: item.provider,
        cwd,
        claudeConfigDir: item.configDir || undefined,
      },
    })
    closeModal()
  }

  if (orderedItems.length === 0) return null

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 14 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--fg-muted)' }}>
          {t('prefs.accountVault')} ({orderedItems.length})
        </span>
        <button
          type="button"
          onClick={onRefresh}
          title={t('prs.refresh')}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            padding: '4px 8px',
            borderRadius: 6,
            border: '1px solid var(--border-subtle)',
            background: 'transparent',
            color: 'var(--fg-muted)',
            fontSize: 11,
            cursor: 'pointer',
          }}
        >
          <RefreshCw size={12} />
          {t('prs.refresh')}
        </button>
      </div>

      {visibleItems.map((item, index) => {
        const prefs = custom[item.key] ?? {}
        const accent = prefs.color || DEFAULT_COLORS[item.provider] || '#ffffff'
        const displayName = prefs.name?.trim() || item.defaultAccountLabel
        const isExpired = item.status === 'expired' || item.status === 'unauthorized'
        const isNoToken = item.status === 'no_token'
        const canReconnect =
          (isExpired || isNoToken) &&
          (item.provider === 'claude' || item.provider === 'codex') &&
          Boolean(projects[0])
        const isRenaming = renamingKey === item.key

        const isSelected =
          highlightedAccount?.provider === item.provider &&
          highlightedAccount.configDir.trim().toLowerCase() ===
            (item.configDir ?? '').trim().toLowerCase()

        return (
          <div
            key={item.key}
            draggable
            onDragStart={() => setDragKey(item.key)}
            onDragOver={(e) => e.preventDefault()}
            onDrop={() => dropOn(item.key)}
            onClick={() =>
              setHighlightedAccount(
                isSelected
                  ? null
                  : { provider: item.provider, configDir: item.configDir ?? '', color: accent },
              )
            }
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
              padding: '10px 12px',
              borderRadius: 10,
              border: `1px solid color-mix(in srgb, ${accent} ${isSelected ? '85%' : '38%'}, var(--border-subtle))`,
              borderLeft: `3px solid ${accent}`,
              boxShadow: isSelected
                ? `0 0 0 1px ${accent}, 0 0 14px color-mix(in srgb, ${accent} 32%, transparent)`
                : undefined,
              background: isSelected ? 'rgba(255, 255, 255, 0.05)' : 'rgba(255, 255, 255, 0.02)',
              cursor: 'pointer',
              minWidth: 0,
              overflow: 'hidden',
            }}
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  minWidth: 0,
                }}
              >
                <div
                  style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: 1 }}
                >
                  <ProviderBadgeIcon provider={item.provider} />
                  <span
                    style={{
                      fontSize: 11,
                      fontWeight: 700,
                      color: accent,
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                    }}
                  >
                    {item.agentLabel}
                  </span>
                  {isExpired ? (
                    <span
                      style={{
                        fontSize: 10,
                        fontWeight: 600,
                        color: '#f87171',
                        whiteSpace: 'nowrap',
                        flexShrink: 0,
                      }}
                    >
                      · {t('prefs.accountVaultStatusExpired')}
                    </span>
                  ) : null}
                </div>

                <div
                  style={{ display: 'flex', alignItems: 'center', gap: 2, flexShrink: 0 }}
                  onClick={(e) => e.stopPropagation()}
                >
                  {canReconnect ? (
                    <button
                      type="button"
                      title={t('prefs.accountVaultReconnect')}
                      onClick={() => void reconnectAccount(item)}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4,
                        padding: '2px 7px',
                        borderRadius: 5,
                        border: '1px solid rgba(239, 68, 68, 0.35)',
                        background: 'rgba(239, 68, 68, 0.12)',
                        color: '#f87171',
                        fontSize: 10.5,
                        cursor: 'pointer',
                      }}
                    >
                      <LogIn size={11} />
                      {t('prefs.accountVaultReconnect')}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    title={prefs.hidden ? 'Mostrar conta' : 'Ocultar conta'}
                    onClick={() => updateCustom(item.key, { hidden: !prefs.hidden })}
                    style={{
                      padding: 4,
                      borderRadius: 5,
                      border: 'none',
                      background: 'transparent',
                      color: prefs.hidden ? '#f87171' : 'var(--fg-muted)',
                      cursor: 'pointer',
                    }}
                  >
                    {prefs.hidden ? <Eye size={12} /> : <EyeOff size={12} />}
                  </button>
                  <button
                    type="button"
                    title="Renomear"
                    onClick={() => {
                      setRenamingKey(item.key)
                      setRenameDraft(displayName)
                    }}
                    style={{
                      padding: 4,
                      borderRadius: 5,
                      border: 'none',
                      background: 'transparent',
                      color: 'var(--fg-muted)',
                      cursor: 'pointer',
                    }}
                  >
                    <Pencil size={12} />
                  </button>
                  <label
                    title="Mudar cor"
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      padding: 4,
                      borderRadius: 5,
                      cursor: 'pointer',
                      color: accent,
                      position: 'relative',
                    }}
                  >
                    <Palette size={12} />
                    <input
                      type="color"
                      value={accent}
                      onChange={(e) => updateCustom(item.key, { color: e.target.value })}
                      style={{
                        position: 'absolute',
                        inset: 0,
                        opacity: 0,
                        width: '100%',
                        height: '100%',
                        cursor: 'pointer',
                      }}
                    />
                  </label>
                  <button
                    type="button"
                    disabled={index === 0}
                    onClick={() => moveItem(item.key, -1)}
                    title="Mover para cima"
                    style={{
                      padding: 4,
                      borderRadius: 5,
                      border: 'none',
                      background: 'transparent',
                      color: index === 0 ? 'var(--fg-faint)' : 'var(--fg-muted)',
                      cursor: index === 0 ? 'default' : 'pointer',
                    }}
                  >
                    <ArrowUp size={12} />
                  </button>
                  <button
                    type="button"
                    disabled={index === visibleItems.length - 1}
                    onClick={() => moveItem(item.key, 1)}
                    title="Mover para baixo"
                    style={{
                      padding: 4,
                      borderRadius: 5,
                      border: 'none',
                      background: 'transparent',
                      color:
                        index === visibleItems.length - 1 ? 'var(--fg-faint)' : 'var(--fg-muted)',
                      cursor: index === visibleItems.length - 1 ? 'default' : 'pointer',
                    }}
                  >
                    <ArrowDown size={12} />
                  </button>
                </div>
              </div>

              <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
                {isRenaming ? (
                  <span
                    style={{ display: 'inline-flex', alignItems: 'center', gap: 4, minWidth: 0 }}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <input
                      type="text"
                      value={renameDraft}
                      autoFocus
                      onChange={(e) => setRenameDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          updateCustom(item.key, { name: renameDraft.trim() || undefined })
                          setRenamingKey(null)
                        } else if (e.key === 'Escape') {
                          setRenamingKey(null)
                        }
                      }}
                      style={{
                        padding: '2px 6px',
                        borderRadius: 5,
                        border: '1px solid var(--border-strong)',
                        background: 'var(--bg)',
                        color: 'var(--fg)',
                        fontSize: 12,
                        minWidth: 0,
                        flex: 1,
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => {
                        updateCustom(item.key, { name: renameDraft.trim() || undefined })
                        setRenamingKey(null)
                      }}
                      style={{
                        border: 'none',
                        background: 'transparent',
                        color: '#4ade80',
                        cursor: 'pointer',
                      }}
                    >
                      <Check size={13} />
                    </button>
                    <button
                      type="button"
                      onClick={() => setRenamingKey(null)}
                      style={{
                        border: 'none',
                        background: 'transparent',
                        color: 'var(--fg-muted)',
                        cursor: 'pointer',
                      }}
                    >
                      <X size={13} />
                    </button>
                  </span>
                ) : (
                  <div
                    title={displayName}
                    style={{
                      fontSize: 12.5,
                      fontWeight: 600,
                      color: 'var(--fg)',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                      minWidth: 0,
                    }}
                  >
                    {displayName}
                  </div>
                )}
                {item.subLabel ? (
                  <div
                    title={item.subLabel}
                    style={{
                      fontSize: 10.5,
                      color: 'var(--fg-faint)',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                      minWidth: 0,
                    }}
                  >
                    {item.subLabel}
                  </div>
                ) : null}
              </div>
            </div>

            {item.meters.length > 0 ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                {item.meters.map((m) => (
                  <Meter
                    key={m.label}
                    label={m.label}
                    reset={m.reset}
                    value={m.value}
                    util={m.util}
                    base={accent}
                  />
                ))}
              </div>
            ) : null}
          </div>
        )
      })}
      {hiddenCount > 0 ? (
        <button
          type="button"
          onClick={() => setShowHidden((v) => !v)}
          style={{
            alignSelf: 'flex-start',
            padding: '4px 8px',
            borderRadius: 6,
            border: '1px solid var(--border-subtle)',
            background: 'transparent',
            color: 'var(--fg-muted)',
            fontSize: 11,
            cursor: 'pointer',
          }}
        >
          {showHidden ? 'Ocultar inativas' : `Mostrar ocultas (${hiddenCount})`}
        </button>
      ) : null}
    </div>
  )
}
