import { useEffect, useRef } from 'react'

import { translate } from '../lib/i18n'
import { openRemoteAgent } from '../lib/remote/remoteOpenAgent'
import {
  listenRemoteAutoDisabled,
  listenRemoteChatMessage,
  listenRemoteMessages,
  listenRemoteOpenAgent,
  listenRemoteStartFailed,
  setRemoteControlEnabled,
  setRemoteControlMaxDevices,
  setRemoteControlReachMode,
  setRemoteControlReadOnly,
  setRemoteControlSessionExpiry,
  setRemoteControlShellInput,
} from '../lib/tauri'
import { listenerCleanup } from '../lib/tauri/listeners'
import { flushProjectsState, useProjectsStore } from '../stores/projectsStore'
import { useUiStore } from '../stores/uiStore'

// The backend treats the highest id it has seen as the authoritative
// enable/disable request, so ids must keep growing across remounts and HMR.
let remoteControlRequestId = Date.now() * 1_000

const ignoreUnlistenError = (): void => undefined

function nextRemoteControlRequestId(): number {
  remoteControlRequestId += 1
  return remoteControlRequestId
}

export function useRemoteControlService() {
  const startupSyncedRef = useRef(false)
  const syncSequence = useRef(0)
  const syncQueue = useRef(Promise.resolve())
  const hydrated = useProjectsStore((store) => store.hydrated)
  const enabled = useProjectsStore((store) => store.preferences.remoteEnabled)
  const autoStart = Boolean(useProjectsStore((store) => store.preferences.remoteAutoStart))
  const maxDevices = useProjectsStore((store) => store.preferences.remoteMaxDevices)
  const expiry = useProjectsStore((store) => store.preferences.remoteSessionExpirySecs)
  const readOnly = useProjectsStore((store) => store.preferences.remoteReadOnly)
  const allowShellInput = useProjectsStore((store) => store.preferences.remoteAllowShellInput)
  const useTailscale = useProjectsStore((store) => store.preferences.remoteUseTailscale)
  const reachMode = useProjectsStore(
    (store) =>
      store.preferences.remoteReachMode ??
      (store.preferences.remoteUseTailscale ? 'tailscale' : 'lan'),
  )

  useEffect(() => {
    if (!hydrated) return
    const sequence = ++syncSequence.current
    const requestId = nextRemoteControlRequestId()

    // Remote Control is session-scoped unless the user explicitly opted into
    // auto-starting it on launch (`remoteAutoStart`).
    let wanted = enabled
    if (!startupSyncedRef.current) {
      startupSyncedRef.current = true
      if (autoStart) {
        if (!enabled) {
          useProjectsStore.getState().setPreferences({ remoteEnabled: true })
        }
        wanted = true
      } else if (enabled) {
        useProjectsStore.getState().setPreferences({ remoteEnabled: false })
        wanted = false
      }
    }

    if (!wanted) {
      // Disabling bypasses the queue: it must not wait behind a pending enable.
      void setRemoteControlEnabled(false, requestId).catch((error: unknown) => {
        if (useProjectsStore.getState().preferences.remoteEnabled) return
        const locale = useProjectsStore.getState().preferences.language
        useUiStore.getState().pushToast({
          title: translate(locale, 'remote.disableFailedTitle'),
          body: translate(locale, 'remote.disableFailedBody', { error: String(error) }),
        })
      })
      return
    }

    const sync = async () => {
      if (sequence !== syncSequence.current) return

      try {
        // Fail closed: every policy must be applied before a listener opens.
        await Promise.all([
          setRemoteControlMaxDevices(maxDevices),
          setRemoteControlSessionExpiry(expiry),
          setRemoteControlReadOnly(readOnly),
          setRemoteControlShellInput(allowShellInput),
        ])
        if (sequence !== syncSequence.current) return
        await setRemoteControlReachMode(useTailscale, reachMode)
        if (sequence !== syncSequence.current) return

        const status = await setRemoteControlEnabled(true, requestId)
        if (sequence !== syncSequence.current) return
        if (!status.enabled) {
          throw new Error('Remote control did not report active listeners.')
        }
      } catch (error) {
        if (sequence !== syncSequence.current) return
        const store = useProjectsStore.getState()
        if (!store.preferences.remoteEnabled) return

        const stopError = await setRemoteControlEnabled(false, requestId).then(
          () => null,
          (stopFailure: unknown) => stopFailure,
        )
        if (sequence !== syncSequence.current) return

        const locale = store.preferences.language
        store.setPreferences({ remoteEnabled: false })
        const persistenceError = await flushProjectsState().then(
          () => null,
          (saveFailure: unknown) => saveFailure,
        )
        if (stopError || persistenceError) {
          useUiStore.getState().pushToast({
            title: translate(locale, 'remote.rollbackFailedTitle'),
            body: translate(locale, 'remote.rollbackFailedBody', {
              error: String(error),
              rollbackError: String(stopError ?? persistenceError),
            }),
          })
          return
        }
        useUiStore.getState().pushToast({
          title: translate(locale, 'remote.enableFailedTitle'),
          body: translate(locale, 'remote.enableFailedBody', { error: String(error) }),
        })
      }
    }

    syncQueue.current = syncQueue.current.catch(() => undefined).then(sync)
  }, [allowShellInput, enabled, expiry, hydrated, maxDevices, reachMode, readOnly, useTailscale])

  useEffect(() => {
    if (!hydrated) return
    return listenerCleanup(
      listenRemoteStartFailed(() => {
        const locale = useProjectsStore.getState().preferences.language
        useProjectsStore.getState().setPreferences({ remoteEnabled: false })
        useUiStore.getState().pushToast({
          title: translate(locale, 'remote.startFailedToastTitle'),
          body: translate(locale, 'remote.startFailedToastBody'),
        })
      }),
      ignoreUnlistenError,
    )
  }, [hydrated])

  useEffect(() => {
    if (!hydrated) return
    return listenerCleanup(
      listenRemoteChatMessage((event) => {
        void import('../stores/chatStore').then(({ useChatStore }) => {
          const chatState = useChatStore.getState()
          const gridEntry = Object.entries(chatState.gridPanes).find(
            ([, convId]) => convId === event.conversationId,
          )
          const paneIndex = chatState.panes.findIndex((id) => id === event.conversationId)
          const pane = gridEntry?.[0] ?? (paneIndex >= 0 ? paneIndex : null)
          if (pane !== null) {
            void chatState.send(pane, event.text, event.attachments)
            return
          }
          const projectTerminal = useProjectsStore
            .getState()
            .projects.flatMap((p) => p.terminals)
            .find((t) => t.kind === 'chat' && t.chatConversationId === event.conversationId)
          if (projectTerminal) {
            useChatStore.setState((s) => ({
              gridPanes: { ...s.gridPanes, [projectTerminal.id]: event.conversationId },
            }))
            void useChatStore.getState().send(projectTerminal.id, event.text, event.attachments)
          }
        })
      }),
      ignoreUnlistenError,
    )
  }, [hydrated])

  useEffect(() => {
    if (!enabled) return
    const stops = [
      listenerCleanup(
        listenRemoteOpenAgent((event) => {
          if (!openRemoteAgent(event)) return
          const locale = useProjectsStore.getState().preferences.language
          useUiStore.getState().pushToast({
            title: translate(locale, 'remote.openAgentToastTitle', { device: event.deviceName }),
            body: event.agent === 'claude' ? 'Claude Code' : 'Codex',
          })
        }),
        ignoreUnlistenError,
      ),
      listenerCleanup(
        listenRemoteMessages((event) => {
          const locale = useProjectsStore.getState().preferences.language
          useUiStore.getState().pushToast({
            title: translate(locale, 'remote.toastTitle', { device: event.deviceName }),
            body: event.preview,
          })
        }),
        ignoreUnlistenError,
      ),
      listenerCleanup(
        listenRemoteAutoDisabled(() => {
          const locale = useProjectsStore.getState().preferences.language
          useProjectsStore.getState().setPreferences({ remoteEnabled: false })
          useUiStore.getState().pushToast({
            title: translate(locale, 'remote.autoDisabledToastTitle'),
            body: translate(locale, 'remote.autoDisabledToastBody'),
          })
        }),
        ignoreUnlistenError,
      ),
    ]
    return () => stops.forEach((stop) => stop())
  }, [enabled])
}
