import {
  ArrowUp,
  FileText,
  FolderOpen,
  ListPlus,
  Loader2,
  Mic,
  MicOff,
  Paperclip,
  X,
} from 'lucide-react'
import { useContext, useEffect, useRef, useState } from 'react'

import { useT } from '../../lib/i18n'
import {
  toggleGlobalDictation,
  updateVoiceSettings,
  useVoiceAudioLevels,
  useVoiceListening,
  useVoiceSettings,
} from '../../lib/voice/nativeVoice'
import { useUiStore } from '../../stores/uiStore'
import type { ChatAttachment, ChatPermissionMode } from '../../lib/types'
import type { QueuedMessage } from '../../stores/chatStore'
import { formatBytes, useImagePreview } from './attachments'
import styles from './ChatComposer.module.css'
import { ChatMediaContext } from './chatLightbox'
import { ChatImageThumb } from './ChatMedia'
import { ChatQueue } from './ChatQueue'
import chatViewStyles from './ChatView.module.css'
import { bar, barClass } from './composerBar'
import { type ComposerMenu, Menu, type MenuOption } from './ComposerMenu'
import { insertMention, mentionAt, rankFiles } from './fileMentions'
import { formatTokens } from './format'
import { findCommand, inShellMode, matchCommands, matchOptions } from './slashCommands'
import { useChatDraft } from './useChatDraft'

export type ChatFolderOption = { key: string; label: string; hint: string; select: () => void }

export type { ComposerMenu, MenuOption, MenuSection } from './ComposerMenu'

export type SlashCommand = {
  name: string
  description: string
  hint?: string
  insert?: string
  aliases?: string[]
  // Choices offered after "/name ", like the model list for /model
  options?: MenuOption[]
  run?: (args: string) => void
}

export function AttachmentChip({
  attachment,
  onRemove,
}: {
  attachment: ChatAttachment
  onRemove?: () => void
}) {
  const t = useT()
  const { owner } = useContext(ChatMediaContext)
  const preview = useImagePreview(attachment.path, attachment.image)
  return (
    <div
      className={attachment.image ? chatViewStyles.attImg : chatViewStyles.attFile}
      title={attachment.path}
    >
      {attachment.image ? (
        preview ? (
          <ChatImageThumb
            className={chatViewStyles.attThumb}
            image={{ src: preview, alt: attachment.name, owner, source: attachment.path }}
          />
        ) : (
          <span className={chatViewStyles.attIcon}>
            <FileText size={14} />
          </span>
        )
      ) : (
        <>
          <span className={chatViewStyles.attIcon}>
            <FileText size={14} />
          </span>
          <span className={chatViewStyles.attMeta}>
            <span className={chatViewStyles.attName}>{attachment.name}</span>
            <span className={chatViewStyles.attSize}>{formatBytes(attachment.size)}</span>
          </span>
        </>
      )}
      {onRemove ? (
        <button
          type="button"
          className={chatViewStyles.attRemove}
          onClick={onRemove}
          title={t('chatMode.attach.remove')}
          aria-label={t('chatMode.attach.remove')}
        >
          <X size={10} />
        </button>
      ) : null}
    </div>
  )
}

const CONTEXT_WARN_AT = 0.8

function ContextMeter({
  context,
  onCompact,
}: {
  context: { used: number; window?: number }
  onCompact: (() => void) | null
}) {
  const t = useT()
  const ratio = context.window ? Math.min(1, context.used / context.window) : null
  const percent = ratio === null ? null : Math.round(ratio * 100)
  const detail = context.window
    ? t('chatMode.context.detail', {
        used: formatTokens(context.used),
        window: formatTokens(context.window),
      })
    : t('chatMode.context.used', { used: formatTokens(context.used) })
  const title = onCompact ? `${detail} · ${t('chatMode.context.compact')}` : detail
  const content = (
    <>
      <svg className={styles.ctxRing} viewBox="0 0 12 12" aria-hidden>
        <circle className={styles.ctxTrack} cx="6" cy="6" r="4.5" />
        <circle
          className={styles.ctxFill}
          cx="6"
          cy="6"
          r="4.5"
          pathLength={100}
          strokeDasharray={`${(ratio ?? 0) * 100} 100`}
        />
      </svg>
      <span className={bar.ctxText}>
        {percent === null ? formatTokens(context.used) : `${percent}%`}
      </span>
    </>
  )
  const warn = ratio !== null && ratio >= CONTEXT_WARN_AT
  return onCompact ? (
    <button
      type="button"
      className={`${styles.ctx} ${warn ? styles.ctxWarn : ''}`}
      onClick={onCompact}
      title={title}
      aria-label={title}
    >
      {content}
    </button>
  ) : (
    <span className={`${styles.ctx} ${warn ? styles.ctxWarn : ''}`} title={title}>
      {content}
    </span>
  )
}

