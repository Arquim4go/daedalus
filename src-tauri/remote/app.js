import { messages } from './locales.js'

const app = document.querySelector('#app')
const params = new URLSearchParams(location.search)
const pairingToken = params.get('pair') || ''
const httpBase = location.origin
const SESSION_KEY = 'daedalus.remote.session'
const FONT_SIZE_KEY = 'daedalus.remote.fontSize'
const CHAT_VIEW_KEY = 'daedalus.remote.chatView'
const DRAFTS_KEY = 'daedalus.remote.drafts.v1'
const TRANSCRIPT_POLL_MS = 1500
const APPEARANCE_SYNC_MS = 10_000
const WORKSPACE_SYNC_MS = 5_000
const FONT_SIZE_MIN = 7
const FONT_SIZE_MAX = 22
const DEFAULT_PTY_SIZE = { cols: 80, rows: 24 }
const MAX_SAVED_DRAFTS = 20
const MAX_DRAFT_LENGTH = 8_000

const icons = {
  arrowDown:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14m0 0 6-6m-6 6-6-6"/></svg>',
  arrowLeft: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg>',
  chevronRight: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>',
  copy: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg>',
  folder:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>',
  fitWidth:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6v12m16-12v12M8 12h8m0 0-3-3m3 3-3 3"/></svg>',
  fontLarger: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
  fontSmaller: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14"/></svg>',
  info: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8h.01"/></svg>',
  refresh:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.34 5.66M20 4v7h-7"/></svg>',
  search:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/></svg>',
  send: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/></svg>',
  stop: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>',
  terminal:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="m7 9 3 3-3 3m6 0h4"/></svg>',
}

const agentLetters = {
  claude: 'C',
  codex: 'X',
  copilot: 'P',
  cursor: 'CU',
  opencode: 'O',
  shell: '>_',
  antigravity: 'A',
  freebuff: 'F',
  mimo: 'M',
}
const agentLabels = {
  claude: 'Claude Code',
  codex: 'Codex',
  copilot: 'GitHub Copilot',
  cursor: 'Cursor',
  opencode: 'OpenCode',
  shell: 'Shell',
  antigravity: 'Antigravity',
  freebuff: 'Freebuff',
  mimo: 'Mimo',
}
const agentIconAssets = {
  claude: '/assets/agents/claude.png',
  codex: '/assets/agents/codex.png',
  opencode: '/assets/agents/opencode.png',
}
const knownAgents = new Set(Object.keys(agentLetters))

let sessionToken = sessionStorage.getItem(SESSION_KEY) || ''
let wsBase = null
let readOnly = false
let state = { groups: [], projects: [] }
let selected = null
let terminal = null
let ptySize = { ...DEFAULT_PTY_SIZE }
let pendingWrites = []
let fontSize = Number(localStorage.getItem(FONT_SIZE_KEY)) || 0
let autoFitFont = !fontSize
let chatView =
  localStorage.getItem(CHAT_VIEW_KEY) === 'terminal'
    ? 'terminal'
    : localStorage.getItem(CHAT_VIEW_KEY) === 'files'
      ? 'files'
      : 'messages'
let remoteFilesSub = ''
let remoteFilesEntries = null
let remoteFilesError = ''
let transcript = null
let transcriptTimer = null
let transcriptRequest = null
let transcriptError = ''
const chatSessions = new Map()

function savedDrafts() {
  try {
    const value = JSON.parse(sessionStorage.getItem(DRAFTS_KEY) || '{}')
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
  } catch {
    return {}
  }
}

function persistDraft(ptyId, draft) {
  if (!ptyId) return
  const drafts = Object.assign(Object.create(null), savedDrafts())
  delete drafts[ptyId]
  if (draft) drafts[ptyId] = String(draft).slice(0, MAX_DRAFT_LENGTH)
  const trimmed = Object.fromEntries(Object.entries(drafts).slice(-MAX_SAVED_DRAFTS))
  try {
    sessionStorage.setItem(DRAFTS_KEY, JSON.stringify(trimmed))
  } catch {
    // The in-memory draft remains available when browser storage is full or disabled.
  }
}

function chatSession(ptyId = selected) {
  if (!chatSessions.has(ptyId)) {
    const drafts = savedDrafts()
    chatSessions.set(ptyId, {
      draft: Object.prototype.hasOwnProperty.call(drafts, ptyId)
        ? String(drafts[ptyId]).slice(0, MAX_DRAFT_LENGTH)
        : '',
      sending: false,
      error: '',
      pending: [],
      waitingSince: 0,
      waitingForAssistantAfter: null,
      answeredQuestionRevision: null,
      controlNotice: '',
      needsAnswer: false,
      ended: false,
    })
  }
  return chatSessions.get(ptyId)
}

function supportsMessages(ptyId = selected) {
  if (String(ptyId || '').startsWith('chat:')) return true
  return ['claude', 'codex'].includes(findChat(ptyId)?.agent)
}
let socket = null
let socketAuthenticated = false
let reconnectTimer = null
let reconnectAttempt = 0
let workspaceSyncing = false
// Agents a paired device may start; the backend enforces the same list.
const STARTABLE_AGENTS = ['claude', 'codex']
const OPEN_AGENT_TIMEOUT_MS = 15_000
let startingAgent = null
let startAgentError = null
let workers = []
let connectionState = 'connecting'
let currentFilter = ''
const openProjects = new Set()
let stateView = null
let appearanceSyncing = false
let rendered = false
let appearance = {
  uiTheme: 'elite-indigo',
  appIconTheme: 'elite-indigo',
  language: 'en',
  motionPreference: 'animated',
  colorScheme: 'dark',
}

const escapeHtml = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' })[char],
  )
function t(key, replacements = {}) {
  const dictionary = messages[appearance.language] || messages.en
  const template = dictionary[key] || messages.en[key] || key
  return Object.entries(replacements).reduce(
    (text, [name, value]) => text.replaceAll(`{${name}}`, String(value)),
    template,
  )
}

function plural(one, many, count) {
  return t(count === 1 ? one : many, { count })
}

function normalizedAgent(agent) {
  const type = String(agent || 'shell').toLowerCase()
  return knownAgents.has(type) ? type : 'shell'
}

function agentName(agent) {
  const type = normalizedAgent(agent)
  return agentLabels[type]
}

class SessionError extends Error {}

async function readError(response) {
  try {
    return (await response.json()).error || response.statusText
  } catch {
    return response.statusText
  }
}

let tunnelFailStreak = 0
let tunnelExpiredShown = false

function showTunnelExpiredBanner() {
  if (tunnelExpiredShown) return
  tunnelExpiredShown = true
  const existing = document.querySelector('#tunnel-expired-banner')
  if (existing) return
  const banner = document.createElement('div')
  banner.id = 'tunnel-expired-banner'
  banner.className = 'tunnel-expired-banner'
  const isApk = Boolean(window.Capacitor) || /DaedalusMobileApp/i.test(navigator.userAgent)
  banner.innerHTML = `<div class="tunnel-expired-copy"><strong>Conexão do túnel expirada</strong><span>O túnel externo atingiu o limite de tempo ou caiu.</span></div><div class="tunnel-expired-actions">${isApk ? '<button type="button" class="primary" data-rescan-qr>Escanear novo QR</button>' : ''}<button type="button" class="secondary" data-retry-tunnel>Reconectar</button></div>`
  document.body.prepend(banner)
  banner.querySelector('[data-rescan-qr]')?.addEventListener('click', () => {
    window.location.href = 'https://localhost/'
  })
  banner.querySelector('[data-retry-tunnel]')?.addEventListener('click', () => {
    tunnelFailStreak = 0
    tunnelExpiredShown = false
    banner.remove()
    scheduleReconnect(true)
    void refreshWorkspace()
  })
}

function clearTunnelExpiredBanner() {
  tunnelFailStreak = 0
  tunnelExpiredShown = false
  document.querySelector('#tunnel-expired-banner')?.remove()
}

async function api(path, options = {}) {
  const controller = new AbortController()
  const timer = window.setTimeout(() => controller.abort(), 14_000)
  try {
    const response = await fetch(`${httpBase}${path}`, {
      ...options,
      signal: options.signal || controller.signal,
      headers: { ...(options.headers || {}), Authorization: `Bearer ${sessionToken}` },
    })
    if (response.status === 401) throw new SessionError(await readError(response))
    if (response.status === 502 || response.status === 504) {
      tunnelFailStreak += 1
      if (tunnelFailStreak >= 2) showTunnelExpiredBanner()
      throw new Error(`Tunnel unavailable (${response.status})`)
    }
    if (!response.ok) throw new Error(await readError(response))
    clearTunnelExpiredBanner()
    return response.status === 204 ? null : response.json()
  } catch (err) {
    if (
      !(err instanceof SessionError) &&
      (err?.name === 'AbortError' || err instanceof TypeError)
    ) {
      tunnelFailStreak += 1
      if (tunnelFailStreak >= 2) showTunnelExpiredBanner()
    }
    throw err
  } finally {
    window.clearTimeout(timer)
  }
}

async function pair() {
  const deviceName = /Android|iPhone|iPad/i.test(navigator.userAgent)
    ? t('device.mobile')
    : t('device.browser')
  const response = await fetch(`${httpBase}/api/pair`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: pairingToken, deviceName }),
  })
  if (!response.ok) throw new SessionError(await readError(response))
  const paired = await response.json()
  sessionToken = paired.sessionToken
  sessionStorage.setItem(SESSION_KEY, sessionToken)
  history.replaceState(null, '', location.pathname)
}

function dropSession() {
  sessionToken = ''
  sessionStorage.removeItem(SESSION_KEY)
  if (reconnectTimer) window.clearTimeout(reconnectTimer)
  reconnectTimer = null
  if (socket) {
    socket.onclose = null
    socket.close()
    socket = null
  }
}

function reconnectDelay() {
  return Math.min(15_000, 1_000 * 2 ** Math.min(reconnectAttempt, 4))
}

function scheduleReconnect(immediate = false) {
  if (!sessionToken || reconnectTimer) return
  const delay = immediate ? 0 : reconnectDelay()
  reconnectAttempt += 1
  reconnectTimer = window.setTimeout(() => {
    reconnectTimer = null
    connectSocket()
  }, delay)
}

async function refreshWorkspace() {
  if (!sessionToken || workspaceSyncing || document.visibilityState === 'hidden') return
  workspaceSyncing = true
  try {
    const [next, board] = await Promise.all([
      api('/api/state'),
      api('/api/orchestration').catch(() => ({ jobs: [] })),
    ])
    state = next
    workers = board.jobs || []
    if (selected && !findChat(selected)) {
      selected = null
      renderHome()
    } else if (!selected) renderWorkspaceList(currentFilter)
  } catch (error) {
    if (error instanceof SessionError) renderSessionLost(error.message)
  } finally {
    workspaceSyncing = false
  }
}

function startRemoteLifecycle() {
  window.setInterval(() => void refreshWorkspace(), WORKSPACE_SYNC_MS)
  // Keep tunnel NAT/idle timers alive while the app is open on mobile.
  window.setInterval(() => {
    if (!sessionToken || document.visibilityState === 'hidden') return
    if (socket && socket.readyState === WebSocket.OPEN) {
      try {
        socket.send(JSON.stringify({ type: 'ping', sessionToken }))
      } catch {}
    } else {
      void api('/api/info').catch(() => {})
    }
  }, 25_000)
  window.addEventListener('online', () => {
    setConnectionState('connecting')
    scheduleReconnect(true)
    void refreshWorkspace()
  })
  window.addEventListener('offline', () => setConnectionState('reconnecting'))
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return
    void refreshWorkspace()
    if (selected && chatView === 'messages') void loadTranscript(selected)
    if (!socket || socket.readyState > WebSocket.OPEN) scheduleReconnect(true)
  })
}

function updateThemeColor() {
  const background = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim()
  const meta = document.querySelector('meta[name="theme-color"]')
  if (meta && background) meta.content = background
}

function applyAppearance(next, shouldRender = true) {
  const languageChanged = next.language !== appearance.language
  const iconChanged = next.appIconTheme !== appearance.appIconTheme
  appearance = { ...appearance, ...next }
  document.documentElement.dataset.theme = appearance.uiTheme
  document.documentElement.dataset.motion = appearance.motionPreference
  document.documentElement.lang = appearance.language
  document.documentElement.style.colorScheme = appearance.colorScheme
  if (iconChanged || !document.querySelector('[data-brand-icon]')) updateBrandAssets()
  updateThemeColor()
  if (terminal) terminal.options.theme = terminalTheme()
  if (languageChanged && rendered && shouldRender) renderCurrentView()
}

function updateBrandAssets() {
  const url = `/brand-icon.png?v=${encodeURIComponent(appearance.appIconTheme)}`
  document.querySelectorAll('[data-brand-icon]').forEach((image) => {
    image.src = url
  })
  document
    .querySelectorAll('[data-brand-favicon], link[rel="apple-touch-icon"]')
    .forEach((link) => {
      link.href = url
    })
}

async function syncAppearance(shouldRender = true) {
  if (appearanceSyncing) return
  appearanceSyncing = true
  try {
    const response = await fetch('/appearance.json', { cache: 'no-store' })
    if (response.ok) applyAppearance(await response.json(), shouldRender)
  } catch {
    updateThemeColor()
  } finally {
    appearanceSyncing = false
  }
}

function startAppearanceSync() {
  window.setInterval(() => void syncAppearance(), APPEARANCE_SYNC_MS)
  window.addEventListener('focus', () => void syncAppearance())
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void syncAppearance()
  })
}

function connectionLabel() {
  return t(`connection.${connectionState}`)
}

function setConnectionState(next) {
  connectionState = next
  document.querySelectorAll('[data-connection]').forEach((pill) => {
    pill.dataset.state = next
    const label = pill.querySelector('[data-connection-label]')
    if (label) label.textContent = connectionLabel()
  })
  updateChatFeedback()
  updateComposer()
  updateQuestionControls()
}

function connectionPill() {
  return `<div class="connection-pill" data-connection data-state="${connectionState}" role="status"><span class="connection-symbol" aria-hidden="true"><span class="connection-icon connection-icon-connecting"><svg viewBox="0 0 24 24"><path d="M20 12a8 8 0 1 1-2.34-5.66"/></svg></span><span class="connection-icon connection-icon-live"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="m8.5 12 2.25 2.25L15.8 9.2"/></svg></span><span class="connection-icon connection-icon-reconnecting"><svg viewBox="0 0 24 24"><path d="M20 11a8 8 0 0 0-14.93-3M4 4v4h4m-4 5a8 8 0 0 0 14.93 3M20 20v-4h-4"/></svg></span></span><span data-connection-label>${escapeHtml(connectionLabel())}</span></div>`
}

function brandMarkup(subtitle) {
  return `<div class="brand"><img class="brand-logo" src="/brand-icon.png?v=${encodeURIComponent(appearance.appIconTheme)}" alt="" data-brand-icon><div><strong>${t('brand.remote')}</strong><span>${escapeHtml(subtitle)}</span></div></div>`
}

