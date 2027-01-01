import { Mic, MicOff, Volume2 } from 'lucide-react'
import { useEffect, useState } from 'react'

import {
  isSpeechRecognitionSupported,
  isSpeechSynthesisSupported,
  listTtsVoices,
  speakText,
  stopSpeaking,
  toggleGlobalDictation,
  updateVoiceSettings,
  useVoiceListening,
  useVoiceSettings,
} from '../../../lib/voice/nativeVoice'
import { Button } from '../../ui/Button'
import { SettingsSection } from './primitives'
import styles from './PreferencesModal.module.css'

const DICTATION_LANGUAGES = [
  { id: 'pt-BR', label: 'Português (Brasil)' },
  { id: 'en-US', label: 'English (US)' },
  { id: 'es-ES', label: 'Español' },
  { id: 'auto', label: 'Automático (sistema)' },
]

export function VoicePage() {
  const settings = useVoiceSettings()
  const { state: listeningState, error: listeningError } = useVoiceListening()
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>(() => listTtsVoices())
  const [lastSample, setLastSample] = useState('')
  const sttSupported = isSpeechRecognitionSupported()
  const ttsSupported = isSpeechSynthesisSupported()

  useEffect(() => {
    if (!ttsSupported) return
    const sync = () => setVoices(listTtsVoices())
    sync()
    window.speechSynthesis.addEventListener?.('voiceschanged', sync)
    return () => {
      window.speechSynthesis.removeEventListener?.('voiceschanged', sync)
    }
  }, [ttsSupported])

  return (
    <>
      <SettingsSection
        id="voice-dictation"
        title="Ditado por voz (Ctrl+E)"
        description="Dite comandos e mensagens diretamente no chat ou no terminal focado usando o microfone do sistema."
      >
        <div className={styles.optionList}>
          <label className={styles.optionRow}>
            <input
              type="checkbox"
              checked={settings.enabled}
              onChange={(event) => updateVoiceSettings({ enabled: event.target.checked })}
            />
            <div className={styles.optionCopy}>
              <strong>Ativar atalho global Ctrl+E e botão de microfone</strong>
              <span>
                {sttSupported
                  ? 'Pressione Ctrl+E a qualquer momento para iniciar ou parar o ditado.'
                  : 'Reconhecimento de fala indisponível neste ambiente.'}
              </span>
            </div>
          </label>

          <label className={styles.optionRow}>
            <input
              type="checkbox"
              checked={settings.autoSendDictation}
              disabled={!settings.enabled}
              onChange={(event) => updateVoiceSettings({ autoSendDictation: event.target.checked })}
            />
            <div className={styles.optionCopy}>
              <strong>Enviar automaticamente após ditar</strong>
              <span>
                Quando ativado, envia a mensagem no chat ou pressiona Enter no terminal assim que o
                ditado termina.
              </span>
            </div>
          </label>

          <div className={styles.optionRow}>
            <div className={styles.optionCopy}>
              <strong>Idioma do ditado</strong>
              <span>Idioma usado pelo reconhecimento de voz.</span>
            </div>
            <select
              className={styles.select}
              value={settings.dictationLanguage}
              disabled={!settings.enabled}
              onChange={(event) => updateVoiceSettings({ dictationLanguage: event.target.value })}
            >
              {DICTATION_LANGUAGES.map((lang) => (
                <option key={lang.id} value={lang.id}>
                  {lang.label}
                </option>
              ))}
            </select>
          </div>

          <div className={styles.optionRow}>
            <div className={styles.optionCopy}>
              <strong>Testar microfone</strong>
              <span>
                {listeningState === 'listening'
                  ? 'Ouvindo... clique em Parar (ou Ctrl+E) para transcrever.'
                  : listeningState === 'transcribing'
                    ? 'Transcrevendo áudio offline...'
                    : lastSample
                      ? `Última transcrição: "${lastSample}"`
                      : listeningError
                        ? `Erro: ${listeningError}`
                        : 'Clique para testar a captura de voz.'}
              </span>
            </div>
            <Button
              size="sm"
              type="button"
              disabled={!settings.enabled || !sttSupported || listeningState === 'transcribing'}
              onClick={() => toggleGlobalDictation((text) => setLastSample(text))}
            >
              {listeningState === 'listening' ? <MicOff size={14} /> : <Mic size={14} />}
              {listeningState === 'listening'
                ? 'Parar'
                : listeningState === 'transcribing'
                  ? 'Transcrevendo...'
                  : 'Testar ditado'}
            </Button>
          </div>
        </div>
      </SettingsSection>

      <SettingsSection
        id="voice-tts"
        title="Leitura em voz alta (TTS)"
        description="Faça o Daedalus ler o resumo das respostas dos agentes em voz alta usando as vozes do sistema."
      >
        <div className={styles.optionList}>
          <label className={styles.optionRow}>
            <input
              type="checkbox"
              checked={settings.speakReplies}
              disabled={!settings.enabled || !ttsSupported}
              onChange={(event) => updateVoiceSettings({ speakReplies: event.target.checked })}
            />
            <div className={styles.optionCopy}>
              <strong>Ler respostas dos agentes automaticamente</strong>
              <span>
                {ttsSupported
                  ? 'Narra o início da resposta quando um agente conclui um turno.'
                  : 'Síntese de voz indisponível neste ambiente.'}
              </span>
            </div>
          </label>

          <div className={styles.optionRow}>
            <div className={styles.optionCopy}>
              <strong>Voz do sistema</strong>
              <span>Escolha qual voz instalada no Windows será usada.</span>
            </div>
            <select
              className={styles.select}
              value={settings.ttsVoiceUri}
              disabled={!settings.enabled || !ttsSupported}
              onChange={(event) => updateVoiceSettings({ ttsVoiceUri: event.target.value })}
            >
              <option value="">Padrão do sistema</option>
              {voices.map((voice) => (
                <option key={voice.voiceURI} value={voice.voiceURI}>
                  {voice.name} ({voice.lang})
                </option>
              ))}
            </select>
          </div>

          <div className={styles.optionRow}>
            <div className={styles.optionCopy}>
              <strong>Velocidade da fala ({settings.ttsRate.toFixed(1)}x)</strong>
              <span>Ajuste o ritmo da narração.</span>
            </div>
            <input
              type="range"
              min="0.6"
              max="1.8"
              step="0.1"
              value={settings.ttsRate}
              disabled={!settings.enabled || !ttsSupported}
              onChange={(event) => updateVoiceSettings({ ttsRate: Number(event.target.value) })}
            />
          </div>

          <div className={styles.optionRow}>
            <div className={styles.optionCopy}>
              <strong>Testar voz</strong>
              <span>Reproduz uma frase de exemplo com a voz e velocidade selecionadas.</span>
            </div>
            <div className={styles.cliActions}>
              <Button
                size="sm"
                type="button"
                disabled={!settings.enabled || !ttsSupported}
                onClick={() => speakText('Olá, eu sou o Daedalus. Tudo pronto para orquestrar.')}
              >
                <Volume2 size={14} />
                Testar voz
              </Button>
              <Button
                size="sm"
                type="button"
                disabled={!ttsSupported}
                onClick={() => stopSpeaking()}
              >
                Parar
              </Button>
            </div>
          </div>
        </div>
      </SettingsSection>
    </>
  )
}
