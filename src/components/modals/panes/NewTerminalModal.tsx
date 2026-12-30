import {
  Folder,
  FolderSearch,
  Grid2X2,
  MessageSquare,
  Plus,
  SquareTerminal,
  UserRound,
  Workflow,
} from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'

import { useRouter9Runtime } from '../../../hooks/useRouter9Runtime'
import {
  agentLabel,
  isAgentEnabled,
  resolveUnrestrictedFlag,
  useAgentTypes,
} from '../../../lib/agents/agentProviders'
import {
  isClaudeAgentId,
  pickBestAccountByQuota,
  useAccountsForAgent,
  useAgentAccounts,
} from '../../../lib/agents/claudeAccounts'
import { useT } from '../../../lib/i18n'
import {
  DEFAULT_GRID_ID,
  hasCustomProjectGrids,
  openProjectGrids,
} from '../../../lib/layout/projectGrids'
import { enableOrchestratorFeature } from '../../../lib/orchestrator/orchestratorUsageAccess'
import { pickDirectory } from '../../../lib/platform/dialog'
import { basename, pathSegments } from '../../../lib/platform/paths'
import { isWindows } from '../../../lib/platform/platform'
import { wslTargetFor } from '../../../lib/platform/wsl'
import { router9RoutingReady } from '../../../lib/router9'
import { visibleGridId } from '../../../lib/sessions/quickSessions'
import { claudeMultiUsage, codexMultiUsage, createAccountDirForAgent } from '../../../lib/tauri'
import { type AgentType, isShellAgentType } from '../../../lib/types'
import { useChatStore } from '../../../stores/chatStore'
import { getProjectDefaultCwd, useProjectsStore } from '../../../stores/projectsStore'
import { useUiStore } from '../../../stores/uiStore'
import { startPermissionMode } from '../../ChatView/chatOptions'
import { AgentIcon } from '../../icons/AgentIcons'
import { Button } from '../../ui/Button'
import { Modal } from '../../ui/Modal'
import { WslHint } from '../shared/WslHint'
import { WslPathPicker } from '../shared/WslPathPicker'
import { NewTerminalAdvancedOptions } from './NewTerminalAdvancedOptions'
import { NEW_GRID, UNGROUPED_GRID } from './newTerminalConstants'
import styles from './NewTerminalModal.module.css'
import { RowSelect, type RowSelectOption } from './RowSelect'
import { SubmitError } from './SubmitError'
import { submitOnCtrlEnter, useGuardedSubmit } from './useGuardedSubmit'

const CHAT_AGENTS: AgentType[] = ['claude', 'codex']

const BROWSE_OPTION = '__browse__'

type SessionMode = 'chat' | 'terminal'

function shortenPath(path: string): string {
  const segments = pathSegments(path)
  if (segments.length <= 2) return path
  const separator = path.includes('\\') ? '\\' : '/'
  return `…${separator}${segments.slice(-2).join(separator)}`
}

