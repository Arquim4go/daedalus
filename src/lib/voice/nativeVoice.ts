import { useSyncExternalStore } from 'react'

import { useProjectsStore } from '../../stores/projectsStore'
import { writePty } from '../tauri/pty'

export type VoiceSettings = {
  enabled: boolean
  dictationLanguage: string
  autoSendDictation: boolean
  speakReplies: boolean
  ttsVoiceUri: string
  ttsRate: number
}

const STORAGE_KEY = 'daedalus.nativeVoice.settings'

const DEFAULT_SETTINGS: VoiceSettings = {
  enabled: true,
  dictationLanguage: 'pt-BR',
  autoSendDictation: false,
  speakReplies: false,
  ttsVoiceUri: '',
  ttsRate: 1.0,
}

type SpeechRecognitionCtor = new () => {
  lang: string
  interimResults: boolean
  continuous: boolean
  maxAlternatives: number
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null
  onerror: ((event: { error: string }) => void) | null
  onend: (() => void) | null
  start: () => void
  stop: () => void
}

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor
    webkitSpeechRecognition?: SpeechRecognitionCtor
  }
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null
}

export function isSpeechRecognitionSupported(): boolean {
  return getSpeechRecognitionCtor() !== null
}

export function isSpeechSynthesisSupported(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window
}

function loadSettings(): VoiceSettings {
  if (typeof window === 'undefined') return DEFAULT_SETTINGS
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return DEFAULT_SETTINGS
    const parsed = JSON.parse(raw) as Partial<VoiceSettings>
    return {
      enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : DEFAULT_SETTINGS.enabled,
      dictationLanguage:
        typeof parsed.dictationLanguage === 'string' && parsed.dictationLanguage
          ? parsed.dictationLanguage
          : DEFAULT_SETTINGS.dictationLanguage,
      autoSendDictation:
        typeof parsed.autoSendDictation === 'boolean'
          ? parsed.autoSendDictation
          : DEFAULT_SETTINGS.autoSendDictation,
      speakReplies:
        typeof parsed.speakReplies === 'boolean'
          ? parsed.speakReplies
          : DEFAULT_SETTINGS.speakReplies,
      ttsVoiceUri:
        typeof parsed.ttsVoiceUri === 'string' ? parsed.ttsVoiceUri : DEFAULT_SETTINGS.ttsVoiceUri,
      ttsRate:
        typeof parsed.ttsRate === 'number' && Number.isFinite(parsed.ttsRate)
          ? Math.min(2, Math.max(0.5, parsed.ttsRate))
          : DEFAULT_SETTINGS.ttsRate,
    }
  } catch {
    return DEFAULT_SETTINGS
  }
}

let currentSettings: VoiceSettings = loadSettings()
const settingsListeners = new Set<() => void>()

export function getVoiceSettings(): VoiceSettings {
  return currentSettings
}

export function updateVoiceSettings(patch: Partial<VoiceSettings>): VoiceSettings {
  currentSettings = { ...currentSettings, ...patch }
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(currentSettings))
    }
  } catch {
    // ignore storage failures
  }
  for (const listener of settingsListeners) listener()
  return currentSettings
}

export function useVoiceSettings(): VoiceSettings {
  return useSyncExternalStore(
    (cb) => {
      settingsListeners.add(cb)
      return () => settingsListeners.delete(cb)
    },
    () => currentSettings,
    () => DEFAULT_SETTINGS,
  )
}

export type VoiceListeningState = 'idle' | 'listening'
let listeningState: VoiceListeningState = 'idle'
let lastVoiceError: string | null = null
const listeningListeners = new Set<() => void>()
let activeRecognition: InstanceType<SpeechRecognitionCtor> | null = null

function setListeningState(next: VoiceListeningState, error: string | null = null) {
  listeningState = next
  lastVoiceError = error
  for (const listener of listeningListeners) listener()
}

export function useVoiceListening(): { state: VoiceListeningState; error: string | null } {
  const state = useSyncExternalStore(
    (cb) => {
      listeningListeners.add(cb)
      return () => listeningListeners.delete(cb)
    },
    () => listeningState,
    () => 'idle' as VoiceListeningState,
  )
  return { state, error: lastVoiceError }
}

