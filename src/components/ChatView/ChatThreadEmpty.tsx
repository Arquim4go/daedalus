import { isTauri } from '@tauri-apps/api/core'
import { History } from 'lucide-react'
import { useState } from 'react'

import { getGreeting } from '../../lib/greeting'
import { useT } from '../../lib/i18n'
import {
  getCodexSessionTitle,
  listClaudeSessions,
  snapshotCodexSessions,
} from '../../lib/tauri'
import type { ChatConversation } from '../../lib/types'
import { useChatStore } from '../../stores/chatStore'
import { useProjectsStore } from '../../stores/projectsStore'
import { ClaudeIcon, CodexIcon } from '../icons/AgentIcons'
import { ChatAgentIcon } from './ChatAgentIcon'
import styles from './ChatThreadEmpty.module.css'

const LOGO_SIZE = 44

type ExternalSessionEntry = {
  agent: 'claude' | 'codex'
  sessionId: string
  cwd: string
  title: string
  modifiedAtMs: number
}

type ChatThreadEmptyProps = { conv: ChatConversation; busy: boolean }

export function ChatThreadEmpty({ conv, busy }: ChatThreadEmptyProps) {
  const t = useT()
  const language = useProjectsStore((s) => s.preferences.language)
  const displayName = useProjectsStore((s) => s.preferences.displayName)
  const projects = useProjectsStore((s) => s.projects)
  const continueSession = useChatStore((s) => s.continueSession)

  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [entries, setEntries] = useState<ExternalSessionEntry[]>([])

  if (conv.messages.length > 0 || conv.handoff || conv.sessionId || busy) return null
  const firstName = displayName.trim().split(/\s+/)[0] ?? ''
  const greeting = getGreeting(new Date(), language)

  const targetCwd =
    conv.cwd ||
    projects.find((p) => p.id === conv.projectId)?.defaultCwd ||
    projects[0]?.defaultCwd ||
    ''

  const loadExternalSessions = async () => {
    if (open) {
      setOpen(false)
      return
    }
    setOpen(true)
    if (!isTauri() || !targetCwd) {
      setEntries([])
      return
    }
    setLoading(true)
    try {
      const [claudeList, codexSnaps] = await Promise.all([
        listClaudeSessions(targetCwd).catch(() => []),
        snapshotCodexSessions(targetCwd).catch(() => []),
      ])
      const claudeItems: ExternalSessionEntry[] = claudeList.map((s) => ({
        agent: 'claude',
        sessionId: s.id,
        cwd: targetCwd,
        title: s.title?.trim() || s.first_user_prompt?.trim() || s.id.slice(0, 8),
        modifiedAtMs: s.modified_at_ms,
      }))
      const topCodex = [...codexSnaps]
        .sort((a, b) => b.modified_at_ms - a.modified_at_ms)
        .slice(0, 8)
      const codexItems: ExternalSessionEntry[] = await Promise.all(
        topCodex.map(async (s) => {
          const title = await getCodexSessionTitle(s.id).catch(() => null)
          return {
            agent: 'codex' as const,
            sessionId: s.id,
            cwd: s.cwd || targetCwd,
            title: title?.trim() || s.id.slice(0, 8),
            modifiedAtMs: s.modified_at_ms,
          }
        }),
      )
      const merged = [...claudeItems, ...codexItems].sort(
        (a, b) => b.modifiedAtMs - a.modifiedAtMs,
      )
      setEntries(merged)
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className={styles.fresh}>
      <ChatAgentIcon agent={conv.agent} size={LOGO_SIZE} />
      <h2 className={styles.greeting}>
        {firstName ? t('chatMode.fresh.greeting', { greeting, name: firstName }) : greeting}
      </h2>
      <p className={styles.prompt}>{t('chatMode.fresh.prompt')}</p>

      {isTauri() && targetCwd ? (
        <div
          style={{
            marginTop: 14,
            pointerEvents: 'auto',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: 8,
            width: '100%',
            maxWidth: 420,
          }}
        >
          <button
            type="button"
            onClick={() => void loadExternalSessions()}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '6px 12px',
              borderRadius: 8,
              border: '1px solid var(--border-subtle)',
              background: 'rgba(255, 255, 255, 0.04)',
              color: 'var(--fg-muted)',
              fontSize: 12,
              cursor: 'pointer',
            }}
          >
            <History size={13} />
            {t('chatMode.resumeExternal')}
          </button>

          {open ? (
            <div
              style={{
                width: '100%',
                maxHeight: 200,
                overflowY: 'auto',
                borderRadius: 10,
                border: '1px solid var(--border-subtle)',
                background: 'var(--bg-elevated, #0a0a0a)',
                padding: 6,
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
                textAlign: 'left',
              }}
            >
              {loading ? (
                <div style={{ padding: '8px 10px', fontSize: 12, color: 'var(--fg-muted)' }}>
                  {t('chatMode.resumeExternalLoading')}
                </div>
              ) : entries.length === 0 ? (
                <div style={{ padding: '8px 10px', fontSize: 12, color: 'var(--fg-muted)' }}>
                  {t('chatMode.resumeExternalEmpty')}
                </div>
              ) : (
                entries.map((item) => (
                  <button
                    key={`${item.agent}:${item.sessionId}`}
                    type="button"
                    onClick={() =>
                      void continueSession({
                        agent: item.agent,
                        cwd: item.cwd,
                        projectId: conv.projectId,
                        sessionId: item.sessionId,
                        title: item.title,
                      })
                    }
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                      padding: '6px 8px',
                      borderRadius: 6,
                      border: 'none',
                      background: 'transparent',
                      color: 'var(--fg)',
                      fontSize: 12,
                      cursor: 'pointer',
                      textAlign: 'left',
                    }}
                  >
                    <span
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 7,
                        minWidth: 0,
                        flex: 1,
                      }}
                    >
                      {item.agent === 'codex' ? <CodexIcon size={14} /> : <ClaudeIcon size={14} />}
                      <span
                        style={{
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {item.title}
                      </span>
                    </span>
                    <span style={{ fontSize: 10, color: 'var(--fg-faint)', whiteSpace: 'nowrap' }}>
                      {new Date(item.modifiedAtMs).toLocaleDateString()}
                    </span>
                  </button>
                ))
              )}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