function agentBadge(agent) {
  const type = normalizedAgent(agent)
  return `<span class="agent-badge" data-agent="${type}" aria-hidden="true">${escapeHtml(agentLetters[type])}</span>`
}

function agentIconMarkup(agent) {
  const type = normalizedAgent(agent)
  const asset = agentIconAssets[type]
  if (!asset) return agentBadge(agent)
  return `<img class="terminal-icon" src="${asset}" alt="" loading="lazy">`
}

function findChat(ptyId) {
  return state.projects
    .flatMap((project) =>
      (project.chats || []).map((chat) => ({
        ...chat,
        projectName: project.name,
        projectCwd: project.defaultCwd || '',
      })),
    )
    .find((chat) => chat.ptyId === ptyId)
}

function workspaceSections(filter) {
  const groups = new Map((state.groups || []).map((group) => [group.id, group]))
  const query = filter.trim().toLocaleLowerCase(appearance.language)
  const projects = (state.projects || [])
    .map((project) => ({
      ...project,
      chats: (project.chats || []).filter((chat) => {
        const groupName = groups.get(project.groupId)?.name || ''
        return (
          !query ||
          `${groupName} ${project.name} ${chat.name} ${chat.agent}`
            .toLocaleLowerCase(appearance.language)
            .includes(query)
        )
      }),
    }))
    // Without a search, projects with no shared chat still show so an agent can be started there.
    .filter((project) => project.chats.length > 0 || (!query && !readOnly))

  if (!projects.length) {
    const hasChats = (state.projects || []).some((project) => (project.chats || []).length)
    const title = hasChats ? t('home.noMatchesTitle') : t('home.emptyTitle')
    const description = hasChats ? t('home.noMatchesDescription') : t('home.emptyDescription')
    return `<section class="empty-state"><span class="empty-icon">${icons.terminal}</span><h2>${title}</h2><p>${description}</p></section>`
  }

  const byGroup = new Map()
  for (const project of projects) {
    const key = project.groupId || '__ungrouped'
    if (!byGroup.has(key)) byGroup.set(key, [])
    byGroup.get(key).push(project)
  }
  const hasQuery = Boolean(query)

  return [...byGroup.entries()]
    .map(([groupId, groupProjects]) => {
      const group = groups.get(groupId)
      return `<section class="group-block">
      <div class="group-tag"><span>${escapeHtml(group?.name || t('home.ungrouped'))}</span><span class="group-rule"></span></div>
      <div class="group-body">${groupProjects.map((project) => projectBlockMarkup(project, hasQuery)).join('')}</div>
    </section>`
    })
    .join('')
}

function projectBlockMarkup(project, forceOpen) {
  const collapsible = project.chats.length > 1
  const isOpen = !collapsible || forceOpen || openProjects.has(project.id)
  const leadStyle = project.color ? ` style="color:${escapeHtml(project.color)}"` : ''
  return `<div class="project-block">
    <div class="project-row${isOpen ? ' is-open' : ''}"${collapsible ? ` data-toggle="${escapeHtml(project.id)}"` : ''}>
      <span class="project-lead"${leadStyle}>${icons.folder}</span>
      <span class="project-name">${escapeHtml(project.name)}</span>
      <span class="project-meta">${!isOpen ? `<span class="meta-text">${plural('home.chatCount', 'home.chatCountPlural', project.chats.length)}</span>` : ''}${collapsible ? `<span class="chevron">${icons.chevronRight}</span>` : ''}</span>
    </div>
    <div class="terminal-list"${isOpen ? '' : ' hidden'}>${project.chats.map((chat) => terminalRowMarkup(chat)).join('')}${newAgentMarkup(project)}</div>
  </div>`
}

function newAgentMarkup(project) {
  if (readOnly) return ''
  const busy = startingAgent !== null
  const buttons = STARTABLE_AGENTS.map((agent) => {
    const label = agentName(agent)
    const starting =
      startingAgent !== null &&
      startingAgent.projectId === project.id &&
      startingAgent.agent === agent
    return `<button class="new-agent-button" type="button" data-new-agent="${agent}" data-project="${escapeHtml(project.id)}"${busy ? ' disabled' : ''} aria-label="${escapeHtml(t('home.newAgent', { agent: label }))}">${icons.fontLarger}<span>${escapeHtml(starting ? t('home.startingAgent') : label)}</span></button>`
  }).join('')
  const error =
    startAgentError !== null && startAgentError.projectId === project.id
      ? `<p class="new-agent-error" role="alert">${escapeHtml(t('home.startAgentError', { message: startAgentError.message }))}</p>`
      : ''
  const claudeAccounts = Array.isArray(state.claudeAccounts) ? state.claudeAccounts : []
  const accountSelect =
    claudeAccounts.length > 1
      ? `<select class="new-agent-account" data-account-for="${escapeHtml(project.id)}" aria-label="Claude account" style="background:var(--bg);color:var(--fg);border:1px solid var(--border);border-radius:8px;padding:6px 8px;font-size:12px;">${claudeAccounts
          .map((acc) => {
            const label = acc.email || acc.label || 'Default'
            return `<option value="${escapeHtml(acc.configDir || '')}">${escapeHtml(label)}</option>`
          })
          .join('')}</select>`
      : ''
  return `<div class="new-agent">${accountSelect}${buttons}</div>${error}`
}

function projectPtyIds(projectId) {
  const project = (state.projects || []).find((candidate) => candidate.id === projectId)
  return new Set((project?.chats || []).map((chat) => chat.ptyId))
}

async function startAgent(projectId, agent) {
  if (startingAgent) return
  const known = projectPtyIds(projectId)
  const select = workspaceList.querySelector(
    `select.new-agent-account[data-account-for="${CSS.escape(projectId)}"]`,
  )
  const claudeConfigDir = agent === 'claude' && select ? select.value || null : null
  startingAgent = { projectId, agent }
  startAgentError = null
  renderWorkspaceList(currentFilter)
  try {
    await api('/api/open-agent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId, agent, claudeConfigDir }),
    })
    // The desktop creates the terminal; wait for it to appear in the shared workspace.
    const deadline = Date.now() + OPEN_AGENT_TIMEOUT_MS
    while (Date.now() < deadline) {
      await new Promise((resolve) => window.setTimeout(resolve, 1000))
      state = await api('/api/state')
      const project = state.projects.find((candidate) => candidate.id === projectId)
      const created = (project?.chats || []).find((chat) => !known.has(chat.ptyId))
      if (created) {
        startingAgent = null
        if (!selected) openChat(created.ptyId)
        else renderWorkspaceList(currentFilter)
        return
      }
    }
    throw new Error(t('home.startAgentTimeout'))
  } catch (error) {
    if (error instanceof SessionError) {
      startingAgent = null
      renderSessionLost(error.message)
      return
    }
    startAgentError = { projectId, message: error.message }
  }
  startingAgent = null
  renderWorkspaceList(currentFilter)
}

function terminalRowMarkup(chat) {
  const session = chatSession(chat.ptyId)
  const status = session.ended
    ? 'ended'
    : session.needsAnswer
      ? 'question'
      : session.waitingSince
        ? 'working'
        : session.draft
          ? 'draft'
          : ''
  const orchBadge =
    chat.isOrchestrator && chat.orchestrator
      ? `<span class="terminal-orch">${escapeHtml(
          `${t('workers.heading').split(' ')[0] === 'Workers' ? 'Orch' : 'Orq'} ${chat.orchestrator.done}/${chat.orchestrator.total}`,
        )}</span>`
      : ''
  const statusMarkup = status
    ? `<span class="terminal-status" data-status="${status}"><i aria-hidden="true"></i>${t(`home.status.${status}`)}</span>`
    : `<span class="terminal-tag">${escapeHtml(agentName(chat.agent))}</span>`
  const subMarkup = chat.accountEmail
    ? `<span class="terminal-sub">${escapeHtml(chat.accountEmail)}</span>`
    : ''
  return `<button class="terminal-row" type="button" data-chat="${escapeHtml(chat.ptyId)}" aria-label="${escapeHtml(t('home.openChat', { name: chat.name }))}">
    <span class="terminal-lead">${agentIconMarkup(chat.agent)}</span>
    <span class="terminal-copy"><span class="terminal-name">${escapeHtml(chat.name)}</span>${subMarkup}</span>
    ${orchBadge}
    ${statusMarkup}
    <span class="row-icon">${icons.chevronRight}</span>
  </button>`
}

const WORKER_STATUS = {
  running: 'working',
  blocked: 'question',
  queued: 'draft',
}

function workerStatusKey(worker) {
  if (worker.needsApproval) return 'workers.needsApproval'
  if (['running', 'blocked', 'queued', 'done', 'failed'].includes(worker.status))
    return `workers.status.${worker.status}`
  return 'workers.status.stopped'
}

function workerMeta(worker) {
  const parts = []
  if (typeof worker.seconds === 'number') parts.push(`${Math.round(worker.seconds / 60)} min`)
  if (typeof worker.costUsd === 'number') parts.push(`US$ ${worker.costUsd.toFixed(2)}`)
  return parts.join(' · ')
}

let workersExpanded = false

function workersMarkup(filter) {
  if (!workers.length || filter.trim()) return ''
  const rows = workers
    .map((worker) => {
      const status = worker.needsApproval ? 'question' : WORKER_STATUS[worker.status] || 'ended'
      const hint = worker.needsApproval
        ? `<span class="worker-summary">${t('workers.approveOnDesktop')}</span>`
        : worker.summary
          ? `<span class="worker-summary">${escapeHtml(worker.summary)}</span>`
          : ''
      return `<div class="worker-row">
      <span class="terminal-lead">${agentIconMarkup(worker.agent)}</span>
      <span class="worker-body"><span class="terminal-name">${escapeHtml(worker.task || agentName(worker.agent))}</span>${hint}<span class="worker-meta">${escapeHtml(workerMeta(worker))}</span></span>
      <span class="terminal-status" data-status="${status}"><i aria-hidden="true"></i>${t(workerStatusKey(worker))}</span>
    </div>`
    })
    .join('')
  const body = workersExpanded ? `<div class="group-body">${rows}</div>` : ''
  return `<section class="group-block">
    <button class="group-tag workers-toggle" id="workers-toggle" type="button" aria-expanded="${workersExpanded}"><span>${t('workers.title')} (${workers.length})</span><span class="group-rule"></span><span class="workers-chevron" aria-hidden="true">${workersExpanded ? '▾' : '▸'}</span></button>
    ${body}
  </section>`
}

function renderWorkspaceList(filter) {
  currentFilter = filter
  const list = document.querySelector('#workspace-list')
  if (!list) return
  list.innerHTML = workersMarkup(filter) + workspaceSections(filter)
  list.querySelector('#workers-toggle')?.addEventListener('click', () => {
    workersExpanded = !workersExpanded
    renderWorkspaceList(currentFilter)
  })
  list
    .querySelectorAll('[data-chat]')
    .forEach((button) => button.addEventListener('click', () => void openChat(button.dataset.chat)))
  list
    .querySelectorAll('[data-new-agent]')
    .forEach((button) =>
      button.addEventListener(
        'click',
        () => void startAgent(button.dataset.project, button.dataset.newAgent),
      ),
    )
  list.querySelectorAll('[data-toggle]').forEach((row) =>
    row.addEventListener('click', () => {
      const id = row.dataset.toggle
      if (openProjects.has(id)) openProjects.delete(id)
      else openProjects.add(id)
      renderWorkspaceList(currentFilter)
    }),
  )
}

function shouldShowApkBanner() {
  try {
    if (window.Capacitor) return false
    if (/DaedalusMobileApp/i.test(navigator.userAgent)) return false
    if (new URLSearchParams(window.location.search).get('app') === '1') {
      localStorage.setItem('daedalus.remote.hideApkBanner', '1')
      return false
    }
    if (localStorage.getItem('daedalus.remote.hideApkBanner') === '1') return false
    if (window.matchMedia?.('(display-mode: standalone)')?.matches) return false
    if (/iPhone|iPad|iPod/i.test(navigator.userAgent)) return false
    return (
      /Android|Mobi/i.test(navigator.userAgent) ||
      (navigator.maxTouchPoints > 1 && window.innerWidth <= 900)
    )
  } catch {
    return false
  }
}

function renderHome(filter = currentFilter, fromPopState = false) {
  stateView = null
  selected = null
  if (!fromPopState && window.history?.state?.remoteView && window.history?.replaceState) {
    window.history.replaceState({ remoteView: 'home' }, '')
  }
  disposeTerminal()
  stopTranscriptPolling()
  const chatCount = (state.projects || []).reduce(
    (total, project) => total + (project.chats || []).length,
    0,
  )
  const apkBanner = shouldShowApkBanner()
    ? `<div id="apk-banner" style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:12px 14px;margin-bottom:14px;background:#141417;border:1px solid #27272a;border-radius:12px;color:#f4f4f5;">
        <div style="display:flex;flex-direction:column;gap:2px;min-width:0;">
          <strong style="font-size:13px;">App Daedalus para Android</strong>
          <span style="font-size:11px;color:#a1a1aa;">Use em tela cheia com leitor de QR Code (ou continue no navegador).</span>
        </div>
        <div style="display:flex;align-items:center;gap:8px;flex-shrink:0;">
          <a href="https://github.com/Arquim4go/daedalus/releases/latest/download/daedalus-mobile.apk" target="_blank" rel="noopener" style="background:#f97316;color:#09090b;text-decoration:none;font-weight:600;font-size:12px;padding:7px 11px;border-radius:8px;white-space:nowrap;">Baixar APK</a>
          <button id="apk-banner-close" type="button" aria-label="Continuar no navegador" style="background:#27272a;color:#d4d4d8;border:0;border-radius:8px;padding:7px 9px;font-size:12px;cursor:pointer;">✕</button>
        </div>
      </div>`
    : ''
  app.innerHTML = `<div class="app-frame">
    <header class="topbar">${brandMarkup(t('home.workspace'))}${connectionPill()}</header>
    <main class="page home-page">
      ${apkBanner}
      <section class="home-intro"><div><h1>${t('home.title')}</h1><p>${t('home.description')}</p></div><span class="chat-total">${plural('home.activeChats', 'home.activeChatsPlural', chatCount)}</span></section>
      <label class="search-field">${icons.search}<span class="sr-only">${t('home.search')}</span><input id="search" value="${escapeHtml(filter)}" placeholder="${t('home.search')}" autocomplete="off"></label>
      <div id="workspace-list"></div>
    </main>
  </div>`
  rendered = true
  updateBrandAssets()
  renderWorkspaceList(filter)
  document.querySelector('#apk-banner-close')?.addEventListener('click', () => {
    document.querySelector('#apk-banner')?.remove()
    try {
      localStorage.setItem('daedalus.remote.hideApkBanner', '1')
    } catch {}
  })
  const search = document.querySelector('#search')
  search.addEventListener('input', (event) => renderWorkspaceList(event.target.value))
  setConnectionState(connectionState)
}