export function stopDictation(): void {
  if (activeRecognition) {
    try {
      activeRecognition.stop()
    } catch {
      // ignore
    }
    activeRecognition = null
  }
  if (listeningState !== 'idle') setListeningState('idle', lastVoiceError)
}

export function dispatchVoiceDictation(rawText: string): void {
  const text = rawText.trim()
  if (!text || typeof window === 'undefined') return
  const settings = getVoiceSettings()
  const event = new CustomEvent('daedalus:voice-dictation', {
    cancelable: true,
    detail: { text, autoSend: settings.autoSendDictation },
  })
  const notHandled = window.dispatchEvent(event)
  if (!notHandled) return

  // Fallback: if no active chat composer handled it, write to the focused terminal PTY.
  const focusedTerminalId = useProjectsStore.getState().workspace.focusedTerminalId
  if (focusedTerminalId) {
    const payload = settings.autoSendDictation ? `${text}\r` : text
    void writePty(focusedTerminalId, payload)
  }
}

export function toggleGlobalDictation(onResult?: (text: string) => void): boolean {
  if (listeningState === 'listening') {
    stopDictation()
    return false
  }
  const Ctor = getSpeechRecognitionCtor()
  if (!Ctor) {
    setListeningState('idle', 'unsupported')
    return false
  }
  const settings = getVoiceSettings()
  const recognition = new Ctor()
  recognition.lang =
    settings.dictationLanguage === 'auto'
      ? typeof navigator !== 'undefined'
        ? navigator.language || 'pt-BR'
        : 'pt-BR'
      : settings.dictationLanguage
  recognition.interimResults = false
  recognition.continuous = false
  recognition.maxAlternatives = 1

  let collected = ''
  recognition.onresult = (event) => {
    const parts: string[] = []
    for (let i = 0; i < event.results.length; i += 1) {
      const alt = event.results[i]?.[0]?.transcript
      if (alt) parts.push(alt)
    }
    collected = parts.join(' ').trim()
  }
  recognition.onerror = (event) => {
    activeRecognition = null
    setListeningState('idle', event.error || 'error')
  }
  recognition.onend = () => {
    activeRecognition = null
    setListeningState('idle', null)
    if (collected) {
      if (onResult) onResult(collected)
      else dispatchVoiceDictation(collected)
    }
  }

  try {
    activeRecognition = recognition
    setListeningState('listening', null)
    recognition.start()
    return true
  } catch (err) {
    activeRecognition = null
    setListeningState('idle', err instanceof Error ? err.message : String(err))
    return false
  }
}

export function listTtsVoices(): SpeechSynthesisVoice[] {
  if (!isSpeechSynthesisSupported()) return []
  return window.speechSynthesis.getVoices()
}

export function stopSpeaking(): void {
  if (!isSpeechSynthesisSupported()) return
  window.speechSynthesis.cancel()
}

export function speakText(text: string): void {
  if (!isSpeechSynthesisSupported()) return
  const clean = text.trim()
  if (!clean) return
  const settings = getVoiceSettings()
  window.speechSynthesis.cancel()
  const utterance = new SpeechSynthesisUtterance(clean)
  utterance.rate = settings.ttsRate
  if (settings.ttsVoiceUri) {
    const match = window.speechSynthesis
      .getVoices()
      .find((voice) => voice.voiceURI === settings.ttsVoiceUri)
    if (match) utterance.voice = match
  }
  window.speechSynthesis.speak(utterance)
}

export function speakReplyIfEnabled(text: string): void {
  const settings = getVoiceSettings()
  if (!settings.enabled || !settings.speakReplies) return
  const firstParagraph = text.split(/\n{2,}/)[0] ?? text
  const shortened = firstParagraph
    .replace(/[`*_#>-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!shortened) return
  const clipped = shortened.length > 260 ? `${shortened.slice(0, 260)}...` : shortened
  speakText(clipped)
}