export function NewTerminalModal() {
  const t = useT()
  const open = useUiStore((s) => s.openModal === 'newTerminal')
  const context = useUiStore((s) => s.modalContext) as {
    projectId?: string
    gridId?: string
    // Callers that need a particular kind of terminal narrow the choice rather than opening a
    // second modal that would drift from this one.
    only?: AgentType[]
    titleKey?: 'term.newTerminalTitle' | 'term.newPlannerTitle'
  } | null
  const closeModal = useUiStore((s) => s.closeModal)
  const createAgentTerminal = useProjectsStore((s) => s.createAgentTerminal)
  const createOrchestratorPane = useProjectsStore((s) => s.createOrchestratorPane)
  const groupPanes = useProjectsStore((s) => s.groupPanes)
  const createChatPane = useProjectsStore((s) => s.createChatPane)
  const createConversation = useChatStore((s) => s.createConversation)
  const alwaysStartUnrestricted = useProjectsStore((s) => s.preferences.alwaysStartUnrestricted)
  const defaultRuntimeProfile = useProjectsStore(
    (s) => s.preferences.defaultRuntimeProfile ?? 'lean',
  )
  const lastMode = useProjectsStore((s) => s.preferences.lastSessionMode)
  const setPreferences = useProjectsStore((s) => s.setPreferences)
  const workersOnScreen = useProjectsStore((s) => s.preferences.workersOnScreen)
  const project = useProjectsStore((s) =>
    context?.projectId ? (s.projects.find((p) => p.id === context.projectId) ?? null) : null,
  )
  const projects = useProjectsStore((s) => s.projects)
  const enabled = useProjectsStore((s) => s.preferences.enabledAgents)
  const wslEnabled = useProjectsStore((s) => s.preferences.enabledFeatures.wsl)
  const terminalTheme = useProjectsStore(
    (s) => s.preferences.terminalTheme ?? s.preferences.uiTheme,
  )

  const router9 = useRouter9Runtime(open)
  const [useRouter9, setUseRouter9] = useState(false)
  const [mode, setMode] = useState<SessionMode>('terminal')
  const [isOrchestrator, setIsOrchestrator] = useState(false)
  const [type, setType] = useState<AgentType>('claude')
  const { accounts: agentAccounts, reload: reloadAccounts } = useAccountsForAgent(type, open)
  const { claudeAccounts: allClaudeAccounts } = useAgentAccounts(open)
  const [squadBusy, setSquadBusy] = useState(false)
  const [selectedAccountDir, setSelectedAccountDir] = useState('')
  const [createMore, setCreateMore] = useState(false)
  const [cwd, setCwd] = useState('')
  const [unrestricted, setUnrestricted] = useState<Partial<Record<AgentType, boolean>>>({})
  const [runAsAdmin, setRunAsAdmin] = useState(false)
  const [selectedGridId, setSelectedGridId] = useState(UNGROUPED_GRID)
  const [newGridName, setNewGridName] = useState('')
  const [gridError, setGridError] = useState('')

  const only = context?.only
  const isPlannerContext = context?.titleKey === 'term.newPlannerTitle'
  const allAgents = useAgentTypes().map((type) => ({ type, label: agentLabel(type) }))
  const visibleAgents = allAgents.filter(
    (agent) => isAgentEnabled(enabled, agent.type) && (!only || only.includes(agent.type)),
  )
  const chatAgents = visibleAgents.filter((a) => CHAT_AGENTS.includes(a.type))
  const canChat = !isPlannerContext && !only && chatAgents.length > 0
  const chatting = canChat && mode === 'chat'
  const modeAgents = chatting ? chatAgents : visibleAgents
  const showOrchestratorSwitch = !isShellAgentType(type)
  const orchestrating = showOrchestratorSwitch && isOrchestrator
  const defaultType =
    visibleAgents.find((agent) => agent.type === 'claude')?.type ??
    visibleAgents[0]?.type ??
    'shell'
  const selectedAgent = allAgents.find((agent) => agent.type === type) ?? allAgents[0]
  const inheritedCwd = useMemo(() => getProjectDefaultCwd(project, projects), [project, projects])
  const recentFolders = useMemo(() => {
    const folders = new Map<string, { path: string; lastUsedAt: number }>()
    for (const candidate of projects) {
      for (const terminal of candidate.terminals) {
        const paths = [terminal.cwd, ...terminal.tabs.map((tab) => tab.cwd)]
        for (const path of paths) {
          const trimmed = path?.trim()
          if (!trimmed) continue
          const key = trimmed.replace(/[\\/]+$/, '').toLowerCase()
          const lastUsedAt = terminal.lastUsedAt ?? 0
          const previous = folders.get(key)
          if (!previous || lastUsedAt > previous.lastUsedAt) {
            folders.set(key, { path: trimmed, lastUsedAt })
          }
        }
      }
    }
    return [...folders.values()].sort((a, b) => b.lastUsedAt - a.lastUsedAt).slice(0, 4)
  }, [projects])

  const startMode: SessionMode = lastMode === 'chat' && canChat ? 'chat' : 'terminal'
  const startPreferred =
    startMode === 'chat'
      ? useChatStore.getState().draftAgent
      : useProjectsStore.getState().preferences.lastTerminalCreation?.firstTab.type
  const startType =
    (startMode === 'chat' ? chatAgents : visibleAgents).find(
      (agent) => agent.type === startPreferred,
    )?.type ?? defaultType

  const visibleGrid = project ? visibleGridId(project) : undefined

  useEffect(() => {
    if (!open) return
    setCwd(inheritedCwd)
    setType(startType)
    setSelectedAccountDir('')
    setMode(startMode)
    setIsOrchestrator(Boolean(isPlannerContext))
    setCreateMore(false)
    setRunAsAdmin(false)
    setUseRouter9(router9.config.defaultForNewAgents)
    setUnrestricted({
      shell: alwaysStartUnrestricted,
      claude: alwaysStartUnrestricted,
      codex: alwaysStartUnrestricted,
      copilot: alwaysStartUnrestricted,
      antigravity: alwaysStartUnrestricted,
      opencode: alwaysStartUnrestricted,
      freebuff: alwaysStartUnrestricted,
      mimo: alwaysStartUnrestricted,
      kiro: alwaysStartUnrestricted,
      kimi: alwaysStartUnrestricted,
      grok: alwaysStartUnrestricted,
      codewhale: alwaysStartUnrestricted,
    })
    const initialGrid = context?.gridId ?? visibleGrid
    setSelectedGridId(
      !initialGrid || initialGrid === DEFAULT_GRID_ID ? UNGROUPED_GRID : initialGrid,
    )
    setNewGridName('')
    setGridError('')
  }, [
    open,
    context?.projectId,
    context?.gridId,
    visibleGrid,
    inheritedCwd,
    startType,
    startMode,
    isPlannerContext,
    alwaysStartUnrestricted,
    router9.config.defaultForNewAgents,
  ])

  const reset = () => {
    setType(defaultType)
    setSelectedAccountDir('')
    setMode('terminal')
    setIsOrchestrator(false)
    setCreateMore(false)
    setUseRouter9(false)
    setCwd('')
    setUnrestricted({
      shell: false,
      claude: false,
      codex: false,
      copilot: false,
      antigravity: false,
      opencode: false,
      freebuff: false,
      mimo: false,
      kiro: false,
      kimi: false,
      grok: false,
      codewhale: false,
    })
    setRunAsAdmin(false)
    setSelectedGridId(UNGROUPED_GRID)
    setNewGridName('')
    setGridError('')
  }

  // Without a key the injected environment would be empty, so the toggle would silently do nothing.
  const routingAvailable = router9RoutingReady(
    router9.config,
    type,
    router9.hasInstall,
    router9.remoteKeySaved,
  )
  const routingRemote = router9.config.mode === 'remote'

  const guarded = useGuardedSubmit(async () => {
    if (!context?.projectId) return
    const finalName = selectedAgent.label
    const finalCwd = cwd.trim() || inheritedCwd
    let gridId: string | undefined = selectedGridId
    if (selectedGridId === NEW_GRID) {
      const created = useProjectsStore.getState().createProjectGrid(context.projectId, newGridName)
      if (!created) {
        setGridError(t('projectGrid.invalidName'))
        return
      }
      gridId = created
      setSelectedGridId(created)
    } else if (selectedGridId === UNGROUPED_GRID) {
      gridId = project?.grids?.length ? DEFAULT_GRID_ID : undefined
    }
    setPreferences({ lastSessionMode: chatting ? 'chat' : 'terminal' })
    if (orchestrating) enableOrchestratorFeature()
    if (chatting) {
      const chatAgent = type === 'codex' ? 'codex' : 'claude'
      if (useChatStore.getState().draftAgent !== chatAgent) {
        useChatStore.getState().setDraftAgent(chatAgent)
      }
      const draftMode = useChatStore.getState().draftPermissionMode
      const conversationId = createConversation({
        agent: chatAgent,
        cwd: finalCwd,
        projectId: context.projectId,
        permissionMode: startPermissionMode(Boolean(unrestricted[type]), draftMode),
        claudeConfigDir: selectedAccountDir || undefined,
        isOrchestrator: orchestrating,
      })
      createChatPane(context.projectId, {
        conversationId,
        name: t('chatMode.new'),
        cwd: finalCwd,
        gridId,
      })
      if (createMore) return
      reset()
      closeModal()
      return
    }
    const flag = resolveUnrestrictedFlag(type)
    const extraArgs = unrestricted[type] && flag ? [flag] : undefined
    const creation = {
      name: finalName,
      cwd: finalCwd,
      firstTab: {
        type,
        cwd: finalCwd,
        extraArgs,
        runAsAdmin: type === 'shell' && !orchestrating && runAsAdmin,
        runtimeProfile: defaultRuntimeProfile,
        useRouter9: routingAvailable && useRouter9,
        claudeConfigDir:
          !isShellAgentType(type) && selectedAccountDir ? selectedAccountDir : undefined,
        isOrchestrator: orchestrating,
      },
    }
    setPreferences({ lastTerminalCreation: creation })
    const terminal = await createAgentTerminal(context.projectId, { ...creation, gridId })
    if (orchestrating && !workersOnScreen) {
      const canvas = createOrchestratorPane(context.projectId, finalCwd)
      groupPanes(context.projectId, [terminal.id, canvas.id], { kind: 'orchestration' })
    }
    if (createMore && !orchestrating) return
    reset()
    closeModal()
  })

  const launchFullstackSquad = async () => {
    if (!context?.projectId || squadBusy) return
    setSquadBusy(true)
    try {
      const finalCwd = cwd.trim() || inheritedCwd
      let gridId: string | undefined = selectedGridId
      if (selectedGridId === NEW_GRID) {
        const created = useProjectsStore
          .getState()
          .createProjectGrid(context.projectId, newGridName)
        if (!created) {
          setGridError(t('projectGrid.invalidName'))
          return
        }
        gridId = created
      }
      const claudeFlag = resolveUnrestrictedFlag('claude') ?? undefined
      const codexFlag = resolveUnrestrictedFlag('codex') ?? undefined
      const c1Dir = allClaudeAccounts[0]?.configDir || undefined
      const c2Dir = allClaudeAccounts[1]?.configDir || undefined
      const members: Array<{
        type: AgentType
        name: string
        flag?: string
        claudeConfigDir?: string
      }> = [
        {
          type: 'claude',
          name: 'Claude 1',
          flag: unrestricted.claude ? claudeFlag : undefined,
          claudeConfigDir: c1Dir,
        },
        {
          type: 'claude',
          name: 'Claude 2',
          flag: unrestricted.claude ? claudeFlag : undefined,
          claudeConfigDir: c2Dir,
        },
        { type: 'codex', name: 'Codex', flag: unrestricted.codex ? codexFlag : undefined },
      ]
      for (const m of members) {
        await createAgentTerminal(context.projectId, {
          name: m.name,
          cwd: finalCwd,
          gridId,
          firstTab: {
            type: m.type,
            cwd: finalCwd,
            extraArgs: m.flag ? [m.flag] : undefined,
            runAsAdmin: false,
            runtimeProfile: defaultRuntimeProfile,
            useRouter9: false,
            claudeConfigDir: m.claudeConfigDir,
          },
        })
      }
      reset()
      closeModal()
    } finally {
      setSquadBusy(false)
    }
  }

  const wslTarget = wslTargetFor(cwd || inheritedCwd, wslEnabled)

  const browse = async () => {
    const dir = await pickDirectory({ defaultPath: cwd || inheritedCwd || undefined })
    if (dir) setCwd(dir)
  }

  const chooseMode = (next: SessionMode) => {
    setMode(next)
    const allowed = next === 'chat' ? chatAgents : visibleAgents
    if (!allowed.some((agent) => agent.type === type)) {
      setType(allowed[0]?.type ?? defaultType)
      setSelectedAccountDir('')
    }
  }

  const gridOptions: RowSelectOption[] = [
    { value: UNGROUPED_GRID, title: t('projectGrid.default'), icon: <SquareTerminal size={15} /> },
    ...(project ? openProjectGrids(project) : []).map((grid) => ({
      value: grid.id,
      title: grid.name,
      icon: <Grid2X2 size={15} />,
    })),
    { value: NEW_GRID, title: t('projectGrid.newGridOption'), icon: <Plus size={15} /> },
  ]

  const modeOptions: RowSelectOption[] = [
    ...(canChat
      ? [
          {
            value: 'chat',
            title: t('term.openAsChat'),
            description: t('term.openAsChatDesc'),
            icon: <MessageSquare size={15} />,
          },
        ]
      : []),
    {
      value: 'terminal',
      title: t('term.openAsTerminal'),
      description: t('term.openAsTerminalDesc'),
      icon: <SquareTerminal size={15} />,
    },
  ]
  const modeMeta = {
    chat: {
      icon: <MessageSquare size={15} />,
      title: 'term.openAsChat',
      side: 'term.openAsChatSide',
    },
    terminal: {
      icon: <SquareTerminal size={15} />,
      title: 'term.openAsTerminal',
      side: 'term.openAsTerminalSide',
    },
  } as const
  const currentMode = modeMeta[chatting ? 'chat' : 'terminal']
  const showUnrestricted = chatting || Boolean(resolveUnrestrictedFlag(type))
  const unrestrictedTitle = chatting ? t('chatMode.mode.bypass') : t('term.unrestricted')
  const unrestrictedHint = chatting
    ? t(type === 'codex' ? 'chatMode.mode.bypassCodexHint' : 'chatMode.mode.bypassHint')
    : t('term.unrestrictedDescription')
  const showAdmin = isWindows() && type === 'shell' && !orchestrating && !chatting
  const showRouting = routingAvailable && !chatting
  const showGrid = Boolean(
    project &&
    project.mode !== 'agentSandbox' &&
    (hasCustomProjectGrids(project) || project.gridTabs),
  )
  const gridTitle =
    selectedGridId === NEW_GRID
      ? newGridName.trim() || t('projectGrid.newGrid')
      : (gridOptions.find((option) => option.value === selectedGridId)?.title ??
        t('projectGrid.default'))
  const showAdvanced = showGrid || showUnrestricted || showAdmin || showRouting

  const selectedAccount =
    agentAccounts.find((acc) => acc.configDir === selectedAccountDir) ?? agentAccounts[0]
  const showAccountPicker = !isShellAgentType(type) && agentAccounts.length > 0
  const ADD_ACCOUNT_OPTION = '__add_agent_account__'
  const accountOptions: RowSelectOption[] = [
    ...agentAccounts.map((acc) => ({
      value: acc.configDir,
      title: acc.configDir === '' ? t('term.accountDefault') : acc.label,
      description:
        acc.email ??
        (acc.configDir === '' ? t('term.accountDefaultConnected') : t('term.accountNotConnected')),
      icon: <UserRound size={15} />,
    })),
    {
      value: ADD_ACCOUNT_OPTION,
      title: t('term.accountAdd'),
      icon: <Plus size={15} />,
    },
  ]

  const agentOptions: RowSelectOption[] = modeAgents.map((agent) => ({
    value: agent.type,
    title: agent.label,
    icon: <AgentIcon type={agent.type} size={17} theme={terminalTheme} />,
  }))

  const folderPaths = [inheritedCwd, ...recentFolders.map((folder) => folder.path)].filter(
    (path, index, list) =>
      Boolean(path) &&
      list.findIndex((other) => other.toLowerCase() === path.toLowerCase()) === index,
  )
  const folderOptions: RowSelectOption[] = [
    ...folderPaths.map((path) => ({
      value: path,
      title: basename(path) || path,
      description: path,
      icon: <Folder size={15} />,
    })),
    {
      value: BROWSE_OPTION,
      title: t('term.chooseFolder'),
      icon: <FolderSearch size={15} />,
    },
  ]

  return (
    <Modal
      open={open}
      onClose={() => {
        reset()
        closeModal()
      }}
      className={styles.modal}
      title={t(context?.titleKey ?? 'term.newTerminalTitle')}
      width={500}
      footer={
        <>
          {orchestrating && !chatting ? (
            <button
              type="button"
              role="switch"
              className={styles.createMore}
              aria-checked={workersOnScreen}
              title={t('term.workersOnScreenDesc')}
              onClick={() => setPreferences({ workersOnScreen: !workersOnScreen })}
            >
              <span
                className={`${styles.switchTrack} ${workersOnScreen ? styles.switchTrackOn : ''}`}
                aria-hidden="true"
              />
              {t('prefs.orchestrationWorkersOnScreen')}
            </button>
          ) : (
            <button
              type="button"
              className={styles.createMore}
              aria-pressed={createMore}
              onClick={() => setCreateMore((value) => !value)}
            >
              <span
                className={`${styles.switchTrack} ${createMore ? styles.switchTrackOn : ''}`}
                aria-hidden="true"
              />
              {t('term.createMore')}
            </button>
          )}
          <span className={styles.footerFill} />
          <Button type="button" onClick={closeModal}>
            {t('term.cancel')}
          </Button>
          <Button
            variant="primary"
            type="button"
            className={styles.submitButton}
            onClick={guarded.submit}
            disabled={!context?.projectId || guarded.pending}
          >
            {chatting
              ? orchestrating
                ? t('term.openOrchestratorChat')
                : t('term.openChat')
              : orchestrating
                ? t('term.openOrchestratorAgent', { agent: selectedAgent.label })
                : t('term.openAgent', { agent: selectedAgent.label })}
            <span className={styles.shortcut}>Ctrl+↵</span>
          </Button>
        </>
      }
    >
      <div onKeyDown={(event) => submitOnCtrlEnter(event, guarded.submit)}>
        <div className={styles.fields}>
          {isPlannerContext && project ? (
            <div className={styles.contextLine}>
              <span className={styles.contextIcon}>
                <Workflow size={15} />
              </span>
              <span>{t('term.plannerContext', { project: project.name })}</span>
            </div>
          ) : null}

          {modeOptions.length > 1 ? (
            <div className={styles.field}>
              <span className={styles.fieldLabel}>
                <span className={styles.fieldLabelText}>{t('term.openAs')}</span>
              </span>
              <RowSelect
                field="mode"
                autoFocus
                ariaLabel={t('term.openAs')}
                value={mode}
                options={modeOptions}
                onChange={(value) => chooseMode(value as SessionMode)}
                icon={currentMode.icon}
                title={t(currentMode.title)}
                side={t(currentMode.side)}
              />
            </div>
          ) : null}

          <div className={styles.field}>
            <span className={styles.fieldLabel}>
              <span className={styles.fieldLabelText}>
                {orchestrating || isPlannerContext ? t('term.plannerLabel') : t('term.agentLabel')}
              </span>
            </span>
            <RowSelect
              field="agent"
              autoFocus={modeOptions.length <= 1}
              ariaLabel={orchestrating ? t('term.plannerLabel') : t('term.agentLabel')}
              value={type}
              options={agentOptions}
              onChange={(value) => {
                setType(value as AgentType)
                setSelectedAccountDir('')
              }}
              icon={<AgentIcon type={type} size={17} theme={terminalTheme} />}
              title={selectedAgent.label}
              side={orchestrating ? t('term.plannerSide') : undefined}
            />
          </div>

          {showAccountPicker ? (
            <div className={styles.field}>
              <span className={styles.fieldLabel}>
                <span className={styles.fieldLabelText}>{t('term.accountLabel')}</span>
                {agentAccounts.length > 1 && (isClaudeAgentId(type) || type === 'codex') ? (
                  <button
                    type="button"
                    className={styles.fieldAction}
                    onClick={() => {
                      const dirs = agentAccounts.map((a) => a.configDir)
                      const req = type === 'codex' ? codexMultiUsage(dirs) : claudeMultiUsage(dirs)
                      void req
                        .then((usages) => {
                          const best = pickBestAccountByQuota(agentAccounts, usages)
                          if (best !== null) setSelectedAccountDir(best)
                        })
                        .catch(() => {})
                    }}
                  >
                    {t('term.accountAutoQuota')}
                  </button>
                ) : null}
              </span>
              <RowSelect
                field="account"
                ariaLabel={t('term.accountLabel')}
                value={selectedAccountDir}
                options={accountOptions}
                onChange={(value) => {
                  if (value === ADD_ACCOUNT_OPTION) {
                    void createAccountDirForAgent(type)
                      .then((created) => {
                        setSelectedAccountDir(created.configDir)
                        reloadAccounts()
                      })
                      .catch(() => {})
                  } else {
                    setSelectedAccountDir(value)
                  }
                }}
                icon={<UserRound size={15} />}
                title={
                  selectedAccount
                    ? selectedAccount.configDir === ''
                      ? t('term.accountDefault')
                      : selectedAccount.label
                    : t('term.accountDefault')
                }
                side={
                  selectedAccount?.email ??
                  (selectedAccount?.configDir === ''
                    ? t('term.accountDefaultConnected')
                    : t('term.accountNotConnected'))
                }
              />
            </div>
          ) : null}

          {showOrchestratorSwitch ? (
            <div className={styles.field}>
              <button
                type="button"
                role="switch"
                aria-checked={isOrchestrator}
                className={`${styles.permissionToggle} ${isOrchestrator ? `${styles.permissionToggleActive} ${styles.orchestratorToggleActive}` : ''}`}
                onClick={() => setIsOrchestrator((prev) => !prev)}
              >
                <span className={styles.permissionToggleIcon}>
                  <Workflow size={15} />
                </span>
                <span className={styles.permissionToggleCopy}>
                  <span className={styles.permissionToggleTitle}>
                    {t('term.orchestratorToggle')}
                  </span>
                  <span className={styles.permissionToggleDescription}>
                    {chatting
                      ? t('term.orchestratorToggleChatDesc')
                      : t('term.orchestratorToggleTerminalDesc')}
                  </span>
                </span>
                <span
                  className={`${styles.switchTrack} ${isOrchestrator ? `${styles.switchTrackOn} ${styles.orchestratorSwitchTrackOn}` : ''}`}
                  aria-hidden="true"
                />
              </button>
            </div>
          ) : null}

          <div className={styles.field}>
            <span className={styles.fieldLabel}>
              <span className={styles.fieldLabelText}>
                {orchestrating ? t('term.projectLabel') : t('term.folderLabel')}
              </span>
              <button type="button" className={styles.fieldAction} onClick={() => void browse()}>
                {t('term.chooseFolder')}
              </button>
              <WslPathPicker onPick={setCwd} triggerClassName={styles.fieldAction} />
            </span>
            <RowSelect
              field="folder"
              ariaLabel={orchestrating ? t('term.projectLabel') : t('term.folderLabel')}
              value={cwd}
              options={folderOptions}
              onChange={(value) => {
                if (value === BROWSE_OPTION) void browse()
                else setCwd(value)
              }}
              icon={<Folder size={15} />}
              title={basename(cwd) || cwd || t('term.shellDefaultPlaceholder')}
              side={cwd ? shortenPath(cwd) : undefined}
            />
            {wslTarget ? <WslHint distro={wslTarget.distro} /> : null}
          </div>

          {!orchestrating && mode === 'terminal' ? (
            <div className={styles.field}>
              <span className={styles.fieldLabel}>
                <span className={styles.fieldLabelText}>{t('term.squadLaunch')}</span>
              </span>
              <Button
                type="button"
                disabled={!context?.projectId || squadBusy || guarded.pending}
                onClick={() => void launchFullstackSquad()}
                title={t('term.squadLaunchDesc')}
              >
                {t('term.squadFullstack')}
              </Button>
            </div>
          ) : null}
        </div>

        {showAdvanced ? (
          <NewTerminalAdvancedOptions
            t={t}
            showGrid={showGrid}
            selectedGridId={selectedGridId}
            setSelectedGridId={setSelectedGridId}
            gridOptions={gridOptions}
            gridTitle={gridTitle}
            newGridName={newGridName}
            setNewGridName={setNewGridName}
            gridError={gridError}
            setGridError={setGridError}
            showUnrestricted={showUnrestricted}
            type={type}
            unrestricted={unrestricted}
            setUnrestricted={setUnrestricted}
            unrestrictedTitle={unrestrictedTitle}
            unrestrictedHint={unrestrictedHint}
            showAdmin={showAdmin}
            runAsAdmin={runAsAdmin}
            setRunAsAdmin={setRunAsAdmin}
            showRouting={showRouting}
            useRouter9={useRouter9}
            setUseRouter9={setUseRouter9}
            routingRemote={routingRemote}
            router9={router9}
          />
        ) : null}
        <SubmitError error={guarded.error} />
      </div>
    </Modal>
  )
}