const LIGHT_ANSI = {
  black: '#1f2328',
  red: '#c0392b',
  green: '#1a7f37',
  yellow: '#9a6700',
  blue: '#0969da',
  magenta: '#8250df',
  cyan: '#1b7c83',
  white: '#3f3f46',
  brightBlack: '#6e7781',
  brightRed: '#cf222e',
  brightGreen: '#1a7f37',
  brightYellow: '#bf8700',
  brightBlue: '#0969da',
  brightMagenta: '#8250df',
  brightCyan: '#1b7c83',
  brightWhite: '#18181b',
}

function readToken(name, fallback) {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return value || fallback
}

function terminalTheme() {
  const base = {
    background: readToken('--bg-sunken', '#101114'),
    foreground: readToken('--fg', '#f3f4f6'),
    cursor: readToken('--accent', '#f3f4f6'),
    cursorAccent: readToken('--bg-sunken', '#101114'),
    selectionBackground: readToken('--accent-ring', 'rgba(59,130,246,0.4)'),
  }
  return appearance.colorScheme === 'light' ? { ...base, ...LIGHT_ANSI } : base
}

function disposeTerminal() {
  if (terminal) terminal.dispose()
  terminal = null
  pendingWrites = []
}

let xtermLoadPromise = null

function loadScriptOnce(src) {
  return new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[src="${src}"]`)
    if (existing) {
      if (existing.dataset.loaded === '1') {
        resolve()
        return
      }
      existing.addEventListener('load', () => resolve(), { once: true })
      existing.addEventListener('error', () => reject(new Error(`Failed to load ${src}`)), {
        once: true,
      })
      return
    }
    const script = document.createElement('script')
    script.src = src
    script.async = true
    script.addEventListener(
      'load',
      () => {
        script.dataset.loaded = '1'
        resolve()
      },
      { once: true },
    )
    script.addEventListener('error', () => reject(new Error(`Failed to load ${src}`)), {
      once: true,
    })
    document.head.appendChild(script)
  })
}

function ensureXtermLoaded() {
  if (window.Terminal) return Promise.resolve()
  if (!xtermLoadPromise) {
    xtermLoadPromise = loadScriptOnce('/vendor/xterm.js')
      .then(() => loadScriptOnce('/vendor/addon-unicode11.js').catch(() => {}))
      .catch((err) => {
        xtermLoadPromise = null
        throw err
      })
  }
  return xtermLoadPromise
}

function mountTerminal() {
  const host = document.querySelector('#terminal-host')
  if (!host) return
  if (!window.Terminal) {
    void ensureXtermLoaded()
      .then(() => {
        if (!terminal && document.querySelector('#terminal-host')) {
          mountTerminal()
        }
      })
      .catch(() => {})
    return
  }
  const instance = new window.Terminal({
    cols: ptySize.cols,
    rows: ptySize.rows,
    scrollback: 5000,
    disableStdin: true,
    cursorBlink: false,
    convertEol: false,
    allowProposedApi: true,
    fontFamily: readToken('--font-mono', 'monospace'),
    fontSize: fontSize || 12,
    theme: terminalTheme(),
  })
  const unicode = window.Unicode11Addon?.Unicode11Addon
  if (unicode) {
    instance.loadAddon(new unicode())
    instance.unicode.activeVersion = '11'
  }
  instance.open(host)
  const helper = host.querySelector('.xterm-helper-textarea')
  if (helper) {
    helper.setAttribute('readonly', 'readonly')
    helper.setAttribute('inputmode', 'none')
  }
  instance.onScroll(() => updateJumpButton())
  terminal = instance
  if (pendingWrites.length) {
    instance.write(pendingWrites.join(''))
    pendingWrites = []
  }
  applyTerminalFit()
  scheduleTerminalFit()
}

function cellMetrics() {
  const screen = document.querySelector('#terminal-host .xterm-screen')
  if (!screen || !terminal || !terminal.cols || !terminal.rows) return null
  const width = screen.clientWidth / terminal.cols
  const height = screen.clientHeight / terminal.rows
  return width > 0 && height > 0 ? { width, height } : null
}

function applyTerminalFit() {
  if (!terminal) return
  const viewport = document.querySelector('#terminal-viewport')
  if (!viewport) return
  const available = viewport.clientWidth
  const availableHeight = viewport.clientHeight
  if (available <= 0) return
  const metrics = cellMetrics()
  const widthRatio = metrics ? metrics.width / terminal.options.fontSize : 0.6
  const heightRatio = metrics ? metrics.height / terminal.options.fontSize : 1.2
  if (autoFitFont) {
    const target = Math.floor(available / (ptySize.cols * widthRatio))
    fontSize = Math.min(FONT_SIZE_MAX, Math.max(FONT_SIZE_MIN, target))
  }
  if (!fontSize) fontSize = 12
  if (terminal.options.fontSize !== fontSize) terminal.options.fontSize = fontSize
  const visibleRows = Math.floor(availableHeight / (fontSize * heightRatio))
  const rows = Math.max(ptySize.rows, Math.min(visibleRows || ptySize.rows, 200))
  if (terminal.cols !== ptySize.cols || terminal.rows !== rows) terminal.resize(ptySize.cols, rows)
  updateJumpButton()
}

function scheduleTerminalFit() {
  window.requestAnimationFrame(() => applyTerminalFit())
}

function setFontSize(next) {
  autoFitFont = false
  fontSize = Math.min(FONT_SIZE_MAX, Math.max(FONT_SIZE_MIN, Math.round(next)))
  localStorage.setItem(FONT_SIZE_KEY, String(fontSize))
  applyTerminalFit()
}

function enableAutoFit() {
  autoFitFont = true
  localStorage.removeItem(FONT_SIZE_KEY)
  applyTerminalFit()
}

function setPtySize(cols, rows) {
  const nextCols = Number(cols) || ptySize.cols
  const nextRows = Number(rows) || ptySize.rows
  if (nextCols === ptySize.cols && nextRows === ptySize.rows) return
  ptySize = { cols: nextCols, rows: nextRows }
  applyTerminalFit()
}

function writeTerminal(text) {
  if (!text) return
  if (!terminal) {
    pendingWrites.push(text)
    return
  }
  terminal.write(text)
}

function resetTerminal(text) {
  const content = text || `\u001b[2m${t('chat.emptyTerminal')}\u001b[0m`
  if (!terminal) {
    pendingWrites = [content]
    return
  }
  terminal.reset()
  terminal.write(content)
  terminal.scrollToBottom()
}

function terminalIsAtBottom() {
  if (!terminal) return true
  const buffer = terminal.buffer.active
  return buffer.viewportY >= buffer.baseY
}

function updateJumpButton() {
  const latest = document.querySelector('#latest')
  if (latest) latest.hidden = terminalIsAtBottom()
}

function scrollTerminalToEnd() {
  if (terminal) terminal.scrollToBottom()
  updateJumpButton()
}

function bindTerminalGestures() {
  const viewport = document.querySelector('#terminal-viewport')
  if (!viewport) return
  let pinchStart = 0
  let pinchFont = 0
  const distance = (touches) =>
    Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY)
  viewport.addEventListener(
    'touchstart',
    (event) => {
      if (event.touches.length !== 2) return
      pinchStart = distance(event.touches)
      pinchFont = fontSize || 12
    },
    { passive: true },
  )
  viewport.addEventListener(
    'touchmove',
    (event) => {
      if (event.touches.length !== 2 || !pinchStart) return
      event.preventDefault()
      setFontSize(pinchFont * (distance(event.touches) / pinchStart))
    },
    { passive: false },
  )
  viewport.addEventListener('touchend', () => {
    pinchStart = 0
  })
}

function subscribeSocket(ptyId) {
  if (socket?.readyState !== WebSocket.OPEN || !socketAuthenticated) return false
  socket.send(JSON.stringify({ type: 'subscribe', sessionToken, ptyId }))
  return true
}

async function loadScrollback(ptyId) {
  if (subscribeSocket(ptyId)) return
  try {
    const data = await api(`/api/scrollback?id=${encodeURIComponent(ptyId)}`)
    if (ptyId !== selected) return
    setPtySize(data.cols, data.rows)
    resetTerminal(data.text || '')
  } catch (error) {
    if (error instanceof SessionError) {
      renderSessionLost(error.message)
      return
    }
    resetTerminal(`${t('state.terminalError')}\r\n${error.message || error}\r\n`)
  }
}

const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|svg|bmp|ico)(?:[#?].*)?$/i
const VIDEO_EXT_RE = /\.(mp4|webm|mov|m4v|mkv|avi|ogv)(?:[#?].*)?$/i
const AUDIO_EXT_RE = /\.(mp3|wav|ogg|m4a|flac|aac)(?:[#?].*)?$/i
const TEXT_PREVIEW_EXT_RE =
  /\.(md|txt|log|json|csv|ts|tsx|js|jsx|py|rs|lua|css|html?|toml|ya?ml|xml|sql|sh)(?:[#?].*)?$/i
const FILE_EXT_RE =
  /\.(png|jpe?g|webp|gif|svg|bmp|ico|mp4|webm|mov|m4v|mkv|avi|ogv|mp3|wav|ogg|m4a|flac|aac|pdf|md|txt|log|json|html?|csv|zip|7z|rar|ts|tsx|js|jsx|py|rs|lua|css|toml|ya?ml|xml|sql|sh)(?:[#?].*)?$/i

function activeRemoteCwd() {
  const current = findChat(selected)
  if (current?.cwd) return current.cwd
  if (current?.projectCwd) return current.projectCwd
  const worker = (state.orchestration?.workers || []).find((w) => w.ptyId === selected)
  return worker?.cwd || ''
}

function remoteFileUrl(filePath, options = {}) {
  const clean = String(filePath ?? '').replace(/&amp;/g, '&')
  const params = new URLSearchParams({
    path: clean,
    cwd: activeRemoteCwd(),
    token: sessionToken || '',
  })
  if (options.thumb) params.set('thumb', '1')
  return `/api/file?${params.toString()}`
}

const imageBlobCache = new Map()
const imageInFlight = new Map()
const imageQueue = []
let activeImageDownloads = 0
let messageImageObserver = null
const MAX_CONCURRENT_IMAGES = 3

function imageCacheKey(url) {
  return String(url || '').replace(/([?&])token=[^&]*/g, '$1token=')
}

function remoteImageCardMarkup(rawPath, altLabel, renderedSet) {
  const cleanPath = String(rawPath ?? '')
    .replace(/&amp;/g, '&')
    .trim()
  const shortName = cleanPath.split(/[/\\]/).pop() || cleanPath
  const baseName = shortName.toLowerCase()
  if (renderedSet) {
    renderedSet.add(cleanPath.toLowerCase())
    if (baseName) renderedSet.add(baseName)
  }
  const thumbUrl = /^https?:\/\//i.test(cleanPath)
    ? cleanPath
    : remoteFileUrl(cleanPath, { thumb: true })
  const fullUrl = /^https?:\/\//i.test(cleanPath) ? cleanPath : remoteFileUrl(cleanPath)
  const cached = imageBlobCache.get(imageCacheKey(thumbUrl))
  const label = altLabel || shortName
  const captionHtml = `<span class="msg-image-caption"><span class="msg-image-caption-name">${escapeHtml(shortName)}</span><span class="msg-image-caption-hint">Toque para ampliar</span></span>`
  if (cached) {
    return `<a class="msg-image-link is-loaded" href="${escapeHtml(fullUrl)}" data-full-src="${escapeHtml(fullUrl)}" data-raw-path="${escapeHtml(cleanPath)}" target="_blank" rel="noopener"><img class="msg-image" src="${escapeHtml(cached)}" alt="${escapeHtml(label)}" />${captionHtml}</a>`
  }
  return `<a class="msg-image-link is-pending" href="${escapeHtml(fullUrl)}" data-remote-src="${escapeHtml(thumbUrl)}" data-full-src="${escapeHtml(fullUrl)}" data-raw-path="${escapeHtml(cleanPath)}" target="_blank" rel="noopener"><span class="msg-image-status">Carregando miniatura… (${escapeHtml(shortName)})</span><img class="msg-image" alt="${escapeHtml(label)}" />${captionHtml}</a>`
}

async function fetchImageBlobWithRetry(url, attempts = 3) {
  const key = imageCacheKey(url)
  if (imageBlobCache.has(key)) return imageBlobCache.get(key)
  if (imageInFlight.has(key)) return imageInFlight.get(key)

  const promise = (async () => {
    let lastErr = null
    for (let i = 0; i < attempts; i += 1) {
      try {
        const controller = new AbortController()
        const timer = window.setTimeout(() => controller.abort(), 25_000)
        const headers = sessionToken ? { Authorization: `Bearer ${sessionToken}` } : {}
        const res = await fetch(url, { headers, signal: controller.signal })
        window.clearTimeout(timer)
        if (res.status === 404 || res.status === 403) {
          const notFound = new Error(`HTTP ${res.status}`)
          notFound.permanent = true
          throw notFound
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const blob = await res.blob()
        if (!blob || blob.size === 0) throw new Error('Empty image')
        const objectUrl = URL.createObjectURL(blob)
        imageBlobCache.set(key, objectUrl)
        return objectUrl
      } catch (err) {
        lastErr = err
        if (err?.permanent) break
        if (i < attempts - 1) {
          await new Promise((r) => window.setTimeout(r, 450 * (i + 1)))
        }
      }
    }
    throw lastErr || new Error('Image load failed')
  })()

  imageInFlight.set(key, promise)
  try {
    return await promise
  } finally {
    imageInFlight.delete(key)
  }
}

function applyLoadedImageToLink(link, blobUrl) {
  if (!link || !link.isConnected) return
  const img = link.querySelector('img.msg-image')
  const status = link.querySelector('.msg-image-status')
  if (img) img.src = blobUrl
  if (status) status.remove()
  link.classList.remove('is-pending', 'is-error')
  link.classList.add('is-loaded')
  link.removeAttribute('data-remote-src')
}

function pumpImageQueue() {
  while (activeImageDownloads < MAX_CONCURRENT_IMAGES && imageQueue.length > 0) {
    const link = imageQueue.shift()
    if (!link || !link.isConnected) continue
    const src = link.getAttribute('data-remote-src')
    if (!src) continue
    const cached = imageBlobCache.get(imageCacheKey(src))
    if (cached) {
      applyLoadedImageToLink(link, cached)
      continue
    }
    if (link.dataset.loading === '1') continue
    link.dataset.loading = '1'
    activeImageDownloads += 1
    fetchImageBlobWithRetry(src)
      .then((blobUrl) => {
        applyLoadedImageToLink(link, blobUrl)
      })
      .catch((err) => {
        if (!link.isConnected) return
        delete link.dataset.loading
        if (err?.permanent) {
          link.style.display = 'none'
          return
        }
        link.classList.remove('is-pending')
        link.classList.add('is-error')
        let status = link.querySelector('.msg-image-status')
        if (!status) {
          status = document.createElement('span')
          status.className = 'msg-image-status'
          link.prepend(status)
        }
        status.textContent = 'Falha ao carregar imagem · Toque para tentar de novo'
      })
      .finally(() => {
        activeImageDownloads = Math.max(0, activeImageDownloads - 1)
        pumpImageQueue()
      })
  }
}

function enqueueImageLink(link, priority = false) {
  if (!link || !link.getAttribute('data-remote-src')) return
  const src = link.getAttribute('data-remote-src')
  const cached = imageBlobCache.get(imageCacheKey(src))
  if (cached) {
    applyLoadedImageToLink(link, cached)
    return
  }
  if (link.dataset.loading === '1' || imageQueue.includes(link)) return
  if (priority) imageQueue.unshift(link)
  else imageQueue.push(link)
  pumpImageQueue()
}

function observePendingImages() {
  if (messageImageObserver) {
    messageImageObserver.disconnect()
    messageImageObserver = null
  }
  const container = document.querySelector('#messages')
  const pending = [...document.querySelectorAll('.msg-image-link[data-remote-src]')]
  if (!pending.length) return

  // Eagerly enqueue the newest 6 images at the bottom so Android WebView never stalls on nested scroll lazy-load.
  const newest = pending.slice(-6).reverse()
  newest.forEach((link) => enqueueImageLink(link, true))

  if ('IntersectionObserver' in window) {
    messageImageObserver = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            messageImageObserver?.unobserve(entry.target)
            enqueueImageLink(entry.target)
          }
        })
      },
      { root: container || null, rootMargin: '600px 0px' },
    )
    pending.forEach((link) => messageImageObserver.observe(link))
  } else {
    pending.forEach((link) => enqueueImageLink(link))
  }
}

function isImagePath(p) {
  return IMAGE_EXT_RE.test(String(p ?? '').trim())
}

function isVideoPath(p) {
  return VIDEO_EXT_RE.test(String(p ?? '').trim())
}

function isAudioPath(p) {
  return AUDIO_EXT_RE.test(String(p ?? '').trim())
}

function isTextPreviewPath(p) {
  return TEXT_PREVIEW_EXT_RE.test(String(p ?? '').trim())
}

function remoteVideoCardMarkup(rawPath, altLabel, renderedSet) {
  const cleanPath = String(rawPath ?? '')
    .replace(/&amp;/g, '&')
    .trim()
  const shortName = cleanPath.split(/[/\\]/).pop() || cleanPath
  const baseName = shortName.toLowerCase()
  if (renderedSet) {
    renderedSet.add(cleanPath.toLowerCase())
    if (baseName) renderedSet.add(baseName)
  }
  const url = /^https?:\/\//i.test(cleanPath) ? cleanPath : remoteFileUrl(cleanPath)
  return `<div class="msg-media-card msg-video-card"><video class="msg-video" controls playsinline preload="metadata" src="${escapeHtml(url)}"></video><div class="msg-media-meta"><span class="msg-media-name">${escapeHtml(altLabel || shortName)}</span><a class="msg-media-open" href="${escapeHtml(url)}" target="_blank" rel="noopener">Abrir</a></div></div>`
}

function remoteAudioCardMarkup(rawPath, altLabel, renderedSet) {
  const cleanPath = String(rawPath ?? '')
    .replace(/&amp;/g, '&')
    .trim()
  const shortName = cleanPath.split(/[/\\]/).pop() || cleanPath
  const baseName = shortName.toLowerCase()
  if (renderedSet) {
    renderedSet.add(cleanPath.toLowerCase())
    if (baseName) renderedSet.add(baseName)
  }
  const url = /^https?:\/\//i.test(cleanPath) ? cleanPath : remoteFileUrl(cleanPath)
  return `<div class="msg-media-card msg-audio-card"><div class="msg-media-meta"><span class="msg-media-name">🎵 ${escapeHtml(altLabel || shortName)}</span><a class="msg-media-open" href="${escapeHtml(url)}" target="_blank" rel="noopener">Abrir</a></div><audio class="msg-audio" controls preload="metadata" src="${escapeHtml(url)}"></audio></div>`
}

function remoteFileCardMarkup(rawPath, altLabel, renderedSet, sizeBytes = 0) {
  const cleanPath = String(rawPath ?? '')
    .replace(/&amp;/g, '&')
    .trim()
  const shortName = cleanPath.split(/[/\\]/).pop() || cleanPath
  const baseName = shortName.toLowerCase()
  if (renderedSet) {
    renderedSet.add(cleanPath.toLowerCase())
    if (baseName) renderedSet.add(baseName)
  }
  const url = /^https?:\/\//i.test(cleanPath) ? cleanPath : remoteFileUrl(cleanPath)
  const ext = (shortName.split('.').pop() || 'ARQ').toUpperCase()
  const canPreview = isTextPreviewPath(cleanPath) || /\.pdf(?:[#?].*)?$/i.test(cleanPath)
  const sizeLabel = sizeBytes > 0 ? ` · ${formatFileSize(sizeBytes)}` : ''
  return `<div class="msg-media-card msg-file-card"><div class="msg-media-meta"><span class="msg-file-badge">${escapeHtml(ext)}</span><span class="msg-media-name">${escapeHtml(altLabel || shortName)}${escapeHtml(sizeLabel)}</span></div><div class="msg-file-actions">${canPreview ? `<button type="button" class="msg-media-btn" data-preview-file="${escapeHtml(url)}" data-preview-name="${escapeHtml(shortName)}" data-preview-path="${escapeHtml(cleanPath)}">Prévia</button>` : ''}<a class="msg-media-open" href="${escapeHtml(url)}" target="_blank" rel="noopener">Baixar</a></div></div>`
}

function remoteMediaMarkup(rawPath, label, renderedSet, sizeBytes = 0) {
  if (isImagePath(rawPath)) return remoteImageCardMarkup(rawPath, label, renderedSet)
  if (isVideoPath(rawPath)) return remoteVideoCardMarkup(rawPath, label, renderedSet)
  if (isAudioPath(rawPath)) return remoteAudioCardMarkup(rawPath, label, renderedSet)
  return remoteFileCardMarkup(rawPath, label, renderedSet, sizeBytes)
}

function isLocalFileHref(href) {
  const s = String(href ?? '').trim()
  if (!s || /^https?:\/\//i.test(s) || /^data:/i.test(s)) return false
  return (
    /^file:\/\//i.test(s) || /^[A-Za-z]:[/\\]/.test(s) || s.startsWith('/') || FILE_EXT_RE.test(s)
  )
}

function resolveVerifiedPath(raw, verifiedMap) {
  let clean = String(raw ?? '')
    .replace(/&amp;/g, '&')
    .trim()
  try {
    clean = decodeURIComponent(clean)
  } catch {}
  if (!verifiedMap || !clean) return clean
  const direct = verifiedMap.get(clean.toLowerCase())
  if (direct) return direct
  const base = clean.split(/[/\\]/).pop()?.toLowerCase()
  if (base && verifiedMap.has(base)) return verifiedMap.get(base)
  return clean
}

function inlineMarkdown(escaped, verifiedMap, renderedSet) {
  return escaped
    .replace(
      /!\[([^\]]*)\]\((?:&lt;([^)]+?)&gt;|([^)\s][^)]*))\)/g,
      (_, alt, bracketedSrc, plainSrc) => {
        const rawSrc = resolveVerifiedPath((bracketedSrc || plainSrc || '').trim(), verifiedMap)
        return remoteImageCardMarkup(rawSrc, alt, renderedSet)
      },
    )
    .replace(
      /\[([^\]]+)\]\((?:&lt;([^)]+?)&gt;|([^)\s][^)]*))\)/g,
      (_, label, bracketedHref, plainHref) => {
        const origHref = (bracketedHref || plainHref || '').trim()
        if (/^https?:\/\//i.test(origHref)) {
          return `<a class="msg-link" href="${escapeHtml(origHref)}" target="_blank" rel="noopener">${label}</a>`
        }
        const rawHref = resolveVerifiedPath(origHref, verifiedMap)
        if (isLocalFileHref(rawHref)) {
          const url = remoteFileUrl(rawHref)
          let preview = ''
          if (isImagePath(rawHref)) preview = remoteImageCardMarkup(rawHref, label, renderedSet)
          else if (isVideoPath(rawHref))
            preview = remoteVideoCardMarkup(rawHref, label, renderedSet)
          else if (isAudioPath(rawHref))
            preview = remoteAudioCardMarkup(rawHref, label, renderedSet)
          return `<a class="msg-file-link" href="${escapeHtml(url)}" target="_blank" rel="noopener">${label}</a>${preview}`
        }
        return label
      },
    )
    .replace(/`([^`]+)`/g, (_, inner) => {
      const resolvedInner = resolveVerifiedPath(inner, verifiedMap)
      if (isLocalFileHref(resolvedInner)) {
        const url = remoteFileUrl(resolvedInner)
        let preview = ''
        if (isImagePath(resolvedInner))
          preview = remoteImageCardMarkup(resolvedInner, inner, renderedSet)
        else if (isVideoPath(resolvedInner))
          preview = remoteVideoCardMarkup(resolvedInner, inner, renderedSet)
        else if (isAudioPath(resolvedInner))
          preview = remoteAudioCardMarkup(resolvedInner, inner, renderedSet)
        return `<a class="msg-file-link" href="${escapeHtml(url)}" target="_blank" rel="noopener"><code>${inner}</code></a>${preview}`
      }
      return `<code>${inner}</code>`
    })
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(
      /(<a\b[^>]*>[\s\S]*?<\/a>|<code\b[^>]*>[\s\S]*?<\/code>|<[^>]+>)|((?:[A-Za-z]:[/\\][\w .\-/\\]+|[\w.\-]+[/\\][\w.\-/\\]+)\.(?:png|jpe?g|webp|gif|svg|bmp|ico))/gi,
      (match, tag, plainImg) => {
        if (tag) return tag
        const orig = String(plainImg ?? '').trim()
        if (!orig || /^https?:\/\//i.test(orig)) return match
        const raw = resolveVerifiedPath(orig, verifiedMap)
        const url = remoteFileUrl(raw)
        return `<a class="msg-file-link" href="${escapeHtml(url)}" target="_blank" rel="noopener"><code>${orig}</code></a>${remoteImageCardMarkup(raw, orig, renderedSet)}`
      },
    )
}

function renderMarkdown(text, verifiedMap, renderedSet) {
  return String(text ?? '')
    .split('```')
    .map((part, index) => {
      if (index % 2 === 1) {
        const body = part.replace(/^[\w-]*\n/, '').replace(/\n$/, '')
        return `<pre class="msg-code">${escapeHtml(body)}</pre>`
      }
      const lines = part.split('\n')
      const blocks = []
      let listType = ''
      const closeList = () => {
        if (listType) blocks.push(`</${listType}>`)
        listType = ''
      }
      for (const line of lines) {
        const item = line.match(/^\s*(?:([-*])|\d+\.)\s+(.+)$/)
        if (item) {
          const type = item[1] ? 'ul' : 'ol'
          if (type !== listType) {
            closeList()
            blocks.push(`<${type}>`)
            listType = type
          }
          blocks.push(`<li>${inlineMarkdown(escapeHtml(item[2]), verifiedMap, renderedSet)}</li>`)
          continue
        }
        closeList()
        if (!line.trim()) continue
        const heading = line.match(/^(#{1,6})\s+(.+)$/)
        if (heading) {
          const tag = heading[1].length < 3 ? 'h3' : 'h4'
          blocks.push(
            `<${tag}>${inlineMarkdown(escapeHtml(heading[2]), verifiedMap, renderedSet)}</${tag}>`,
          )
        } else if (line.startsWith('> ')) {
          blocks.push(
            `<blockquote>${inlineMarkdown(escapeHtml(line.slice(2)), verifiedMap, renderedSet)}</blockquote>`,
          )
        } else blocks.push(`<p>${inlineMarkdown(escapeHtml(line), verifiedMap, renderedSet)}</p>`)
      }
      closeList()
      return blocks.join('')
    })
    .join('')
}

function toolSummary(text) {
  const value = String(text ?? '')
  const separator = value.indexOf(':')
  const name = separator > 0 && separator < 40 ? value.slice(0, separator) : t('chat.toolResult')
  return { name, body: separator > 0 && separator < 40 ? value.slice(separator + 1).trim() : value }
}

function isActiveQuestion(message, index, messages) {
  if (message.role !== 'question' || !message.questions?.length) return false
  if (chatSession().answeredQuestionRevision === transcript?.revision) return false
  return !messages
    .slice(index + 1)
    .some((next) => ['user', 'assistant', 'tool-result', 'question'].includes(next.role))
}

function questionMarkup(message, index, messages) {
  const active = isActiveQuestion(message, index, messages)
  const interactive = active && !readOnly
  const questions = message.questions || []
  const fields = questions
    .map((question, questionIndex) => {
      const type = question.multiSelect ? 'checkbox' : 'radio'
      const options = question.options
        .map((option, optionIndex) => {
          const control = interactive
            ? `<input data-option type="${type}" name="question-${index}-${questionIndex}" value="${optionIndex}">`
            : ''
          return `<label class="question-option${interactive ? '' : ' is-static'}">${control}<span class="question-option-copy"><strong>${escapeHtml(option.label)}</strong>${option.description ? `<small>${escapeHtml(option.description)}</small>` : ''}</span></label>`
        })
        .join('')
      const custom = interactive
        ? `<label class="question-option question-option-custom"><input data-custom-toggle type="${type}" name="question-${index}-${questionIndex}" value="custom"><span class="question-option-copy"><strong>${t('question.other')}</strong><input class="question-custom-input" data-custom-input type="text" maxlength="1000" disabled placeholder="${t('question.otherPlaceholder')}"></span></label>`
        : ''
      return `<fieldset data-question-index="${questionIndex}" data-multi="${String(!!question.multiSelect)}"><legend>${escapeHtml(question.header || t('question.title'))}</legend><p class="question-copy">${escapeHtml(question.question)}</p><div class="question-options">${options}${custom}</div>${question.multiSelect && interactive ? `<small class="question-multiple">${t('question.multiple')}</small>` : ''}</fieldset>`
    })
    .join('')
  const footer = interactive
    ? `<div class="question-actions"><p role="alert" data-question-error></p><button type="submit" disabled><span>${t('question.submit')}</span><i class="chat-spinner" aria-hidden="true"></i></button></div>`
    : `<p class="question-resolved">${t(active && readOnly ? 'question.readOnly' : 'question.answered')}</p>`
  return `<article class="question-card" data-role="question"><form data-question-form data-question-set-id="${escapeHtml(message.questionSetId || '')}" data-message-index="${index}">${fields}${footer}</form></article>`
}

function messageMarkup(message, index, messages) {
  const role = message.role
  if (role === 'question') return questionMarkup(message, index, messages)
  if (role === 'tool' || role === 'tool-result') {
    const { name, body } = toolSummary(message.text)
    const stepMedia = Array.isArray(message.media)
      ? message.media
      : Array.isArray(message.images)
        ? message.images
        : []
    const stepRendered = new Set()
    const stepCards = []
    for (const item of stepMedia) {
      if (!item?.path) continue
      const isVisual = isImagePath(item.path) || isVideoPath(item.path) || isAudioPath(item.path)
      if (!isVisual) continue
      const lowerPath = String(item.path).toLowerCase()
      if (stepRendered.has(lowerPath)) continue
      stepCards.push(
        remoteMediaMarkup(item.path, item.name || item.path, stepRendered, item.size || 0),
      )
    }
    const stepMediaHtml =
      stepCards.length > 0 ? `<div class="msg-attachments">${stepCards.join('')}</div>` : ''
    return `<details class="msg-step" data-role="${escapeHtml(role)}">
      <summary>${escapeHtml(role === 'tool' ? name : t('chat.toolResult'))}</summary>
      <pre>${escapeHtml(body)}</pre>
    </details>${stepMediaHtml}`
  }
  const verifiedImages = Array.isArray(message.images) ? message.images : []
  const verifiedMedia = Array.isArray(message.media) ? message.media : verifiedImages
  const verifiedMap = new Map()
  for (const item of verifiedMedia) {
    if (!item?.path) continue
    verifiedMap.set(String(item.path).toLowerCase(), item.path)
    if (item.name) verifiedMap.set(String(item.name).toLowerCase(), item.path)
  }
  const renderedSet = new Set()
  const bodyHtml = renderMarkdown(message.text, verifiedMap, renderedSet)

  const extraItems = []
  if (Array.isArray(message.attachments)) {
    for (const att of message.attachments) {
      if (!att?.path) continue
      if (att.image || isImagePath(att.path)) {
        extraItems.push(remoteImageCardMarkup(att.path, att.name || 'image', renderedSet))
      } else {
        extraItems.push(
          remoteMediaMarkup(att.path, att.name || att.path, renderedSet, att.size || 0),
        )
      }
    }
  }
  for (const item of verifiedMedia) {
    if (!item?.path) continue
    const lowerPath = String(item.path).toLowerCase()
    const lowerName = String(item.name || '').toLowerCase()
    if (renderedSet.has(lowerPath) || (lowerName && renderedSet.has(lowerName))) continue
    extraItems.push(
      remoteMediaMarkup(item.path, item.name || item.path, renderedSet, item.size || 0),
    )
  }
  const attachmentsHtml =
    extraItems.length > 0 ? `<div class="msg-attachments">${extraItems.join('')}</div>` : ''
  return `<article class="msg" data-role="${escapeHtml(role)}">
    <div class="msg-heading"><span class="msg-role">${escapeHtml(role === 'user' ? t('role.user') : transcript?.agent ? agentName(transcript.agent) : t('role.assistant'))}</span><button class="copy-message" type="button" data-copy-message="${index}" aria-label="${escapeHtml(t('chat.copy'))}">${icons.copy}<span>${escapeHtml(t('chat.copy'))}</span></button></div>
    <div class="msg-body">${bodyHtml}${attachmentsHtml}</div>
  </article>`
}

async function copyText(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // LAN pages may not receive the secure-context Clipboard API; use the selection fallback.
  }
  const textarea = document.createElement('textarea')
  textarea.value = text
  textarea.setAttribute('readonly', '')
  textarea.className = 'clipboard-fallback'
  document.body.appendChild(textarea)
  textarea.select()
  try {
    return document.execCommand?.('copy') === true
  } catch {
    return false
  } finally {
    textarea.remove()
  }
}

function notifyMobileAlert() {
  try {
    navigator.vibrate?.([90, 40, 90])
  } catch {
    // ignore unsupported vibration
  }
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext
    if (!AudioCtx) return
    const ctx = new AudioCtx()
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.type = 'sine'
    osc.frequency.value = 660
    gain.gain.value = 0.04
    osc.connect(gain)
    gain.connect(ctx.destination)
    osc.start()
    osc.stop(ctx.currentTime + 0.14)
    window.setTimeout(() => void ctx.close().catch(() => {}), 250)
  } catch {
    // ignore autoplay restriction
  }
}

function openRemoteImageModal(url, rawPath, previewSrc) {
  let modal = document.querySelector('#remote-image-modal')
  if (modal) modal.remove()
  modal = document.createElement('div')
  modal.id = 'remote-image-modal'
  modal.className = 'remote-image-modal'
  const cachedFull = imageBlobCache.get(imageCacheKey(url))
  const initialSrc = cachedFull || previewSrc || url
  const shortName =
    String(rawPath || url)
      .split(/[/\\]/)
      .pop() ||
    rawPath ||
    'Imagem'
  modal.innerHTML = `<div class="remote-image-bar">
    <span class="remote-image-name" title="${escapeHtml(rawPath || url)}">${escapeHtml(shortName)}</span>
    <span class="remote-image-hd-badge" data-hd-badge>${cachedFull ? 'HD' : 'Carregando HD…'}</span>
    <div class="remote-image-actions">
      <a class="remote-image-btn" href="${escapeHtml(url)}" download="${escapeHtml(shortName)}">Baixar</a>
      ${rawPath ? `<button type="button" class="remote-image-btn" data-copy-path>Caminho</button>` : ''}
      <button type="button" class="remote-image-btn remote-image-close" data-close-img aria-label="Fechar">✕ Fechar</button>
    </div>
  </div>
  <div class="remote-image-stage" data-stage>
    <img class="remote-stage-img" src="${escapeHtml(initialSrc)}" alt="${escapeHtml(rawPath || 'image')}" draggable="false" />
  </div>
  <div class="remote-zoom-bar">
    <button type="button" class="remote-image-btn" data-zoom-out aria-label="Diminuir zoom">−</button>
    <button type="button" class="remote-image-btn" data-zoom-reset>100%</button>
    <button type="button" class="remote-image-btn" data-zoom-in aria-label="Aumentar zoom">+</button>
    <button type="button" class="remote-image-btn" data-zoom-pixel title="Modo Pixel Art nítido">Pixel</button>
  </div>`
  document.body.appendChild(modal)

  const stage = modal.querySelector('[data-stage]')
  const stageImg = modal.querySelector('.remote-stage-img')
  const resetBtn = modal.querySelector('[data-zoom-reset]')
  const pixelBtn = modal.querySelector('[data-zoom-pixel]')
  const hdBadge = modal.querySelector('[data-hd-badge]')

  let scale = 1
  let tx = 0
  let ty = 0
  let pixelated = false
  const MIN_SCALE = 1
  const MAX_SCALE = 12

  function applyTransform() {
    if (scale <= 1.01) {
      scale = 1
      tx = 0
      ty = 0
    }
    stageImg.style.transform = `translate3d(${tx}px, ${ty}px, 0) scale(${scale})`
    if (resetBtn) resetBtn.textContent = `${Math.round(scale * 100)}%`
  }

  function zoomAt(nextScale, clientX, clientY) {
    const clamped = Math.min(MAX_SCALE, Math.max(MIN_SCALE, nextScale))
    if (clamped <= 1.01) {
      scale = 1
      tx = 0
      ty = 0
      applyTransform()
      return
    }
    const rect = stage.getBoundingClientRect()
    const cx = clientX - (rect.left + rect.width / 2)
    const cy = clientY - (rect.top + rect.height / 2)
    const ratio = clamped / scale
    tx = cx - (cx - tx) * ratio
    ty = cy - (cy - ty) * ratio
    scale = clamped
    applyTransform()
  }

  modal.querySelector('[data-zoom-in]').addEventListener('click', () => {
    const r = stage.getBoundingClientRect()
    zoomAt(scale * 1.5, r.left + r.width / 2, r.top + r.height / 2)
  })
  modal.querySelector('[data-zoom-out]').addEventListener('click', () => {
    const r = stage.getBoundingClientRect()
    zoomAt(scale / 1.5, r.left + r.width / 2, r.top + r.height / 2)
  })
  resetBtn.addEventListener('click', () => {
    scale = 1
    tx = 0
    ty = 0
    applyTransform()
  })
  pixelBtn.addEventListener('click', () => {
    pixelated = !pixelated
    stageImg.classList.toggle('is-pixelated', pixelated)
    pixelBtn.classList.toggle('is-active', pixelated)
  })

  // Mouse wheel zoom + mouse drag pan (works on desktop browsers too)
  stage.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault()
      const factor = e.deltaY < 0 ? 1.2 : 1 / 1.2
      zoomAt(scale * factor, e.clientX, e.clientY)
    },
    { passive: false },
  )

  let mouseDown = false
  let lastMx = 0
  let lastMy = 0
  stage.addEventListener('mousedown', (e) => {
    if (scale <= 1) return
    mouseDown = true
    lastMx = e.clientX
    lastMy = e.clientY
  })
  window.addEventListener('mousemove', (e) => {
    if (!mouseDown || !modal.isConnected) return
    tx += e.clientX - lastMx
    ty += e.clientY - lastMy
    lastMx = e.clientX
    lastMy = e.clientY
    applyTransform()
  })
  window.addEventListener('mouseup', () => {
    mouseDown = false
  })

  // Mobile 2-finger pinch-to-zoom, 1-finger drag-to-pan, and double-tap zoom
  let touchMode = 'none'
  let startDist = 0
  let startScale = 1
  let panStartX = 0
  let panStartY = 0
  let lastTapTime = 0
  let movedDuringTouch = false

  function touchDistance(t1, t2) {
    return Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY)
  }

  stage.addEventListener(
    'touchstart',
    (e) => {
      if (e.touches.length === 2) {
        e.preventDefault()
        touchMode = 'pinch'
        movedDuringTouch = true
        startDist = touchDistance(e.touches[0], e.touches[1])
        startScale = scale
      } else if (e.touches.length === 1) {
        movedDuringTouch = false
        touchMode = scale > 1 ? 'pan' : 'tap'
        panStartX = e.touches[0].clientX
        panStartY = e.touches[0].clientY
      }
    },
    { passive: false },
  )

  stage.addEventListener(
    'touchmove',
    (e) => {
      if (touchMode === 'pinch' && e.touches.length === 2) {
        e.preventDefault()
        const dist = touchDistance(e.touches[0], e.touches[1])
        if (startDist > 0) {
          const midX = (e.touches[0].clientX + e.touches[1].clientX) / 2
          const midY = (e.touches[0].clientY + e.touches[1].clientY) / 2
          zoomAt(startScale * (dist / startDist), midX, midY)
        }
      } else if (e.touches.length === 1 && scale > 1) {
        const dx = e.touches[0].clientX - panStartX
        const dy = e.touches[0].clientY - panStartY
        if (Math.hypot(dx, dy) > 4) movedDuringTouch = true
        e.preventDefault()
        tx += dx
        ty += dy
        panStartX = e.touches[0].clientX
        panStartY = e.touches[0].clientY
        applyTransform()
      }
    },
    { passive: false },
  )

  stage.addEventListener('touchend', (e) => {
    if (e.touches.length === 0 && !movedDuringTouch && e.changedTouches.length === 1) {
      const now = Date.now()
      const touch = e.changedTouches[0]
      if (now - lastTapTime < 300) {
        zoomAt(scale > 1.2 ? 1 : 3, touch.clientX, touch.clientY)
        lastTapTime = 0
        return
      }
      lastTapTime = now
    }
    if (e.touches.length === 1 && scale > 1) {
      touchMode = 'pan'
      panStartX = e.touches[0].clientX
      panStartY = e.touches[0].clientY
    } else if (e.touches.length === 0) {
      touchMode = 'none'
    }
  })

  if (!cachedFull && url && url.startsWith('/api/file')) {
    fetchImageBlobWithRetry(url, 3)
      .then((blobUrl) => {
        if (stageImg && modal.isConnected) {
          stageImg.src = blobUrl
          if (hdBadge) hdBadge.textContent = 'HD'
        }
      })
      .catch(() => {
        if (hdBadge && modal.isConnected) hdBadge.textContent = 'Preview'
      })
  }
  if (window.history?.pushState) {
    window.history.pushState({ remoteView: 'image-modal' }, '')
  }
  modal.querySelector('[data-close-img]').addEventListener('click', () => modal.remove())
  const copyBtn = modal.querySelector('[data-copy-path]')
  if (copyBtn) {
    copyBtn.addEventListener('click', async () => {
      await copyText(rawPath)
      copyBtn.textContent = 'Copiado!'
    })
  }
}

function openRemoteFilePreviewModal(url, name, rawPath) {
  document.querySelector('#remote-file-modal')?.remove()
  const modal = document.createElement('div')
  modal.id = 'remote-file-modal'
  modal.className = 'remote-img-modal'
  const isPdf = /\.pdf(?:[#?].*)?$/i.test(name || rawPath || '')
  modal.innerHTML = `<div class="remote-img-bar"><span class="remote-img-title">${escapeHtml(name || rawPath)}</span><div class="remote-img-actions"><a class="msg-media-open" href="${escapeHtml(url)}" target="_blank" rel="noopener">Baixar</a><button type="button" data-close-file>Fechar</button></div></div><div class="remote-file-preview-stage" id="remote-file-preview-stage"><p class="messages-notice">Carregando prévia…</p></div>`
  document.body.appendChild(modal)
  modal.querySelector('[data-close-file]').addEventListener('click', () => modal.remove())
  const stage = modal.querySelector('#remote-file-preview-stage')
  if (isPdf) {
    stage.innerHTML = `<iframe class="remote-pdf-frame" src="${escapeHtml(url)}"></iframe>`
    return
  }
  const headers = sessionToken ? { Authorization: `Bearer ${sessionToken}` } : {}
  fetch(url, { headers })
    .then(async (res) => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const text = await res.text()
      const trimmed =
        text.length > 200_000
          ? `${text.slice(0, 200_000)}\n\n... (arquivo truncado na prévia)`
          : text
      stage.innerHTML = `<pre class="remote-file-preview-pre">${escapeHtml(trimmed)}</pre>`
    })
    .catch((err) => {
      stage.innerHTML = `<p class="messages-notice">Não foi possível carregar a prévia (${escapeHtml(String(err))}).</p>`
    })
}

function bindMessageActions(messages) {
  document.querySelectorAll('[data-preview-file]').forEach((btn) => {
    btn.addEventListener('click', () => {
      openRemoteFilePreviewModal(
        btn.getAttribute('data-preview-file') || '',
        btn.getAttribute('data-preview-name') || '',
        btn.getAttribute('data-preview-path') || '',
      )
    })
  })
  document.querySelectorAll('.msg-image-link').forEach((link) => {
    link.addEventListener('click', (event) => {
      event.preventDefault()
      if (link.classList.contains('is-error')) {
        const remoteSrc = link.getAttribute('data-remote-src') || link.getAttribute('data-full-src')
        if (remoteSrc) {
          link.classList.remove('is-error')
          link.classList.add('is-pending')
          link.setAttribute('data-remote-src', remoteSrc)
          const status = link.querySelector('.msg-image-status')
          if (status) status.textContent = 'Recarregando imagem…'
          enqueueImageLink(link, true)
          return
        }
      }
      const img = link.querySelector('img')
      const fullUrl = link.getAttribute('data-full-src') || link.getAttribute('href') || ''
      const rawPath = link.getAttribute('data-raw-path') || img?.alt || ''
      openRemoteImageModal(fullUrl, rawPath, img?.getAttribute('src') || '')
    })
  })
  observePendingImages()
  document.querySelectorAll('[data-copy-message]').forEach((button) => {
    button.addEventListener('click', async () => {
      const message = messages[Number(button.dataset.copyMessage)]
      if (!message) return
      const copied = await copyText(String(message.text || ''))
      const resultKey = copied ? 'chat.copied' : 'chat.copyFailed'
      button.classList.add(copied ? 'is-copied' : 'is-copy-error')
      button.querySelector('span').textContent = t(resultKey)
      button.setAttribute('aria-label', t(resultKey))
      window.setTimeout(() => {
        if (!button.isConnected) return
        button.classList.remove('is-copied', 'is-copy-error')
        button.querySelector('span').textContent = t('chat.copy')
        button.setAttribute('aria-label', t('chat.copy'))
      }, 1_500)
    })
  })
}

function transcriptNotice(text) {
  return `<p class="messages-notice">${escapeHtml(text)}</p>`
}

function pendingMarkup() {
  return chatSession()
    .pending.filter((item) => !item.confirmed)
    .map(
      (item) =>
        `<article class="msg msg-pending" data-role="user"><span class="msg-role">${t('role.user')} · ${t(item.sending ? 'chat.sending' : 'chat.sent')}</span><div class="msg-body">${renderMarkdown(item.text)}</div></article>`,
    )
    .join('')
}

function renderTranscript() {
  const list = document.querySelector('#messages')
  if (!list) return
  updateChatFeedback()
  if (!transcript) {
    list.innerHTML =
      (transcriptError
        ? transcriptNotice(t('chat.loadFailed'))
        : `<div class="chat-loading" role="status"><span class="chat-spinner" aria-hidden="true"></span><p>${t('chat.loading')}</p><div class="chat-skeleton" aria-hidden="true"><i></i><i></i><i></i></div></div>`) +
      pendingMarkup()
    list.setAttribute('aria-busy', String(!transcriptError))
    return
  }
  list.setAttribute('aria-busy', 'false')
  if (transcript.supported === false) {
    list.innerHTML = transcriptNotice(t('chat.messagesUnsupported'))
    return
  }
  const messages = transcript.messages || []
  const markup = messages.map(messageMarkup).join('') + pendingMarkup()
  const content =
    markup ||
    `<div class="messages-empty"><strong>${t('chat.emptyTitle', { agent: agentName(findChat(selected)?.agent) })}</strong><p>${t(readOnly ? 'chat.messagesEmpty' : 'chat.emptyHint')}</p></div>`
  if (list.dataset.content === content) return
  const nearEnd =
    !list.dataset.content || list.scrollHeight - list.scrollTop - list.clientHeight < 120
  const scrollTop = list.scrollTop
  const expanded = [...list.querySelectorAll('.msg-step')].map((node) => node.open)
  list.innerHTML = content
  list.dataset.content = content
  list.querySelectorAll('.msg-step').forEach((node, index) => {
    node.open = expanded[index] || false
  })
  bindQuestionCards()
  bindMessageActions(messages)
  if (nearEnd) list.scrollTop = list.scrollHeight
  else list.scrollTop = scrollTop
  updateMessagesJump()
}

async function loadTranscript(ptyId) {
  if (ptyId !== selected || chatView !== 'messages' || transcriptRequest) return
  const request = new AbortController()
  transcriptRequest = request
  const timeout = window.setTimeout(() => request.abort(), 12_000)
  const since = transcript?.revision ? `&since=${transcript.revision}` : ''
  try {
    const data = await api(`/api/transcript?id=${encodeURIComponent(ptyId)}${since}`, {
      signal: request.signal,
    })
    if (ptyId !== selected || transcriptRequest !== request) return
    if (data.error) throw new Error(data.error)
    transcriptError = ''
    if (data.unchanged) return
    const previousRevision = transcript?.revision
    transcript = data
    const session = chatSession(ptyId)
    const lastConversation = [...(data.messages || [])]
      .reverse()
      .find((message) => ['user', 'assistant', 'question'].includes(message.role))
    if (
      previousRevision &&
      data.revision !== previousRevision &&
      (lastConversation?.role === 'assistant' || lastConversation?.role === 'question')
    ) {
      notifyMobileAlert()
    }
    if (!session.waitingSince && lastConversation?.role === 'user')
      session.waitingSince = Date.now()
    const lastQuestionIndex = (data.messages || [])
      .map((message) => message.role)
      .lastIndexOf('question')
    session.needsAnswer =
      lastQuestionIndex >= 0 &&
      session.answeredQuestionRevision !== data.revision &&
      !data.messages
        .slice(lastQuestionIndex + 1)
        .some((message) => ['user', 'assistant', 'tool-result', 'question'].includes(message.role))
    if (session.controlNotice && data.revision !== previousRevision) session.controlNotice = ''
    if (
      session.waitingForAssistantAfter != null &&
      data.messages
        .slice(session.waitingForAssistantAfter)
        .some((message) => message.role === 'assistant')
    ) {
      session.waitingForAssistantAfter = null
      session.waitingSince = 0
    }
    const messages = data.messages || []
    const normalizeText = (value) =>
      String(value || '')
        .replace(/\r\n/g, '\n')
        .trim()
    for (const pending of session.pending) {
      const target = normalizeText(pending.text)
      const indexed = messages.map((message, index) => ({ ...message, index }))
      const exactMatches = indexed.filter(
        (message) => message.role === 'user' && normalizeText(message.text) === target,
      )
      const matches = exactMatches.length
        ? exactMatches
        : target
          ? indexed.filter(
              (message) => message.role === 'user' && normalizeText(message.text).includes(target),
            )
          : []
      const match = matches[pending.occurrence] || matches[matches.length - 1]
      if (match) {
        pending.confirmed = true
        pending.answered = messages
          .slice(match.index + 1)
          .some((message) => message.role === 'assistant')
      } else if (
        !pending.sending &&
        ((typeof pending.baselineCount === 'number' && messages.length > pending.baselineCount) ||
          (pending.baselineRevision != null &&
            data.revision !== pending.baselineRevision &&
            Date.now() - (pending.sentAt || 0) > 15_000))
      ) {
        pending.confirmed = true
        pending.answered = true
      }
    }
    session.pending = session.pending.filter((item) => !item.answered || item.sending)
    if (
      !session.pending.length &&
      session.waitingForAssistantAfter == null &&
      lastConversation?.role !== 'user'
    )
      session.waitingSince = 0
    renderTranscript()
  } catch (error) {
    if (ptyId !== selected || transcriptRequest !== request) return
    if (error instanceof SessionError) {
      renderSessionLost(error.message)
      return
    }
    transcriptError =
      error.name === 'AbortError' ? t('chat.loadTimeout') : error.message || String(error)
    renderTranscript()
  } finally {
    window.clearTimeout(timeout)
    if (transcriptRequest === request) transcriptRequest = null
    updateChatFeedback()
    updateComposer()
  }
}

function updateMessagesJump() {
  const list = document.querySelector('#messages')
  const button = document.querySelector('#messages-latest')
  if (list && button) button.hidden = list.scrollHeight - list.scrollTop - list.clientHeight < 120
}

function updateChatFeedback() {
  const feedback = document.querySelector('#chat-feedback')
  if (!feedback || !selected) return
  const session = chatSession()
  const slow = session.waitingSince && Date.now() - session.waitingSince > 20_000
  let key = 'chat.synced'
  if (!transcript) key = 'chat.loading'
  if (session.waitingSince) key = slow ? 'chat.waitingLong' : 'chat.waiting'
  if (session.sending) key = 'chat.sending'
  if (session.controlNotice) key = session.controlNotice
  if (connectionState !== 'live') key = 'chat.reconnecting'
  if (transcriptError) key = 'chat.loadFailed'
  if (session.ended) key = 'chat.sessionEnded'
  feedback.dataset.busy = String(
    transcript?.supported !== false &&
      !session.ended &&
      !transcriptError &&
      (session.sending || !!session.waitingSince || !transcript || connectionState !== 'live'),
  )
  feedback.querySelector('[data-feedback-text]').textContent = t(key, {
    agent: agentName(findChat(selected)?.agent),
  })
  const retry = feedback.querySelector('[data-retry]')
  retry.hidden = !transcriptError
  retry.disabled = !!transcriptRequest
  feedback.querySelector('[data-open-terminal]').hidden =
    !slow && !session.ended && transcript?.supported !== false
  const interrupt = feedback.querySelector('[data-interrupt]')
  interrupt.hidden =
    !session.waitingSince ||
    session.ended ||
    readOnly ||
    connectionState !== 'live' ||
    !supportsMessages()
  interrupt.disabled = interrupt.dataset.sending === 'true'
  const detail = feedback.querySelector('[data-feedback-detail]')
  detail.hidden = !transcriptError
  detail.querySelector('code').textContent = transcriptError
}

function bindQuestionCards() {
  document.querySelectorAll('[data-question-form]').forEach((form) => {
    const submit = form.querySelector('button[type="submit"]')
    if (!submit) return
    const fieldAnswered = (field) => {
      const customToggle = field.querySelector('[data-custom-toggle]')
      const customInput = field.querySelector('[data-custom-input]')
      return (
        !!field.querySelector('[data-option]:checked') ||
        (customToggle?.checked && !!customInput?.value.trim())
      )
    }
    const update = () => {
      submit.disabled =
        connectionState !== 'live' ||
        form.dataset.sending === 'true' ||
        [...form.querySelectorAll('fieldset')].some((field) => !fieldAnswered(field))
    }
    form.addEventListener('change', (event) => {
      const field = event.target.closest('fieldset')
      if (field) {
        const customToggle = field.querySelector('[data-custom-toggle]')
        const customInput = field.querySelector('[data-custom-input]')
        if (event.target === customToggle && customToggle.checked) {
          field.querySelectorAll('[data-option]').forEach((input) => (input.checked = false))
          customInput.disabled = false
          customInput.focus()
        } else if (event.target.matches('[data-option]') && event.target.checked) {
          customToggle.checked = false
          customInput.disabled = true
        }
      }
      update()
    })
    form.querySelectorAll('[data-custom-input]').forEach((input) =>
      input.addEventListener('input', () => {
        const toggle = input.closest('fieldset').querySelector('[data-custom-toggle]')
        if (!toggle.checked) toggle.checked = true
        update()
      }),
    )
    form.addEventListener('submit', async (event) => {
      event.preventDefault()
      if (submit.disabled || form.dataset.sending === 'true') return
      const ptyId = selected
      const questionSetId = form.dataset.questionSetId
      const questionRevision = transcript?.revision ?? 0
      const assistantStart = transcript?.messages?.length ?? 0
      const selections = [...form.querySelectorAll('fieldset')].map((field) =>
        [...field.querySelectorAll('[data-option]:checked')].map((input) => Number(input.value)),
      )
      const customAnswers = [...form.querySelectorAll('fieldset')].map((field) => {
        const toggle = field.querySelector('[data-custom-toggle]')
        return toggle?.checked ? field.querySelector('[data-custom-input]').value.trim() : null
      })
      form.dataset.sending = 'true'
      form.querySelectorAll('input').forEach((input) => (input.disabled = true))
      submit.disabled = true
      submit.classList.add('is-loading')
      form.querySelector('[data-question-error]').textContent = ''
      const request = new AbortController()
      const timeout = window.setTimeout(() => request.abort(), 20_000)
      try {
        await api('/api/question-answer', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ptyId, questionSetId, selections, customAnswers }),
          signal: request.signal,
        })
        const session = chatSession(ptyId)
        session.answeredQuestionRevision = questionRevision
        session.needsAnswer = false
        session.waitingForAssistantAfter = assistantStart
        session.waitingSince = Date.now()
        if (selected === ptyId) {
          const list = document.querySelector('#messages')
          if (list) delete list.dataset.content
          renderTranscript()
          updateChatFeedback()
          void loadTranscript(ptyId)
        }
      } catch (error) {
        if (error instanceof SessionError) {
          renderSessionLost(error.message)
          return
        }
        form.dataset.sending = 'false'
        form.querySelectorAll('input').forEach((input) => (input.disabled = false))
        form.querySelectorAll('fieldset').forEach((field) => {
          const toggle = field.querySelector('[data-custom-toggle]')
          const customInput = field.querySelector('[data-custom-input]')
          if (customInput) customInput.disabled = !toggle.checked
        })
        submit.classList.remove('is-loading')
        form.querySelector('[data-question-error]').textContent = t('question.sendError', {
          message:
            error.name === 'AbortError' || error instanceof TypeError
              ? t('question.sendUncertain')
              : error.message || error,
        })
        update()
      } finally {
        window.clearTimeout(timeout)
      }
    })
    update()
  })
}

