import { useSyncExternalStore } from 'react'

import { useProjectsStore } from '../../stores/projectsStore'
import { transcribeAudio } from '../tauri/misc'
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

function hasMediaRecorderSupport(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof MediaRecorder !== 'undefined' &&
    Boolean(navigator.mediaDevices?.getUserMedia)
  )
}

export function isSpeechRecognitionSupported(): boolean {
  return hasMediaRecorderSupport() || getSpeechRecognitionCtor() !== null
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

export type VoiceListeningState = 'idle' | 'listening' | 'transcribing'
let listeningState: VoiceListeningState = 'idle'
let lastVoiceError: string | null = null
const listeningListeners = new Set<() => void>()
let activeRecognition: InstanceType<SpeechRecognitionCtor> | null = null
let activeRecorder: MediaRecorder | null = null
let activeStream: MediaStream | null = null
let activeAudioCtx: AudioContext | null = null
let activeLevelTimer: number | null = null
const WAVE_BAR_COUNT = 14
const EMPTY_LEVELS: number[] = Array(WAVE_BAR_COUNT).fill(0)
let audioLevels: number[] = EMPTY_LEVELS
const levelListeners = new Set<() => void>()

function emitAudioLevels(next: number[]): void {
  audioLevels = next
  for (const listener of levelListeners) listener()
}

export function useVoiceAudioLevels(): number[] {
  return useSyncExternalStore(
    (cb) => {
      levelListeners.add(cb)
      return () => levelListeners.delete(cb)
    },
    () => audioLevels,
    () => EMPTY_LEVELS,
  )
}

function stopAudioMeter(): void {
  if (activeLevelTimer !== null) {
    window.clearInterval(activeLevelTimer)
    activeLevelTimer = null
  }
  if (activeAudioCtx) {
    void activeAudioCtx.close().catch(() => {})
    activeAudioCtx = null
  }
  if (audioLevels !== EMPTY_LEVELS) {
    emitAudioLevels(EMPTY_LEVELS)
  }
}

function startAudioMeter(stream: MediaStream): void {
  stopAudioMeter()
  if (typeof window === 'undefined') return
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!AudioCtx) return
  try {
    const ctx = new AudioCtx()
    const source = ctx.createMediaStreamSource(stream)
    const analyser = ctx.createAnalyser()
    analyser.fftSize = 64
    analyser.smoothingTimeConstant = 0.65
    source.connect(analyser)
    const data = new Uint8Array(analyser.frequencyBinCount)
    activeAudioCtx = ctx
    activeLevelTimer = window.setInterval(() => {
      analyser.getByteFrequencyData(data)
      const bars: number[] = []
      const usableBins = Math.min(data.length, 20)
      for (let i = 0; i < WAVE_BAR_COUNT; i += 1) {
        const idx = Math.floor((i * usableBins) / WAVE_BAR_COUNT)
        const val = data[idx] ?? 0
        bars.push(Math.min(1, val / 170))
      }
      emitAudioLevels(bars)
    }, 60)
  } catch {
    // AudioContext may be unavailable in headless/restricted environments.
  }
}

function releaseMediaStream(): void {
  stopAudioMeter()
  if (activeStream) {
    for (const track of activeStream.getTracks()) {
      track.stop()
    }
    activeStream = null
  }
}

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
  if (activeRecorder && activeRecorder.state !== 'inactive') {
    try {
      activeRecorder.stop()
    } catch {
      releaseMediaStream()
      activeRecorder = null
      setListeningState('idle', lastVoiceError)
    }
    return
  }
  releaseMediaStream()
  activeRecorder = null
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

export function dispatchVoiceInterim(rawText: string): void {
  if (typeof window === 'undefined') return
  window.dispatchEvent(
    new CustomEvent('daedalus:voice-dictation-interim', {
      detail: { text: rawText.trim() },
    }),
  )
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

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const res = String(reader.result ?? '')
      const idx = res.indexOf(',')
      resolve(idx >= 0 ? res.slice(idx + 1) : res)
    }
    reader.onerror = () => reject(reader.error ?? new Error('Falha ao ler áudio'))
    reader.readAsDataURL(blob)
  })
}