export function ChatComposer({
  busy,
  canSend,
  agentMenu,
  modelMenu,
  effortMenu,
  commands,
  files,
  queued,
  onUnqueue,
  onSendQueued,
  context,
  onCompact,
  onNeedFiles,
  insertRequest,
  permissionMode,
  modes,
  folder,
  folderOptions,
  attachments,
  dropping,
  onAttach,
  onPasteFiles,
  onRemoveAttachment,
  onSend,
  onStop,
  onPermissionMode,
  onCycleMode,
  history,
  autoFocusKey,
  autoFocus = true,
}: {
  busy: boolean
  canSend: boolean
  agentMenu: ComposerMenu | null
  modelMenu: ComposerMenu
  effortMenu: ComposerMenu | null
  commands: SlashCommand[]
  files: string[] | null
  queued: QueuedMessage[]
  context: { used: number; window?: number } | null
  onCompact: (() => void) | null
  onUnqueue: (id: string) => void
  onSendQueued: ((id: string) => void) | null
  onNeedFiles: () => void
  insertRequest: { text: string; nonce: number } | null
  permissionMode: ChatPermissionMode
  modes: MenuOption[]
  folder: { key: string; label: string } | null
  folderOptions: ChatFolderOption[] | null
  attachments: ChatAttachment[]
  dropping: boolean
  onAttach: () => void
  onPasteFiles: (files: File[]) => void
  onRemoveAttachment: (path: string) => void
  onSend: (text: string) => void
  onStop: () => void
  onPermissionMode: (mode: ChatPermissionMode) => void
  onCycleMode: () => void
  history: string[]
  autoFocusKey: string
  autoFocus?: boolean
}) {
  const t = useT()
  // Unsent text stays with its conversation, across pane switches and restarts.
  const [text, setText] = useChatDraft(autoFocusKey)
  const [slashIndex, setSlashIndex] = useState(0)
  const [slashDismissed, setSlashDismissed] = useState(false)
  const [argDismissed, setArgDismissed] = useState<string | null>(null)
  const [caret, setCaret] = useState(0)
  const [mentionDismissedAt, setMentionDismissedAt] = useState<number | null>(null)
  const [browsing, setBrowsing] = useState<{ index: number; draft: string } | null>(null)
  const inputRef = useRef<HTMLTextAreaElement | null>(null)
  const slashRef = useRef<HTMLDivElement | null>(null)

  const slashQuery = text.startsWith('/') && !/\s/.test(text) ? text.slice(1) : null
  const slashMatches = slashQuery === null ? [] : matchCommands(commands, slashQuery)
  const slashOpen = slashQuery !== null && !slashDismissed && commands.length > 0
  const argParts = slashQuery === null ? /^\/(\S+) ([^\n]*)$/.exec(text) : null
  const argCommand = argParts ? findCommand(commands, argParts[1]) : undefined
  const argOpen = Boolean(argCommand?.options?.length) && argDismissed !== text.split(' ')[0]
  const argMatches =
    argOpen && argCommand?.options ? matchOptions(argCommand.options, argParts?.[2] ?? '') : []
  const mention = slashOpen || argOpen ? null : mentionAt(text, caret)
  const mentionMatches = mention && files ? rankFiles(files, mention.query) : []
  const mentionOpen = mention !== null && mentionDismissedAt !== mention.start
  const popupCount = slashOpen
    ? slashMatches.length
    : argOpen
      ? argMatches.length
      : mentionOpen
        ? mentionMatches.length
        : 0

  const mentionActive = mention !== null
  useEffect(() => {
    if (mentionActive) onNeedFiles()
  }, [mentionActive, onNeedFiles])

  useEffect(() => {
    setSlashIndex(0)
  }, [mention?.query, mention?.start])

  const pickFile = (file: string) => {
    if (!mention) return
    const next = insertMention(text, mention, file, caret)
    setText(next.text)
    setCaret(next.caret)
    window.requestAnimationFrame(() => {
      inputRef.current?.focus()
      inputRef.current?.setSelectionRange(next.caret, next.caret)
    })
  }

  const pickActive = () => {
    if (slashOpen) pickCommand(slashMatches[slashIndex] ?? slashMatches[0])
    else if (argOpen) pickArg(argMatches[slashIndex] ?? argMatches[0])
    else if (mentionOpen) pickFile(mentionMatches[slashIndex] ?? mentionMatches[0])
  }

  const pickArg = (option: MenuOption | undefined) => {
    if (!option || !argCommand?.run) return
    argCommand.run(option.value)
    setText('')
    inputRef.current?.focus()
  }

  useEffect(() => {
    setSlashIndex(0)
    if (slashQuery === null) setSlashDismissed(false)
  }, [slashQuery])

  const argQuery = argParts?.[2] ?? null
  useEffect(() => {
    setSlashIndex(0)
  }, [argQuery])

  useEffect(() => {
    slashRef.current
      ?.querySelector(`[data-index="${slashIndex}"]`)
      ?.scrollIntoView({ block: 'nearest' })
  }, [slashIndex])

  useEffect(() => {
    if (!insertRequest) return
    setText(insertRequest.text)
    inputRef.current?.focus()
  }, [insertRequest, setText])

  const voiceSettings = useVoiceSettings()
  const { state: voiceState, error: voiceError } = useVoiceListening()
  const audioLevels = useVoiceAudioLevels()
  const [voiceErrorDismissed, setVoiceErrorDismissed] = useState(false)
  const dictationBaseRef = useRef<string | null>(null)

  useEffect(() => {
    setVoiceErrorDismissed(false)
    if (voiceState === 'listening') {
      if (dictationBaseRef.current === null) {
        dictationBaseRef.current = text
      }
    } else if (voiceState === 'idle') {
      dictationBaseRef.current = null
    }
  }, [voiceError, voiceState])

  const handleMicClick = () => {
    if (!voiceSettings.enabled) {
      updateVoiceSettings({ enabled: true })
    }
    setVoiceErrorDismissed(false)
    toggleGlobalDictation()
  }

  useEffect(() => {
    const onVoiceInterim = (event: Event) => {
      const detail = (event as CustomEvent<{ text?: string }>).detail
      const interim = detail?.text?.trim()
      if (!interim) return
      const inputEl = inputRef.current
      if (!inputEl || !inputEl.offsetParent) return
      const base = dictationBaseRef.current ?? ''
      setText(base.trim() ? `${base.trimEnd()} ${interim}` : interim)
    }
    const onVoiceDictation = (event: Event) => {
      const detail = (event as CustomEvent<{ text?: string; autoSend?: boolean }>).detail
      const spoken = detail?.text?.trim()
      if (!spoken) return
      const inputEl = inputRef.current
      if (!inputEl || !inputEl.offsetParent) return
      event.preventDefault()
      const base = dictationBaseRef.current
      dictationBaseRef.current = null
      setText((prev) => {
        const prefix = base !== null ? base : prev
        return prefix.trim() ? `${prefix.trimEnd()} ${spoken}` : spoken
      })
      inputEl.focus()
    }
    window.addEventListener('daedalus:voice-dictation-interim', onVoiceInterim)
    window.addEventListener('daedalus:voice-dictation', onVoiceDictation)
    return () => {
      window.removeEventListener('daedalus:voice-dictation-interim', onVoiceInterim)
      window.removeEventListener('daedalus:voice-dictation', onVoiceDictation)
    }
  }, [setText])

  const pickCommand = (command: SlashCommand) => {
    if (command.run && !command.options?.length && !command.hint) {
      command.run('')
      setText('')
    } else {
      setArgDismissed(null)
      setText(command.insert ?? `/${command.name} `)
    }
    inputRef.current?.focus()
  }

  useEffect(() => {
    if (autoFocus) inputRef.current?.focus()
  }, [autoFocusKey, autoFocus])

  useEffect(() => {
    setBrowsing(null)
  }, [autoFocusKey])

  const recall = (step: -1 | 1): boolean => {
    const element = inputRef.current
    if (!element || element.selectionStart !== element.selectionEnd) return false
    const position = element.selectionStart
    const onEdge =
      step < 0 ? !text.slice(0, position).includes('\n') : !text.slice(position).includes('\n')
    if (!onEdge || history.length === 0) return false
    const from = browsing?.index ?? history.length
    const index = from + step
    if (index < 0 || (step > 0 && browsing === null)) return false
    if (index >= history.length) {
      setText(browsing?.draft ?? '')
      setBrowsing(null)
      return true
    }
    setText(history[index])
    setBrowsing({ index, draft: browsing?.draft ?? text })
    window.requestAnimationFrame(() => {
      const end = history[index].length
      inputRef.current?.setSelectionRange(end, end)
    })
    return true
  }

  useEffect(() => {
    const element = inputRef.current
    if (!element) return
    element.style.height = 'auto'
    element.style.height = `${Math.min(element.scrollHeight, 240)}px`
  }, [text])

  const modeLabel = modes.find((option) => option.value === permissionMode)?.label ?? permissionMode
  const ready = canSend && (text.trim().length > 0 || attachments.length > 0)

  const submit = () => {
    const local = /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(text.trim())
    const command = local ? findCommand(commands, local[1]) : undefined
    if (command?.run) {
      command.run(local?.[2]?.trim() ?? '')
      setText('')
      setBrowsing(null)
      return
    }
    if (!ready) return
    onSend(text.trim() || t('chatMode.attach.defaultPrompt'))
    setText('')
    setBrowsing(null)
  }

  return (
    <div
      className={`${chatViewStyles.composer} ${bar.bar} ${dropping ? chatViewStyles.composerDrop : ''} ${inShellMode(text) ? styles.shellMode : ''}`}
    >
      {slashOpen ? (
        <div ref={slashRef} className={chatViewStyles.slashPop} role="listbox">
          {slashMatches.length === 0 ? (
            <div className={chatViewStyles.slashEmpty}>{t('chatMode.slash.empty')}</div>
          ) : (
            slashMatches.map((command, index) => (
              <button
                key={command.name}
                type="button"
                role="option"
                aria-selected={index === slashIndex}
                data-index={index}
                data-active={index === slashIndex}
                className={chatViewStyles.slashOpt}
                onMouseEnter={() => setSlashIndex(index)}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => pickCommand(command)}
              >
                <span className={chatViewStyles.slashName}>
                  {command.insert ? '$' : '/'}
                  {command.name}
                  {command.hint ? (
                    <span className={chatViewStyles.slashHint}> {command.hint}</span>
                  ) : null}
                </span>
                <span className={chatViewStyles.slashDesc}>{command.description}</span>
              </button>
            ))
          )}
        </div>
      ) : argOpen && argCommand ? (
        <div ref={slashRef} className={chatViewStyles.slashPop} role="listbox">
          {argMatches.length === 0 ? (
            <div className={chatViewStyles.slashEmpty}>{t('chatMode.slash.noOption')}</div>
          ) : (
            argMatches.map((option, index) => (
              <button
                key={option.value}
                type="button"
                role="option"
                aria-selected={index === slashIndex}
                data-index={index}
                data-active={index === slashIndex}
                className={chatViewStyles.slashOpt}
                onMouseEnter={() => setSlashIndex(index)}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => pickArg(option)}
              >
                <span className={chatViewStyles.slashName}>{option.label}</span>
                <span className={chatViewStyles.slashDesc}>{option.description}</span>
              </button>
            ))
          )}
        </div>
      ) : mentionOpen ? (
        <div ref={slashRef} className={chatViewStyles.slashPop} role="listbox">
          {files === null ? (
            <div className={chatViewStyles.slashEmpty}>{t('chatMode.mention.loading')}</div>
          ) : mentionMatches.length === 0 ? (
            <div className={chatViewStyles.slashEmpty}>{t('chatMode.mention.empty')}</div>
          ) : (
            mentionMatches.map((file, index) => {
              const slash = file.lastIndexOf('/')
              return (
                <button
                  key={file}
                  type="button"
                  role="option"
                  aria-selected={index === slashIndex}
                  data-index={index}
                  data-active={index === slashIndex}
                  className={chatViewStyles.slashOpt}
                  onMouseEnter={() => setSlashIndex(index)}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => pickFile(file)}
                >
                  <span className={chatViewStyles.slashName}>{file.slice(slash + 1)}</span>
                  <span className={chatViewStyles.slashDesc}>
                    {slash > 0 ? file.slice(0, slash) : ''}
                  </span>
                </button>
              )
            })
          )}
        </div>
      ) : null}
      {dropping ? (
        <div className={chatViewStyles.dropStrip}>
          <Paperclip size={14} />
          {t('chatMode.attach.drop')}
          <span>{t('chatMode.attach.dropHint')}</span>
        </div>
      ) : null}
      <ChatQueue
        queued={queued}
        busy={busy}
        onUnqueue={(id) => {
          const item = queued.find((q) => q.id === id)
          if (item) {
            if (item.text) {
              setText((prev) => (prev.trim() ? `${prev}\n${item.text}` : item.text))
            }
            window.requestAnimationFrame(() => inputRef.current?.focus())
          }
          onUnqueue(id)
        }}
        onSendQueued={onSendQueued}
      />
      {attachments.length > 0 ? (
        <div className={chatViewStyles.attachments}>
          {attachments.map((attachment) => (
            <AttachmentChip
              key={attachment.path}
              attachment={attachment}
              onRemove={() => onRemoveAttachment(attachment.path)}
            />
          ))}
        </div>
      ) : null}
      <textarea
        ref={inputRef}
        className={chatViewStyles.input}
        rows={1}
        value={text}
        placeholder={
          voiceState === 'listening'
            ? 'Ouvindo sua voz… fale agora'
            : voiceState === 'transcribing'
              ? 'Transcrevendo áudio…'
              : t('chatMode.placeholder')
        }
        onChange={(event) => {
          setText(event.target.value)
          setCaret(event.target.selectionStart)
          setBrowsing(null)
        }}
        onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
        onPaste={(event) => {
          const files = Array.from(event.clipboardData.files)
          // Office apps put a picture of the selection next to the text; the text is what was meant
          if (files.length === 0 || event.clipboardData.getData('text/plain').trim()) return
          event.preventDefault()
          onPasteFiles(files)
        }}
        onKeyDown={(event) => {
          if (popupCount > 0) {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault()
              const step = event.key === 'ArrowDown' ? 1 : -1
              setSlashIndex((index) => (index + step + popupCount) % popupCount)
              return
            }
            if ((event.key === 'Enter' && !event.shiftKey) || event.key === 'Tab') {
              event.preventDefault()
              pickActive()
              return
            }
          }
          if (mentionOpen && mention && event.key === 'Escape') {
            event.preventDefault()
            setMentionDismissedAt(mention.start)
            return
          }
          if (slashOpen && event.key === 'Escape') {
            event.preventDefault()
            setSlashDismissed(true)
            return
          }
          if (argOpen && event.key === 'Escape') {
            event.preventDefault()
            setArgDismissed(text.split(' ')[0])
            return
          }
          if (event.key === 'Tab' && event.shiftKey && !text) {
            event.preventDefault()
            onCycleMode()
            return
          }
          if (
            (event.key === 'ArrowUp' || event.key === 'ArrowDown') &&
            !event.altKey &&
            !event.ctrlKey &&
            !event.metaKey &&
            !event.shiftKey &&
            recall(event.key === 'ArrowUp' ? -1 : 1)
          ) {
            event.preventDefault()
            return
          }
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault()
            submit()
          } else if (event.key === 'Escape' && busy) {
            event.preventDefault()
            onStop()
          }
        }}
      />
      {voiceState === 'listening' ||
      voiceState === 'transcribing' ||
      (voiceError && !voiceErrorDismissed) ? (
        <div className={styles.dictationNote} role="status">
          {voiceState === 'listening' ? (
            <div className={styles.voiceWave} aria-hidden="true">
              {audioLevels.map((lvl, idx) => (
                <span
                  key={idx}
                  className={styles.voiceWaveBar}
                  style={{ height: `${Math.max(20, Math.round(lvl * 100))}%` }}
                />
              ))}
            </div>
          ) : null}
          <span>
            {voiceState === 'listening'
              ? 'Gravando áudio… clique no microfone verde (ou Ctrl+E) para parar e transcrever.'
              : voiceState === 'transcribing'
                ? 'Transcrevendo áudio…'
                : `Ditado: ${voiceError}`}
          </span>
          {voiceError && voiceState === 'idle' ? (
            <>
              <button
                type="button"
                className={styles.dictationLink}
                onClick={() => useUiStore.getState().openModal_('preferences')}
              >
                Configurar voz
              </button>
              <button
                type="button"
                className={styles.dictationDismiss}
                onClick={() => setVoiceErrorDismissed(true)}
                aria-label="Fechar aviso"
              >
                <X size={13} />
              </button>
            </>
          ) : null}
        </div>
      ) : null}
      <div className={chatViewStyles.cBar}>
        <button
          type="button"
          className={chatViewStyles.pill}
          onClick={onAttach}
          title={t('chatMode.attach.button')}
          aria-label={t('chatMode.attach.button')}
        >
          <Paperclip size={14} />
        </button>
        {agentMenu ? <Menu {...agentMenu} fold={4} /> : null}
        <Menu {...modelMenu} wide />
        {effortMenu ? <Menu {...effortMenu} fold={2} /> : null}
        <Menu
          fold={3}
          label={modeLabel}
          icon={
            <span
              className={`${chatViewStyles.dot} ${permissionMode === 'bypassPermissions' ? chatViewStyles.dotWait : chatViewStyles.dotIdle}`}
            />
          }
          sections={[{ heading: t('chatMode.mode.heading'), options: modes }]}
          value={permissionMode}
          onSelect={(value) => onPermissionMode(value as ChatPermissionMode)}
        />
        <span className={chatViewStyles.spacer} />
        {context ? <ContextMeter context={context} onCompact={busy ? null : onCompact} /> : null}
        {folder && folderOptions ? (
          <Menu
            label={folder.label}
            icon={<FolderOpen size={13} />}
            sections={[
              {
                heading: t('chatMode.folder.heading'),
                options: folderOptions.map((option) => ({
                  value: option.key,
                  label: option.label,
                  description: option.hint,
                })),
              },
            ]}
            value={folder.key}
            onSelect={(key) => folderOptions.find((option) => option.key === key)?.select()}
            mono
            align="right"
            fold={1}
            drop={4}
          />
        ) : folder ? (
          <span
            className={`${chatViewStyles.pill} ${chatViewStyles.pillMono} ${chatViewStyles.pillStatic} ${barClass(1, 4)}`}
            title={folder.label}
          >
            <FolderOpen size={13} />
            <span className={`${chatViewStyles.pillLabel} ${bar.label}`}>{folder.label}</span>
          </span>
        ) : null}
        <button
          type="button"
          className={`${styles.micBtn} ${voiceState === 'listening' ? styles.micBtnActive : ''}`}
          onClick={handleMicClick}
          disabled={voiceState === 'transcribing'}
          title={
            voiceState === 'listening'
              ? 'Parar e transcrever (Ctrl+E)'
              : voiceState === 'transcribing'
                ? 'Transcrevendo áudio...'
                : 'Ditar por voz (Ctrl+E)'
          }
          aria-label="Ditar por voz"
        >
          {voiceState === 'transcribing' ? (
            <Loader2 size={15} className={styles.micSpin} />
          ) : voiceState === 'listening' ? (
            <MicOff size={15} />
          ) : (
            <Mic size={15} />
          )}
        </button>
        {busy && ready ? (
          <button
            type="button"
            className={chatViewStyles.send}
            onClick={submit}
            title={t('chatMode.queue.add')}
            aria-label={t('chatMode.queue.add')}
          >
            <ListPlus size={15} />
          </button>
        ) : null}
        {busy ? (
          <button
            type="button"
            className={`${chatViewStyles.send} ${chatViewStyles.sendStop}`}
            onClick={onStop}
            title={t('chatMode.stop')}
            aria-label={t('chatMode.stop')}
          >
            <i />
          </button>
        ) : (
          <button
            type="button"
            className={`${chatViewStyles.send} ${ready ? '' : chatViewStyles.sendDim}`}
            onClick={submit}
            disabled={!ready}
            title={t('chatMode.send')}
            aria-label={t('chatMode.send')}
          >
            <ArrowUp size={15} />
          </button>
        )}
      </div>
    </div>
  )
}