function updateQuestionControls() {
  document.querySelectorAll('[data-question-form]').forEach((form) => {
    const submit = form.querySelector('button[type="submit"]')
    if (!submit) return
    submit.disabled =
      connectionState !== 'live' ||
      form.dataset.sending === 'true' ||
      [...form.querySelectorAll('fieldset')].some((field) => {
        const customToggle = field.querySelector('[data-custom-toggle]')
        const customInput = field.querySelector('[data-custom-input]')
        return (
          !field.querySelector('[data-option]:checked') &&
          !(customToggle?.checked && customInput?.value.trim())
        )
      })
  })
}

function stopTranscriptPolling() {
  if (transcriptTimer) window.clearInterval(transcriptTimer)
  transcriptTimer = null
  transcriptRequest?.abort()
  transcriptRequest = null
}

function startTranscriptPolling() {
  stopTranscriptPolling()
  const ptyId = selected
  void loadTranscript(ptyId)
  transcriptTimer = window.setInterval(() => {
    if (document.visibilityState !== 'visible' || chatView !== 'messages') return
    void loadTranscript(ptyId)
  }, TRANSCRIPT_POLL_MS)
}

function setChatView(next) {
  if (chatView === next) return
  chatView = next
  localStorage.setItem(CHAT_VIEW_KEY, next)
  renderChat()
}

