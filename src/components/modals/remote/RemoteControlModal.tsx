import { Loader2, Smartphone, Wifi, WifiOff } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'

import { useT } from '../../../lib/i18n'
import { requestRemoteControlPreference } from '../../../lib/remote/remoteControlConsent'
import {
  openRemoteControlPairing,
  type RemoteControlInfo,
  remoteControlInfo,
  remoteControlRevoke,
  remoteControlTailscaleStatus,
  remoteControlTunnelStatus,
  setRemoteControlPermanentAccess,
  type TailscaleStatus,
  type TunnelStatus,
} from '../../../lib/tauri'
import { useProjectsStore } from '../../../stores/projectsStore'
import { useUiStore } from '../../../stores/uiStore'
import { Button } from '../../ui/Button'
import { Modal } from '../../ui/Modal'
import styles from './RemoteControlModal.module.css'
import { RemoteControlSettingsFields } from './RemoteControlSettingsFields'
import { RemotePairingQr } from './RemotePairingQr'

export function RemoteControlModal() {
  const t = useT()
  const open = useUiStore((state) => state.openModal === 'remoteControl')
  const closeModal = useUiStore((state) => state.closeModal)
  const openModal = useUiStore((state) => state.openModal_)
  const preferences = useProjectsStore((state) => state.preferences)
  const setPreferences = useProjectsStore((state) => state.setPreferences)
  const [info, setInfo] = useState<RemoteControlInfo | null>(null)
  const [tailscale, setTailscale] = useState<TailscaleStatus | null>(null)
  const [tunnel, setTunnel] = useState<TunnelStatus | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [relayCodeDraft, setRelayCodeDraft] = useState('')
  const [permanentPinDraft, setPermanentPinDraft] = useState('')
  const [permanentSaved, setPermanentSaved] = useState(false)

  useEffect(() => {
    if (!info) return
    setRelayCodeDraft((prev) => prev || info.relay_code || '')
    setPermanentPinDraft((prev) => (prev === '' && info.permanent_pin ? info.permanent_pin : prev))
  }, [info])
  const refresh = useCallback(async () => {
    try {
      setInfo(await remoteControlInfo())
      setError(null)
    } catch (value) {
      setError(String(value))
    }
  }, [])

  useEffect(() => {
    if (!open) return
    let autoOpened = false
    const load = async () => {
      try {
        const next = await remoteControlInfo()
        if (next.enabled && !next.pairing_open && !autoOpened) {
          autoOpened = true
          setInfo(await openRemoteControlPairing())
        } else {
          setInfo(next)
        }
        setError(null)
      } catch (value) {
        setError(String(value))
      }
    }
    void load()
    const timer = window.setInterval(() => void refresh(), 1000)
    return () => window.clearInterval(timer)
  }, [open, refresh])

  useEffect(() => {
    if (!open) return
    const check = () => {
      void remoteControlTailscaleStatus()
        .then(setTailscale)
        .catch(() => undefined)
      void remoteControlTunnelStatus()
        .then(setTunnel)
        .catch(() => undefined)
    }
    check()
    const timer = window.setInterval(check, 5000)
    return () => window.clearInterval(timer)
  }, [open])

  const run = async (operation: () => Promise<RemoteControlInfo>) => {
    setBusy(true)
    try {
      setInfo(await operation())
      setError(null)
    } catch (value) {
      setError(String(value))
    } finally {
      setBusy(false)
    }
  }

  const enabled = info?.enabled === true
  const pairingOpen = info?.pairing_open === true

  return (
    <Modal
      open={open}
      onClose={closeModal}
      title={t('remote.title')}
      width={620}
      footer={
        <>
          {enabled ? (
            <Button
              variant="danger"
              type="button"
              onClick={() => requestRemoteControlPreference(false, preferences, setPreferences, t)}
              disabled={busy}
            >
              <WifiOff size={14} />
              {t('remote.disable')}
            </Button>
          ) : (
            <Button
              variant="primary"
              type="button"
              onClick={() => requestRemoteControlPreference(true, preferences, setPreferences, t)}
              disabled={busy}
            >
              <Wifi size={14} />
              {t('remote.enable')}
            </Button>
          )}
          <Button type="button" onClick={closeModal}>
            {t('common.close')}
          </Button>
        </>
      }
    >
      <div className={styles.hero}>
        <span className={`${styles.heroIcon} ${enabled ? styles.heroIconActive : ''}`}>
          <Smartphone size={21} />
        </span>
        <div>
          <h3>{enabled ? t('remote.enabled') : t('remote.disabled')}</h3>
          <p>
            {enabled
              ? t(info?.reach_mode === 'tunnel' ? 'remote.descriptionTunnel' : 'remote.description')
              : t('remote.disabledDescription')}
          </p>
        </div>
        <span className={`${styles.status} ${enabled ? styles.statusOn : styles.statusOff}`}>
          <span className={styles.statusDot} />
          {enabled ? t('remote.statusOn') : t('remote.statusOff')}
        </span>
      </div>

      {error ? <p className={styles.error}>{error}</p> : null}

      {enabled ? (
        <>
          <div className={styles.step}>
            <span className={styles.stepEyebrow}>{t('remote.modalReachEyebrow')}</span>
            <RemoteControlSettingsFields
              t={t}
              preferences={preferences}
              setPreferences={setPreferences}
              info={info}
              tailscale={tailscale}
              tunnel={tunnel}
              busy={busy}
              parts={['reach']}
            />
          </div>

          <div className={styles.step}>
            <span className={styles.stepEyebrow}>{t('remote.modalPairEyebrow')}</span>
            <div className={styles.contentGrid}>
              {pairingOpen && info?.qr_svg && info.pairing_url ? (
                <RemotePairingQr
                  qrSvg={info.qr_svg}
                  pairingUrl={info.pairing_url}
                  expiresIn={info.pairing_expires_in}
                />
              ) : pairingOpen && info?.reach_mode === 'tunnel' ? (
                <section className={styles.qrCard}>
                  {info.tunnel_state === 'error' ? (
                    <>
                      <span className={styles.scanHint}>
                        {info.tunnel_error ?? t('remote.tunnelStartingHint')}
                      </span>
                      <Button
                        variant="primary"
                        type="button"
                        onClick={() => void run(openRemoteControlPairing)}
                        disabled={busy}
                      >
                        {t('remote.tunnelRetryAction')}
                      </Button>
                    </>
                  ) : (
                    <>
                      <Loader2 size={24} className={styles.tunnelSpinner} />
                      <span className={styles.scanHint}>
                        {info.tunnel_state === 'verifying'
                          ? t('remote.tunnelVerifyingHint')
                          : t('remote.tunnelStartingHint')}
                      </span>
                    </>
                  )}
                </section>
              ) : (
                <section className={styles.qrCard}>
                  <span className={styles.scanHint}>{t('remote.pairingClosedHint')}</span>
                  <Button
                    variant="primary"
                    type="button"
                    onClick={() => void run(openRemoteControlPairing)}
                    disabled={busy}
                  >
                    {t('remote.pairingOpenAction')}
                  </Button>
                </section>
              )}

              <section className={styles.details}>
                <div className={styles.metric}>
                  <span className={styles.metricLabel}>{t('remote.connectedDevices')}</span>
                  <strong>
                    {info?.online_devices ?? 0}/{info?.max_devices ?? 1}
                  </strong>
                  <span className={styles.metricHint}>
                    {info?.online_devices === 1
                      ? t('remote.deviceSingular')
                      : t('remote.devicePlural')}
                  </span>
                </div>
                <Button type="button" onClick={() => void run(remoteControlRevoke)} disabled={busy}>
                  {t('remote.revoke')}
                </Button>
              </section>
            </div>
            <div
              style={{
                marginTop: 12,
                padding: 12,
                borderRadius: 10,
                border: '1px solid var(--border)',
                background: 'var(--bg-surface)',
                display: 'grid',
                gap: 8,
              }}
            >
              <strong style={{ fontSize: 12.5 }}>Acesso permanente (Cloudflare sem QR Code)</strong>
              <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                Use este Código do PC + PIN permanente no app mobile para reconectar sempre, mesmo
                após reiniciar o Daedalus.
              </span>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <input
                  type="text"
                  value={relayCodeDraft}
                  onChange={(e) => {
                    setRelayCodeDraft(e.target.value.toUpperCase())
                    setPermanentSaved(false)
                  }}
                  placeholder="Código do PC (ex.: DAED-4K9M)"
                  aria-label="Código do PC"
                  disabled={busy}
                  style={{
                    flex: '1 1 150px',
                    minWidth: 0,
                    padding: '6px 10px',
                    borderRadius: 8,
                    border: '1px solid var(--border)',
                    background: 'var(--bg-base)',
                    color: 'var(--text-primary)',
                    fontSize: 12.5,
                  }}
                />
                <input
                  type="text"
                  value={permanentPinDraft}
                  onChange={(e) => {
                    setPermanentPinDraft(e.target.value)
                    setPermanentSaved(false)
                  }}
                  placeholder="PIN permanente (mín. 4 chars)"
                  aria-label="PIN permanente"
                  disabled={busy}
                  style={{
                    flex: '1 1 160px',
                    minWidth: 0,
                    padding: '6px 10px',
                    borderRadius: 8,
                    border: '1px solid var(--border)',
                    background: 'var(--bg-base)',
                    color: 'var(--text-primary)',
                    fontSize: 12.5,
                  }}
                />
                <Button
                  type="button"
                  variant="primary"
                  disabled={busy}
                  onClick={() => {
                    void run(async () => {
                      const next = await setRemoteControlPermanentAccess(
                        relayCodeDraft,
                        permanentPinDraft,
                      )
                      setRelayCodeDraft(next.relay_code ?? relayCodeDraft)
                      setPermanentPinDraft(next.permanent_pin ?? permanentPinDraft)
                      setPermanentSaved(true)
                      return next
                    })
                  }}
                >
                  {permanentSaved ? 'Salvo!' : 'Salvar código'}
                </Button>
              </div>
            </div>
          </div>
        </>
      ) : (
        <div className={styles.disabledCard}>
          <WifiOff size={18} />
          <p>{t('remote.disabledCard')}</p>
        </div>
      )}

      <p className={styles.hint}>{t('remote.hint')}</p>
      <p className={styles.securityNote}>
        {t(
          info?.reach_mode === 'tailscale'
            ? 'remote.securityNoteTailscale'
            : info?.reach_mode === 'tunnel'
              ? 'remote.securityNoteTunnel'
              : 'remote.securityNote',
        )}
      </p>

      <Button
        type="button"
        className={styles.advancedLink}
        onClick={() => {
          closeModal()
          openModal('preferences', { category: 'remoteControl' })
        }}
      >
        {t('remote.openSettings')}
      </Button>
    </Modal>
  )
}