function startLocalWhisperDictation(language: string, onResult?: (text: string) => void): boolean {
  setListeningState('listening', null)
  void navigator.mediaDevices
    .getUserMedia({ audio: true })
    .then((stream) => {
      if (listeningState !== 'listening') {
        for (const track of stream.getTracks()) track.stop()
        return
      }
      activeStream = stream
      startAudioMeter(stream)
      let previewRecognition: InstanceType<SpeechRecognitionCtor> | null = null
      const PreviewCtor = getSpeechRecognitionCtor()
      if (PreviewCtor) {
        try {
          previewRecognition = new PreviewCtor()
          previewRecognition.lang = language
          previewRecognition.interimResults = true
          previewRecognition.continuous = true
          previewRecognition.maxAlternatives = 1
          previewRecognition.onresult = (event) => {
            const parts: string[] = []
            for (let i = 0; i < event.results.length; i += 1) {
              const alt = event.results[i]?.[0]?.transcript
              if (alt) parts.push(alt)
            }
            dispatchVoiceInterim(parts.join(' '))
          }
          previewRecognition.onerror = () => {
            // Silently ignore WebView speech network/offline errors; Whisper handles final text.
          }
          previewRecognition.start()
        } catch {
          previewRecognition = null
        }
      }
      const mimeType =
        ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus'].find((type) =>
          MediaRecorder.isTypeSupported(type),
        ) ?? ''
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream)
      const chunks: Blob[] = []
      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) chunks.push(event.data)
      }
      recorder.onerror = () => {
        releaseMediaStream()
        activeRecorder = null
        setListeningState('idle', 'Falha na captura do microfone')
      }
      recorder.onstop = () => {
        if (previewRecognition) {
          try {
            previewRecognition.stop()
          } catch {
            // ignore
          }
          previewRecognition = null
        }
        releaseMediaStream()
        activeRecorder = null
        const recordedMime = recorder.mimeType || mimeType || 'audio/webm'
        const blob = new Blob(chunks, { type: recordedMime })
        if (blob.size === 0) {
          setListeningState('idle', 'Nenhum áudio gravado.')
          return
        }
        setListeningState('transcribing', null)
        void blobToBase64(blob)
          .then((b64) => transcribeAudio(b64, recordedMime, language))
          .then((transcript) => {
            const clean = transcript.trim()
            setListeningState('idle', null)
            if (clean) {
              if (onResult) onResult(clean)
              else dispatchVoiceDictation(clean)
            }
          })
          .catch((err) => {
            setListeningState('idle', err instanceof Error ? err.message : String(err))
          })
      }
      activeRecorder = recorder
      recorder.start(250)
    })
    .catch((err) => {
      releaseMediaStream()
      activeRecorder = null
      setListeningState('idle', err instanceof Error ? err.message : String(err))
    })
  return true
}

export function toggleGlobalDictation(onResult?: (text: string) => void): boolean {
  if (listeningState === 'listening') {
    stopDictation()
    return false
  }
  if (listeningState === 'transcribing') {
    return false
  }
  const settings = getVoiceSettings()
  const language =
    settings.dictationLanguage === 'auto'
      ? typeof navigator !== 'undefined'
        ? navigator.language || 'pt-BR'
        : 'pt-BR'
      : settings.dictationLanguage

  if (hasMediaRecorderSupport()) {
    return startLocalWhisperDictation(language, onResult)
  }

  const Ctor = getSpeechRecognitionCtor()
  if (!Ctor) {
    setListeningState('idle', 'unsupported')
    return false
  }
  const recognition = new Ctor()
  recognition.lang = language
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