function composerMarkup() {
  if (readOnly)
    return `<aside class="read-only-notice">${icons.info}<p>${t('chat.readOnly')}</p></aside>`
  const isChatMode = String(selected || '').startsWith('chat:')
  const placeholder = supportsMessages()
    ? t('chat.agentPlaceholder', { agent: agentName(findChat(selected)?.agent) })
    : t('chat.sendPlaceholder')
  return `<div class="composer-wrap"><div class="remote-attachments" id="remote-attachments"></div><form class="composer" id="composer">
    ${isChatMode ? `<input type="file" id="remote-upload" multiple hidden /><button class="attach-button" id="remote-attach-btn" type="button" title="Anexar foto/arquivo" aria-label="Anexar foto/arquivo">📎</button>` : ''}
    <label class="sr-only" for="message">${escapeHtml(placeholder)}</label><textarea id="message" rows="1" autocomplete="off" aria-describedby="composer-error composer-hint" placeholder="${escapeHtml(placeholder)}">${escapeHtml(chatSession().draft)}</textarea>
    <button class="send-button" type="submit" aria-label="${t('chat.send')}"><span class="send-icon">${icons.send}</span><span class="send-loader" aria-hidden="true"></span></button>
    <p class="composer-error" id="composer-error" role="alert"></p><p class="composer-hint" id="composer-hint">${t('chat.mobileHint')}</p>
  </form></div>`
}

