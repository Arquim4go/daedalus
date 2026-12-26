import { isTauri } from '@tauri-apps/api/core'
import {
  ChevronDown,
  ChevronRight,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  RefreshCw,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'

import { useT } from '../../lib/i18n'
import { type ExternalChatSession, listAllExternalSessions } from '../../lib/tauri'
import { useChatStore } from '../../stores/chatStore'
import { ClaudeIcon, CodexIcon } from '../icons/AgentIcons'
import styles from './ChatSessionsSidebar.module.css'
import type { useVisibleProjects } from './useVisibleProjects'

type VisibleProject = ReturnType<typeof useVisibleProjects>[number]

const COLLAPSE_KEY = 'daedalus.chatSidebarCollapsed'

type SidebarItem = {
  key: string
  localId?: string
  agent: 'claude' | 'codex'
  sessionId: string | null
  cwd: string
  projectName: string
  title: string
  modifiedAtMs: number
  configDir?: string
}

type ProjectGroup = {
  key: string
  name: string
  latestMs: number
  items: SidebarItem[]
}

function projectNameFromCwd(cwd: string, projects: VisibleProject[]): string {
  const norm = cwd.trim().toLowerCase()
  const matched = projects.find((p) => p.path.trim().toLowerCase() === norm)
  if (matched) return matched.name
  const parts = cwd.replace(/\\/g, '/').split('/').filter(Boolean)
  return parts[parts.length - 1] ?? (cwd || 'Geral')
}

export function ChatSessionsSidebar({
  projects,
  targetPane,
}: {
  projects: VisibleProject[]
  targetPane?: string
}) {
  const t = useT()
  const conversations = useChatStore((s) => s.conversations)
  const gridPanes = useChatStore((s) => s.gridPanes)
  const focusedPane = useChatStore((s) => s.focusedPane)
  const select = useChatStore((s) => s.select)
  const bindGridPane = useChatStore((s) => s.bindGridPane)
  const newConversation = useChatStore((s) => s.newConversation)
  const continueSession = useChatStore((s) => s.continueSession)

  const [collapsed, setCollapsed] = useState(() => {
    try {
      return window.localStorage.getItem(COLLAPSE_KEY) === '1'
    } catch {
      return false
    }
  })
  const [external, setExternal] = useState<ExternalChatSession[]>([])
  const [loading, setLoading] = useState(false)
  const [query, setQuery] = useState('')
  const [closedGroups, setClosedGroups] = useState<Set<string>>(() => new Set())

  const activeConvId =
    targetPane !== undefined ? (gridPanes[targetPane] ?? null) : (gridPanes[focusedPane] ?? null)

  const toggleCollapsed = () => {
    setCollapsed((prev) => {
      const next = !prev
      try {
        window.localStorage.setItem(COLLAPSE_KEY, next ? '1' : '0')
      } catch {
        // ignore storage errors
      }
      return next
    })
  }

  const refreshExternal = useCallback(async () => {
    if (!isTauri()) return
    setLoading(true)
    try {
      const list = await listAllExternalSessions()
      setExternal(list)
    } catch {
      // keep existing list on transient error
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!collapsed) {
      void refreshExternal()
    }
  }, [collapsed, refreshExternal])

  useEffect(() => {
    const onOpen = () => {
      setCollapsed(false)
      try {
        window.localStorage.setItem(COLLAPSE_KEY, '0')
      } catch {
        // ignore storage errors
      }
    }
    window.addEventListener('daedalus:open-chat-sidebar', onOpen)
    return () => window.removeEventListener('daedalus:open-chat-sidebar', onOpen)
  }, [])

  const groups = useMemo<ProjectGroup[]>(() => {
    const byKey = new Map<string, ProjectGroup>()
    const seenSessionIds = new Set<string>()
    const filterText = query.trim().toLowerCase()

    const addItem = (item: SidebarItem) => {
      if (filterText) {
        const hay = `${item.projectName} ${item.title}`.toLowerCase()
        if (!hay.includes(filterText)) return
      }
      const groupKey = (item.cwd || item.projectName || 'geral').trim().toLowerCase()
      const existing = byKey.get(groupKey)
      if (existing) {
        existing.items.push(item)
        if (item.modifiedAtMs > existing.latestMs) existing.latestMs = item.modifiedAtMs
      } else {
        byKey.set(groupKey, {
          key: groupKey,
          name: item.projectName,
          latestMs: item.modifiedAtMs,
          items: [item],
        })
      }
    }

    for (const conv of conversations) {
      if (conv.sessionId) seenSessionIds.add(`${conv.agent}:${conv.sessionId}`)
      addItem({
        key: `local:${conv.id}`,
        localId: conv.id,
        agent: conv.agent,
        sessionId: conv.sessionId,
        cwd: conv.cwd,
        projectName: projectNameFromCwd(conv.cwd, projects),
        title: conv.title,
        modifiedAtMs: conv.updatedAt,
        configDir: conv.claudeConfigDir,
      })
    }

    for (const ext of external) {
      if (seenSessionIds.has(`${ext.agent}:${ext.sessionId}`)) continue
      addItem({
        key: `ext:${ext.agent}:${ext.sessionId}`,
        agent: ext.agent,
        sessionId: ext.sessionId,
        cwd: ext.cwd,
        projectName: projectNameFromCwd(ext.cwd, projects) || ext.projectName,
        title: ext.title,
        modifiedAtMs: ext.modifiedAtMs,
        configDir: ext.configDir ?? undefined,
      })
    }

    const sorted = Array.from(byKey.values()).sort((a, b) => b.latestMs - a.latestMs)
    for (const g of sorted) {
      g.items.sort((a, b) => b.modifiedAtMs - a.modifiedAtMs)
    }
    return sorted
  }, [conversations, external, projects, query])

  const handleSelectItem = async (item: SidebarItem) => {
    if (item.localId) {
      if (targetPane !== undefined) bindGridPane(targetPane, item.localId)
      else select(item.localId)
      return
    }
    if (!item.sessionId) return
    const matchedProject = projects.find(
      (p) => p.path.trim().toLowerCase() === item.cwd.trim().toLowerCase(),
    )
    const id = await continueSession(
      {
        agent: item.agent,
        cwd: item.cwd,
        projectId: matchedProject?.id ?? null,
        sessionId: item.sessionId,
        title: item.title,
        claudeConfigDir: item.configDir,
      },
      targetPane === undefined,
    )
    if (targetPane !== undefined && id) {
      bindGridPane(targetPane, id)
    }
  }

  const toggleGroup = (groupKey: string) => {
    setClosedGroups((prev) => {
      const next = new Set(prev)
      if (next.has(groupKey)) next.delete(groupKey)
      else next.add(groupKey)
      return next
    })
  }

  if (collapsed) {
    return (
      <div className={styles.collapsedBar}>
        <button
          type="button"
          className={styles.iconBtn}
          title={t('chatMode.sidebarToggle')}
          onClick={toggleCollapsed}
        >
          <PanelLeftOpen size={15} />
        </button>
      </div>
    )
  }

  return (
    <aside className={styles.sidebar}>
      <div className={styles.header}>
        <span className={styles.title}>{t('chatMode.sidebarTitle')}</span>
        <div className={styles.actions}>
          <button
            type="button"
            className={styles.iconBtn}
            title={t('chatMode.new')}
            onClick={() => newConversation()}
          >
            <Plus size={14} />
          </button>
          <button
            type="button"
            className={styles.iconBtn}
            title={t('prs.refresh')}
            disabled={loading}
            onClick={() => void refreshExternal()}
          >
            <RefreshCw size={13} />
          </button>
          <button
            type="button"
            className={styles.iconBtn}
            title={t('chatMode.sidebarToggle')}
            onClick={toggleCollapsed}
          >
            <PanelLeftClose size={15} />
          </button>
        </div>
      </div>

      <div className={styles.searchWrap}>
        <input
          type="text"
          className={styles.searchInput}
          placeholder={t('chatMode.sidebarSearch')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>

      <div className={styles.list}>
        {groups.length === 0 ? (
          <div className={styles.empty}>{t('chatMode.sidebarEmpty')}</div>
        ) : (
          groups.map((group) => {
            const isClosed = closedGroups.has(group.key) && !query.trim()
            return (
              <div key={group.key} className={styles.group}>
                <button
                  type="button"
                  className={styles.groupHeader}
                  onClick={() => toggleGroup(group.key)}
                  title={group.items[0]?.cwd || group.name}
                >
                  {isClosed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                  <span className={styles.groupName}>{group.name}</span>
                </button>
                {!isClosed
                  ? group.items.map((item) => {
                      const isActive = item.localId != null && item.localId === activeConvId
                      return (
                        <button
                          key={item.key}
                          type="button"
                          className={`${styles.item} ${isActive ? styles.itemActive : ''}`}
                          onClick={() => void handleSelectItem(item)}
                          title={item.title}
                        >
                          {item.agent === 'codex' ? (
                            <CodexIcon size={13} />
                          ) : (
                            <ClaudeIcon size={13} />
                          )}
                          <span className={styles.itemTitle}>{item.title}</span>
                        </button>
                      )
                    })
                  : null}
              </div>
            )
          })
        )}
      </div>
    </aside>
  )
}