function viewSwitchMarkup(isChatMode = false) {
  const option = (view, label) =>
    `<button type="button" data-view="${view}"${chatView === view ? ' class="is-active" aria-pressed="true"' : ' aria-pressed="false"'}>${escapeHtml(label)}</button>`
  return `<div class="view-switch" role="group" aria-label="${t('chat.viewLabel')}">${option('messages', t('chat.viewMessages'))}${isChatMode ? '' : option('terminal', t('chat.viewTerminal'))}${option('files', 'Arquivos')}</div>`
}

function formatFileSize(bytes) {
  if (!bytes) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

async function loadRemoteFiles(sub = '') {
  const cwd = activeRemoteCwd()
  remoteFilesSub = sub
  remoteFilesError = ''
  remoteFilesEntries = null
  renderRemoteFiles()
  if (!cwd) {
    remoteFilesError = 'Pasta do projeto indisponível.'
    renderRemoteFiles()
    return
  }
  try {
    const data = await api(
      `/api/files?cwd=${encodeURIComponent(cwd)}&sub=${encodeURIComponent(sub)}`,
    )
    remoteFilesEntries = data.entries || []
  } catch (err) {
    remoteFilesError = err.message || 'Falha ao listar arquivos.'
  }
  renderRemoteFiles()
}

function renderRemoteFiles() {
  const host = document.querySelector('#remote-files-list')
  if (!host) return
  if (remoteFilesError) {
    host.innerHTML = `<p class="messages-notice">${escapeHtml(remoteFilesError)}</p>`
    return
  }
  if (!remoteFilesEntries) {
    host.innerHTML = `<p class="messages-notice">Carregando arquivos...</p>`
    return
  }
  const upRow = remoteFilesSub
    ? `<button type="button" class="remote-file-row" data-dir-up><span>📁 ..</span><span>Voltar</span></button>`
    : ''
  const rows = remoteFilesEntries
    .map((entry) => {
      if (entry.isDir) {
        const nextSub = remoteFilesSub ? `${remoteFilesSub}/${entry.name}` : entry.name
        return `<button type="button" class="remote-file-row" data-dir="${escapeHtml(nextSub)}"><span>📁 ${escapeHtml(entry.name)}</span><span>Pasta</span></button>`
      }
      const url = remoteFileUrl(entry.path)
      return `<a class="remote-file-row" href="${escapeHtml(url)}" target="_blank" rel="noopener" data-file-path="${escapeHtml(entry.path)}" data-is-image="${entry.isImage ? '1' : '0'}"><span>${entry.isImage ? '🖼️' : '📄'} ${escapeHtml(entry.name)}</span><span>${escapeHtml(formatFileSize(entry.size))}</span></a>`
    })
    .join('')
  host.innerHTML = upRow + (rows || `<p class="messages-notice">Pasta vazia.</p>`)
  const upBtn = host.querySelector('[data-dir-up]')
  if (upBtn) {
    upBtn.addEventListener('click', () => {
      const parts = remoteFilesSub.split('/').filter(Boolean)
      parts.pop()
      void loadRemoteFiles(parts.join('/'))
    })
  }
  host.querySelectorAll('[data-dir]').forEach((btn) => {
    btn.addEventListener('click', () => void loadRemoteFiles(btn.dataset.dir))
  })
  host.querySelectorAll('[data-is-image="1"]').forEach((link) => {
    link.addEventListener('click', (e) => {
      e.preventDefault()
      openRemoteImageModal(link.getAttribute('href') || '', link.dataset.filePath || '')
    })
  })
}

function filesPaneMarkup() {
  return `</header><div class="remote-files-wrap" id="remote-files-list"></div>`
}

function terminalPaneMarkup() {
  return `<div class="terminal-tools">
      <button class="icon-button tool-button" id="font-smaller" type="button" aria-label="${t('chat.fontSmaller')}">${icons.fontSmaller}</button>
      <button class="icon-button tool-button" id="font-larger" type="button" aria-label="${t('chat.fontLarger')}">${icons.fontLarger}</button>
      <button class="icon-button tool-button" id="font-fit" type="button" aria-label="${t('chat.fitWidth')}">${icons.fitWidth}</button>
    </div>
  </header>
  <div class="terminal-viewport" id="terminal-viewport"><div class="terminal-host" id="terminal-host"></div></div>
  <button class="jump-latest" id="latest" type="button" hidden>${icons.arrowDown}<span>${t('chat.jumpLatest')}</span></button>`
}

function messagesPaneMarkup() {
  return `</header>
  <div class="chat-feedback" id="chat-feedback" data-busy="true"><div class="chat-feedback-line" role="status"><span class="chat-spinner" aria-hidden="true"></span><span data-feedback-text>${t('chat.loading')}</span></div><button class="interrupt-button" type="button" data-interrupt hidden>${icons.stop}<span>${t('chat.interrupt')}</span></button><button type="button" data-retry hidden>${t('common.reload')}</button><button type="button" data-open-terminal hidden>${t('chat.viewTerminal')}</button><details data-feedback-detail hidden><summary>${t('common.details')}</summary><code></code></details></div>
  <div class="messages" id="messages" role="region" aria-label="${t('chat.viewMessages')}" aria-busy="true"></div>
  <button class="jump-latest" id="messages-latest" type="button" hidden>${icons.arrowDown}<span>${t('chat.jumpLatest')}</span></button>`
}

function renderChat() {
  const chat = findChat(selected)
  if (!chat) {
    selected = null
    renderHome()
    return
  }
  stateView = null
  disposeTerminal()
  stopTranscriptPolling()
  const isChatMode = String(selected || '').startsWith('chat:')
  const showFiles = chatView === 'files'
  const showTerminal = !isChatMode && chatView === 'terminal'
  app.innerHTML = `<div class="app-frame chat-frame">
    <header class="topbar chat-topbar"><button class="icon-button back-button" id="back" type="button" aria-label="${t('common.back')}">${icons.arrowLeft}</button><div class="chat-title"><strong>${escapeHtml(chat.name)}</strong><span>${escapeHtml(t('chat.context', { project: chat.projectName || t('home.workspace'), agent: agentName(chat.agent) }))}</span></div>${connectionPill()}</header>
    <main class="page chat-page"><section class="terminal-shell" data-view="${showFiles ? 'files' : showTerminal ? 'terminal' : 'messages'}">
      <header class="terminal-heading">${viewSwitchMarkup(isChatMode)}
      ${showFiles ? filesPaneMarkup() : showTerminal ? terminalPaneMarkup() : messagesPaneMarkup()}
    </section>${composerMarkup()}</main>
  </div>`
  rendered = true
  document.querySelector('#back').addEventListener('click', () => {
    disposeTerminal()
    stopTranscriptPolling()
    renderHome()
  })
  app
    .querySelectorAll('.view-switch [data-view]')
    .forEach((button) => button.addEventListener('click', () => setChatView(button.dataset.view)))
  if (!readOnly) bindComposer()
  setConnectionState(connectionState)
  if (showFiles) {
    void loadRemoteFiles(remoteFilesSub)
    return
  }
  if (showTerminal) {
    document.querySelector('#latest').addEventListener('click', () => scrollTerminalToEnd())
    document
      .querySelector('#font-smaller')
      .addEventListener('click', () => setFontSize((fontSize || 12) - 1))
    document
      .querySelector('#font-larger')
      .addEventListener('click', () => setFontSize((fontSize || 12) + 1))
    document.querySelector('#font-fit').addEventListener('click', () => enableAutoFit())
    mountTerminal()
    bindTerminalGestures()
    void loadScrollback(selected)
    return
  }
  renderTranscript()
  subscribeSocket(selected)
  document
    .querySelector('#messages')
    .addEventListener('scroll', updateMessagesJump, { passive: true })
  document.querySelector('#messages-latest').addEventListener('click', () => {
    const list = document.querySelector('#messages')
    list.scrollTop = list.scrollHeight
    updateMessagesJump()
  })
  document.querySelector('[data-retry]').addEventListener('click', () => {
    void loadTranscript(selected)
    updateChatFeedback()
  })
  document
    .querySelector('[data-open-terminal]')
    .addEventListener('click', () => setChatView('terminal'))
  document.querySelector('[data-interrupt]').addEventListener('click', async (event) => {
    const button = event.currentTarget
    const ptyId = selected
    const session = chatSession(ptyId)
    if (button.dataset.sending === 'true' || connectionState !== 'live') return
    button.dataset.sending = 'true'
    updateChatFeedback()
    try {
      await api('/api/agent-control', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ptyId, action: 'interrupt' }),
      })
      session.waitingSince = 0
      session.waitingForAssistantAfter = null
      session.controlNotice = 'chat.interruptSent'
    } catch (error) {
      if (error instanceof SessionError) {
        renderSessionLost(error.message)
        return
      }
      session.error = t('chat.interruptError', { message: error.message || error })
      updateComposer()
    } finally {
      button.dataset.sending = 'false'
      if (selected === ptyId) updateChatFeedback()
    }
  })
  startTranscriptPolling()
}

function updateComposer() {
  const form = document.querySelector('#composer')
  if (!form || !selected) return
  const session = chatSession()
  const input = form.querySelector('#message')
  const button = form.querySelector('.send-button')
  input.readOnly = session.sending || session.ended
  // With an empty box the button doubles as "send now" for a message Claude
  // Code queued while busy (its ctrl+x ctrl+s, which a phone cannot type).
  const sendNow = !input.value.trim() && canSendNow()
  const hasAttachments = (session.attachments || []).length > 0
  button.disabled =
    session.sending ||
    session.ended ||
    connectionState !== 'live' ||
    (!input.value.trim() && !hasAttachments && !sendNow) ||
    (chatView === 'messages' && supportsMessages() && !transcript && !sendNow)
  button.classList.toggle('is-loading', session.sending)
  button.setAttribute('aria-label', t(session.sending ? 'chat.sending' : 'chat.send'))
  form.setAttribute('aria-busy', String(session.sending))
  form.querySelector('#composer-error').textContent = session.error
}

const SEND_NOW_DOUBLE_TAP_MS = 2_000

function canSendNow(ptyId = selected) {
  return !readOnly && findChat(ptyId)?.agent === 'claude'
}

async function sendQueuedNow(ptyId, session) {
  const now = Date.now()
  if (now - (session.sendNowArmedAt || 0) > SEND_NOW_DOUBLE_TAP_MS) {
    session.sendNowArmedAt = now
    session.controlNotice = 'chat.sendNowArmed'
    updateChatFeedback()
    window.setTimeout(() => {
      if (session.controlNotice !== 'chat.sendNowArmed') return
      session.controlNotice = ''
      if (selected === ptyId) updateChatFeedback()
    }, SEND_NOW_DOUBLE_TAP_MS)
    return
  }
  session.sendNowArmedAt = 0
  session.sending = true
  session.error = ''
  updateComposer()
  try {
    await api('/api/agent-control', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ptyId, action: 'send_now' }),
    })
    session.controlNotice = 'chat.sendNowSent'
    void loadTranscript(ptyId)
  } catch (error) {
    if (error instanceof SessionError) {
      renderSessionLost(error.message)
      return
    }
    session.error = t('chat.sendNowError', { message: error.message || error })
  } finally {
    session.sending = false
    if (selected === ptyId) {
      updateComposer()
      updateChatFeedback()
    }
  }
}

function bindComposer() {
  const form = document.querySelector('#composer')
  const input = document.querySelector('#message')
  const ptyId = selected
  const session = chatSession(ptyId)
  const autoGrow = () => {
    input.style.height = 'auto'
    input.style.height = `${Math.min(input.scrollHeight, 128)}px`
  }
  input.addEventListener('input', () => {
    session.draft = input.value
    persistDraft(ptyId, session.draft)
    session.error = ''
    updateComposer()
    const renderRemoteAttachments = () => {
      const host = document.querySelector('#remote-attachments')
      if (!host) return
      const list = session.attachments || []
      host.innerHTML = list
        .map(
          (att, i) =>
            `<span class="remote-attach-chip">${att.image ? '🖼️' : '📎'} ${escapeHtml(att.name)} <button type="button" data-rm-att="${i}">×</button></span>`,
        )
        .join('')
      host.querySelectorAll('[data-rm-att]').forEach((btn) => {
        btn.addEventListener('click', () => {
          session.attachments.splice(Number(btn.dataset.rmAtt), 1)
          renderRemoteAttachments()
          updateComposer()
        })
      })
    }
    const attachBtn = document.querySelector('#remote-attach-btn')
    const fileInput = document.querySelector('#remote-upload')
    if (attachBtn && fileInput) {
      attachBtn.addEventListener('click', () => fileInput.click())
      fileInput.addEventListener('change', async () => {
        const files = Array.from(fileInput.files || [])
        fileInput.value = ''
        if (!files.length) return
        session.attachments = session.attachments || []
        for (const file of files) {
          try {
            const dataUrl = await new Promise((resolve, reject) => {
              const reader = new FileReader()
              reader.onload = () => resolve(String(reader.result || ''))
              reader.onerror = () => reject(reader.error)
              reader.readAsDataURL(file)
            })
            const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1)
            const saved = await api('/api/upload', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ name: file.name || 'upload.png', data: base64 }),
            })
            session.attachments.push(saved)
          } catch (err) {
            session.error = err.message || 'Falha no upload.'
          }
        }
        renderRemoteAttachments()
        updateComposer()
      })
    }
    renderRemoteAttachments()
    autoGrow()
  })
  input.addEventListener('focus', () => {
    window.scrollTo(0, 0)
    window.requestAnimationFrame(() => scrollTerminalToEnd())
  })
  const renderRemoteAttachments = () => {
    const host = document.querySelector('#remote-attachments')
    if (!host) return
    const list = session.attachments || []
    host.innerHTML = list
      .map(
        (att, i) =>
          `<span class="remote-attach-chip">${att.image ? '🖼️' : '📎'} ${escapeHtml(att.name)} <button type="button" data-rm-att="${i}">×</button></span>`,
      )
      .join('')
    host.querySelectorAll('[data-rm-att]').forEach((btn) => {
      btn.addEventListener('click', () => {
        session.attachments.splice(Number(btn.dataset.rmAtt), 1)
        renderRemoteAttachments()
        updateComposer()
      })
    })
  }
  const attachBtn = document.querySelector('#remote-attach-btn')
  const fileInput = document.querySelector('#remote-upload')
  if (attachBtn && fileInput) {
    attachBtn.addEventListener('click', () => fileInput.click())
    fileInput.addEventListener('change', async () => {
      const files = Array.from(fileInput.files || [])
      fileInput.value = ''
      if (!files.length) return
      session.attachments = session.attachments || []
      for (const file of files) {
        try {
          const dataUrl = await new Promise((resolve, reject) => {
            const reader = new FileReader()
            reader.onload = () => resolve(String(reader.result || ''))
            reader.onerror = () => reject(reader.error)
            reader.readAsDataURL(file)
          })
          const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1)
          const saved = await api('/api/upload', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: file.name || 'upload.png', data: base64 }),
          })
          session.attachments.push(saved)
        } catch (err) {
          session.error = err.message || 'Falha no upload.'
        }
      }
      renderRemoteAttachments()
      updateComposer()
    })
  }
  renderRemoteAttachments()
  autoGrow()
  updateComposer()
  input.addEventListener('keydown', (event) => {
    if (
      event.key === 'Enter' &&
      !event.shiftKey &&
      !event.isComposing &&
      !window.matchMedia('(pointer: coarse)').matches
    ) {
      event.preventDefault()
      form.requestSubmit()
    }
  })
  form.addEventListener('submit', async (event) => {
    event.preventDefault()
    const text = input.value.trim()
    const outgoingAttachments = [...(session.attachments || [])]
    if (
      !text &&
      !outgoingAttachments.length &&
      canSendNow(ptyId) &&
      !session.sending &&
      connectionState === 'live'
    ) {
      await sendQueuedNow(ptyId, session)
      return
    }
    if (
      (!text && !outgoingAttachments.length) ||
      session.sending ||
      session.ended ||
      connectionState !== 'live' ||
      (chatView === 'messages' && supportsMessages() && !transcript)
    )
      return
    session.sending = true
    session.error = ''
    const normalizeText = (value) =>
      String(value || '')
        .replace(/\r\n/g, '\n')
        .trim()
    const normalizedText = normalizeText(text)
    const pending = {
      text,
      sending: true,
      sentAt: Date.now(),
      baselineCount: (transcript?.messages || []).length,
      baselineRevision: transcript?.revision ?? null,
      occurrence:
        (transcript?.messages || []).filter(
          (message) => message.role === 'user' && normalizeText(message.text) === normalizedText,
        ).length + session.pending.filter((item) => item.text === text && !item.confirmed).length,
    }
    if (supportsMessages(ptyId)) session.pending.push(pending)
    updateComposer()
    renderTranscript()
    const request = new AbortController()
    const timeout = window.setTimeout(() => request.abort(), 20_000)
    try {
      await api('/api/message', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ptyId, text, attachments: outgoingAttachments }),
        signal: request.signal,
      })
      pending.sending = false
      session.pending = session.pending.filter((item) => !item.answered)
      session.waitingSince = session.pending.length ? Date.now() : 0
      session.draft = ''
      session.attachments = []
      renderRemoteAttachments()
      persistDraft(ptyId, '')
      if (selected === ptyId) {
        const currentInput = document.querySelector('#message')
        if (currentInput) {
          currentInput.value = ''
          currentInput.style.height = 'auto'
        }
        void loadTranscript(ptyId)
      }
    } catch (error) {
      session.pending = session.pending.filter((item) => item !== pending)
      if (error instanceof SessionError) {
        renderSessionLost(error.message)
        return
      }
      session.error =
        error.name === 'AbortError' || error instanceof TypeError
          ? t('chat.sendUncertain')
          : t('chat.sendError', { message: error.message || error })
    } finally {
      window.clearTimeout(timeout)
      session.sending = false
      if (selected === ptyId) {
        updateComposer()
        renderTranscript()
      }
    }
  })
}

function openChat(ptyId, fromPopState = false) {
  const wasHome = !selected
  selected = ptyId
  ptySize = { ...DEFAULT_PTY_SIZE }
  transcript = null
  transcriptError = ''
  const isChatMode = String(ptyId || '').startsWith('chat:')
  chatView =
    isChatMode || (supportsMessages(ptyId) && localStorage.getItem(CHAT_VIEW_KEY) !== 'terminal')
      ? 'messages'
      : 'terminal'
  if (!fromPopState) {
    if (wasHome && window.history?.pushState) {
      window.history.pushState({ remoteView: 'chat', ptyId }, '')
    } else if (window.history?.replaceState) {
      window.history.replaceState({ remoteView: 'chat', ptyId }, '')
    }
  }
  renderChat()
}

window.addEventListener('popstate', (event) => {
  const modal = document.querySelector(
    '#remote-image-modal, #file-modal, .image-lightbox, .remote-modal',
  )
  if (modal) {
    modal.remove()
    return
  }
  if (selected) {
    if (chatView !== 'messages' && supportsMessages(selected)) {
      chatView = 'messages'
      renderChat()
      return
    }
    renderHome(currentFilter, true)
    return
  }
  const st = event.state
  if (st && st.remoteView === 'chat' && st.ptyId && findChat(st.ptyId)) {
    openChat(st.ptyId, true)
  }
})
function connectSocket() {
  if (!wsBase || !sessionToken) return
  if (
    socket &&
    (socket.readyState === WebSocket.CONNECTING || socket.readyState === WebSocket.OPEN)
  )
    return
  setConnectionState('connecting')
  socket = new WebSocket(wsBase.endsWith('/ws') ? wsBase : `${wsBase}/`)
  socket.onopen = () => {
    socketAuthenticated = false
    socket.send(
      JSON.stringify({
        type: 'hello',
        sessionToken,
        deviceName: /Android|iPhone|iPad/i.test(navigator.userAgent)
          ? t('device.mobile')
          : t('device.browser'),
      }),
    )
  }
  socket.onmessage = (event) => {
    let message
    try {
      message = JSON.parse(event.data)
    } catch {
      return
    }
    if (message.type === 'authenticated') {
      socketAuthenticated = true
      reconnectAttempt = 0
      setConnectionState('live')
      if (selected) subscribeSocket(selected)
      return
    }
    if (message.type === 'error') {
      if (message.reason === 'expired' || message.reason === 'unauthorized') {
        renderSessionLost(message.message)
        return
      }
      setConnectionState('reconnecting')
      return
    }
    if (message.ptyId !== selected) return
    if (message.type === 'scrollback') {
      setPtySize(message.cols, message.rows)
      if (chatView === 'terminal') resetTerminal(message.text || '')
      return
    }
    if (message.type === 'pty_resize') {
      setPtySize(message.cols, message.rows)
      return
    }
    if (message.type === 'pty_output') {
      if (chatView !== 'terminal') return
      const stick = terminalIsAtBottom()
      writeTerminal(message.text || '')
      if (stick) scrollTerminalToEnd()
      else updateJumpButton()
      return
    }
    if (message.type === 'pty_exit') {
      chatSession().ended = true
      updateChatFeedback()
      updateComposer()
      writeTerminal(`\r\n\u001b[2m${t('chat.sessionEnded')}\u001b[0m\r\n`)
    }
  }
  socket.onclose = () => {
    socketAuthenticated = false
    socket = null
    setConnectionState('reconnecting')
    scheduleReconnect()
  }
  socket.onerror = () => setConnectionState('reconnecting')
}

function renderState(config) {
  const { titleKey, descriptionKey, detail = '', action = false, loading = false } = config
  stateView = config
  disposeTerminal()
  stopTranscriptPolling()
  app.innerHTML = `<div class="state-page ${loading ? 'is-loading' : ''}" role="status" aria-live="polite"><div class="state-content"><img class="state-logo" src="/brand-icon.png?v=${encodeURIComponent(appearance.appIconTheme)}" alt="" data-brand-icon><span class="state-brand">${t('brand.remote')}</span><h1>${t(titleKey)}</h1><p>${t(descriptionKey)}</p>${detail ? `<details><summary>${t('common.details')}</summary><code>${escapeHtml(detail)}</code></details>` : ''}${action ? `<button class="primary-button" id="state-action" type="button">${icons.refresh}<span>${t('common.reload')}</span></button>` : ''}<span class="loading-track" aria-hidden="true"></span></div></div>`
  rendered = true
  if (action)
    document.querySelector('#state-action').addEventListener('click', () => location.reload())
}

function renderLoading() {
  renderState({
    titleKey: 'state.loadingTitle',
    descriptionKey: 'state.loadingDescription',
    loading: true,
  })
}

function renderPairingRequired(message) {
  renderState({
    titleKey: 'state.pairingTitle',
    descriptionKey: 'state.pairingDescription',
    detail: message,
    action: Boolean(pairingToken),
  })
}

function renderSessionLost(message) {
  dropSession()
  renderState({
    titleKey: 'state.sessionTitle',
    descriptionKey: 'state.sessionDescription',
    detail: message,
  })
}

function renderConnectionUnavailable(message) {
  renderState({
    titleKey: 'state.connectionTitle',
    descriptionKey: 'state.connectionDescription',
    detail: message,
    action: true,
  })
}

function renderCurrentView() {
  if (stateView) renderState(stateView)
  else if (selected) renderChat()
  else if (state.projects.length || sessionToken) renderHome(currentFilter)
}

function syncViewportMetrics() {
  const viewport = window.visualViewport
  const root = document.documentElement
  const height = Math.round(viewport ? viewport.height : window.innerHeight)
  const offset = Math.round(viewport ? viewport.offsetTop : 0)
  root.style.setProperty('--app-height', `${height}px`)
  root.style.setProperty('--viewport-offset', `${offset}px`)
  if (navigator.userAgent.includes('DaedalusMobileApp/1.0')) {
    const screenH = window.screen?.height || 0
    const keyboardOpen = screenH > 0 && height < screenH * 0.76
    root.style.setProperty('--legacy-safe-top', '36px')
    root.style.setProperty('--legacy-safe-bottom', keyboardOpen ? '8px' : '52px')
  } else {
    root.style.setProperty('--legacy-safe-top', '0px')
    root.style.setProperty('--legacy-safe-bottom', '0px')
  }
  scheduleTerminalFit()
}

function startViewportSync() {
  const viewport = window.visualViewport
  syncViewportMetrics()
  if (viewport) {
    viewport.addEventListener('resize', syncViewportMetrics)
    viewport.addEventListener('scroll', syncViewportMetrics)
  }
  window.addEventListener('resize', syncViewportMetrics)
  window.addEventListener('orientationchange', () => window.setTimeout(syncViewportMetrics, 150))
}

function compareSemver(aRaw, bRaw) {
  const a = String(aRaw || '')
    .replace(/^v/i, '')
    .split('.')
    .map((n) => Number.parseInt(n, 10) || 0)
  const b = String(bRaw || '')
    .replace(/^v/i, '')
    .split('.')
    .map((n) => Number.parseInt(n, 10) || 0)
  const len = Math.max(a.length, b.length)
  for (let i = 0; i < len; i += 1) {
    const av = a[i] || 0
    const bv = b[i] || 0
    if (av !== bv) return av > bv ? 1 : -1
  }
  return 0
}

function getInstalledApkVersion() {
  try {
    const fromQuery = new URLSearchParams(window.location.search).get('appVersion')
    if (fromQuery) {
      sessionStorage.setItem('daedalus.remote.apkVersion', fromQuery)
      return fromQuery
    }
    const stored = sessionStorage.getItem('daedalus.remote.apkVersion')
    if (stored) return stored
  } catch {}
  const uaMatch = navigator.userAgent.match(/DaedalusMobileApp\/(\d+\.\d+(?:\.\d+)?)/i)
  return uaMatch ? uaMatch[1] : ''
}

function maybeShowApkUpdateToast(info) {
  const isApk = Boolean(window.Capacitor) || /DaedalusMobileApp/i.test(navigator.userAgent)
  if (!isApk) return
  const current = getInstalledApkVersion()
  const latest = info?.latestRelease?.version || info?.appVersion || ''
  if (!current || !latest || compareSemver(latest, current) <= 0) return
  try {
    if (localStorage.getItem('daedalus.remote.dismissedUpdate') === latest) return
  } catch {}
  if (document.querySelector('#remote-update-toast')) return
  const apkUrl =
    info?.latestRelease?.apkUrl ||
    'https://github.com/Arquim4go/daedalus/releases/latest/download/daedalus-mobile.apk'
  const toast = document.createElement('div')
  toast.id = 'remote-update-toast'
  toast.className = 'tunnel-expired-banner'
  toast.innerHTML = `<div class="tunnel-expired-copy"><strong>Nova versão v${escapeHtml(latest)} disponível</strong><span>Seu app está na v${escapeHtml(current)}. Toque para atualizar.</span></div><div class="tunnel-expired-actions"><a class="msg-media-open" style="background:#f97316;color:#09090b;border-color:#f97316;" href="${escapeHtml(apkUrl)}" target="_blank" rel="noopener" data-install-update>Atualizar APK</a><button type="button" class="secondary" data-dismiss-update>✕</button></div>`
  document.body.appendChild(toast)
  const installLink = toast.querySelector('[data-install-update]')
  if (
    installLink &&
    window.DaedalusUpdater &&
    typeof window.DaedalusUpdater.downloadAndInstall === 'function'
  ) {
    installLink.removeAttribute('target')
    installLink.addEventListener('click', (event) => {
      event.preventDefault()
      window.__daedalusUpdateStatus = (status, detail) => {
        if (status === 'progress') installLink.textContent = `Baixando ${detail}%...`
        else if (status === 'installing') installLink.textContent = 'Instalando...'
        else if (status === 'error') installLink.textContent = 'Tentar novamente'
      }
      window.DaedalusUpdater.downloadAndInstall(apkUrl)
    })
  }
  toast.querySelector('[data-dismiss-update]')?.addEventListener('click', () => {
    try {
      localStorage.setItem('daedalus.remote.dismissedUpdate', latest)
    } catch {}
    toast.remove()
  })
}

async function boot() {
  await syncAppearance(false)
  startAppearanceSync()
  startViewportSync()
  startRemoteLifecycle()
  renderLoading()
  if (pairingToken) {
    try {
      await pair()
    } catch (error) {
      renderPairingRequired(error.message)
      return
    }
  }
  if (!sessionToken) {
    renderPairingRequired()
    return
  }
  try {
    const info = await api('/api/info')
    wsBase = info.wsUrl
    readOnly = info.readOnly === true
    maybeShowApkUpdateToast(info)
    state = await api('/api/state')
    renderHome()
    connectSocket()
  } catch (error) {
    if (error instanceof SessionError) {
      renderSessionLost(error.message)
      return
    }
    renderConnectionUnavailable(error.message || error)
  }
}

void boot()
