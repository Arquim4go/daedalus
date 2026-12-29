import { Check, Copy } from 'lucide-react'
import { type ReactNode, useState } from 'react'

import type { useT } from '../../../lib/i18n'
import {
  type RemoteControlInfo,
  type TailscaleStatus,
  type TunnelStatus,
  writeClipboardText,
} from '../../../lib/tauri'
import type { Preferences } from '../../../lib/types'
import { Dropdown } from '../../ui/Dropdown'
import styles from './RemoteControlSettingsFields.module.css'

const SESSION_OPTIONS = [900, 3600, 86400]

function sessionLabel(t: ReturnType<typeof useT>, value: number) {
  if (value === 900) return t('remote.session900')
  if (value === 86400) return t('remote.session86400')
  return t('remote.session3600')
}

type RemoteControlSettingsFieldsProps = {
  t: ReturnType<typeof useT>
  preferences: Preferences
  setPreferences: (partial: Partial<Preferences>) => void
  info: RemoteControlInfo | null
  tailscale: TailscaleStatus | null
  tunnel?: TunnelStatus | null
  busy: boolean
  reachHeading?: ReactNode
  parts?: Array<'reach' | 'security'>
}

export function RemoteControlSettingsFields({
  t,
  preferences,
  setPreferences,
  info,
  tailscale,
  tunnel,
  busy,
  reachHeading,
  parts = ['reach', 'security'],
}: RemoteControlSettingsFieldsProps) {
  const reachMode =
    preferences.remoteReachMode ?? (preferences.remoteUseTailscale ? 'tailscale' : 'lan')
  const readOnly = preferences.remoteReadOnly
  const allowShellInput = preferences.remoteAllowShellInput
  const showReach = parts.includes('reach')
  const showSecurity = parts.includes('security')
  const [linkCopied, setLinkCopied] = useState(false)

  const copyDownloadLink = async () => {
    try {
      await writeClipboardText(t('remote.reachTailscaleDownloadUrl'))
      setLinkCopied(true)
      window.setTimeout(() => setLinkCopied(false), 2000)
    } catch {
      // Clipboard access can be denied by the OS; the URL is still visible as text.
    }
  }

  return (
    <div className={styles.root}>
      {showReach ? (
        <div className={styles.block}>
          {reachHeading}
          <label className={styles.setting}>
            <span>{t('remote.reachTitle')}</span>
            <Dropdown
              rootClassName={styles.select}
              value={reachMode}
              onChange={(rawValue) => {
                const mode =
                  rawValue === 'tailscale' || rawValue === 'tunnel' ? rawValue : 'lan'
                setPreferences({
                  remoteReachMode: mode,
                  remoteUseTailscale: mode === 'tailscale',
                })
              }}
              disabled={busy}
              ariaLabel={t('remote.reachTitle')}
              options={[
                {
                  value: 'tunnel',
                  label: 'Acesso Externo (Cloudflare)',
                  disabled: tunnel ? tunnel.available !== true : false,
                },
                { value: 'lan', label: t('remote.reachLan') },
                {
                  value: 'tailscale',
                  label: `${t('remote.reachTailscale')} (alternativo)`,
                  disabled: tailscale?.available !== true,
                },
              ]}
            />
          </label>
          {reachMode === 'tunnel' ? (
            <p className={styles.hint}>
              {tunnel?.available === false
                ? 'Instale o cloudflared (winget install Cloudflare.cloudflared) para ativar o Acesso Externo (Cloudflare).'
                : info?.http_url
                  ? `Túnel ativo: ${info.http_url}`
                  : 'Conecta de qualquer lugar (4G/5G ou outro Wi-Fi) através do Cloudflare Tunnel.'}
            </p>
          ) : reachMode === 'tailscale' ? (
            <>
              <p className={styles.hint}>
                {tailscale?.available
                  ? t('remote.reachTailscaleHint')
                  : t('remote.reachTailscaleUnavailable')}
              </p>
              {!tailscale?.available ? (
                <div className={styles.downloadRow}>
                  <code>{t('remote.reachTailscaleDownloadUrl')}</code>
                  <button
                    type="button"
                    className={styles.copyButton}
                    onClick={() => void copyDownloadLink()}
                  >
                    {linkCopied ? <Check size={13} /> : <Copy size={13} />}
                    {linkCopied
                      ? t('remote.reachTailscaleLinkCopied')
                      : t('remote.reachTailscaleCopyLink')}
                  </button>
                </div>
              ) : null}
            </>
          ) : null}
        </div>
      ) : null}

      {showSecurity ? (
        <>
          <div className={styles.block}>
            <label className={styles.settingRow}>
              <span className={styles.settingCopy}>
                <span className={styles.settingLabel}>{t('remote.maxDevices')}</span>
                <span className={styles.settingCaption}>{t('remote.maxDevicesHint')}</span>
              </span>
              <Dropdown
                rootClassName={styles.select}
                value={String(preferences.remoteMaxDevices)}
                onChange={(rawValue) => setPreferences({ remoteMaxDevices: Number(rawValue) })}
                disabled={busy}
                ariaLabel={t('remote.maxDevices')}
                options={[1, 2, 3, 4].map((value) => ({
                  value: String(value),
                  label: String(value),
                }))}
              />
            </label>
            <label className={styles.settingRow}>
              <span className={styles.settingCopy}>
                <span className={styles.settingLabel}>{t('remote.sessionExpiry')}</span>
                <span className={styles.settingCaption}>{t('remote.sessionExpiryHint')}</span>
              </span>
              <Dropdown
                rootClassName={styles.select}
                value={String(preferences.remoteSessionExpirySecs)}
                onChange={(rawValue) =>
                  setPreferences({ remoteSessionExpirySecs: Number(rawValue) })
                }
                disabled={busy}
                ariaLabel={t('remote.sessionExpiry')}
                options={SESSION_OPTIONS.map((value) => ({
                  value: String(value),
                  label: sessionLabel(t, value),
                }))}
              />
            </label>
            <label className={styles.settingRow}>
              <span className={styles.settingCopy}>
                <span className={styles.settingLabel}>{t('remote.readOnly')}</span>
                <span className={styles.settingCaption}>{t('remote.readOnlyHint')}</span>
              </span>
              <Dropdown
                rootClassName={styles.select}
                value={readOnly ? 'on' : 'off'}
                onChange={(rawValue) => setPreferences({ remoteReadOnly: rawValue === 'on' })}
                disabled={busy}
                ariaLabel={t('remote.readOnly')}
                options={[
                  { value: 'on', label: t('remote.readOnlyOn') },
                  { value: 'off', label: t('remote.readOnlyOff') },
                ]}
              />
            </label>
            <label className={styles.settingRow}>
              <span className={styles.settingCopy}>
                <span className={styles.settingLabel}>{t('remote.shellInput')}</span>
                <span className={styles.settingCaption}>{t('remote.shellInputHint')}</span>
              </span>
              <Dropdown
                rootClassName={styles.select}
                value={allowShellInput ? 'on' : 'off'}
                onChange={(rawValue) =>
                  setPreferences({ remoteAllowShellInput: rawValue === 'on' })
                }
                disabled={busy || readOnly}
                ariaLabel={t('remote.shellInput')}
                options={[
                  { value: 'off', label: t('remote.shellInputOff') },
                  { value: 'on', label: t('remote.shellInputOn') },
                ]}
              />
            </label>
            <label className={styles.settingRow}>
              <span className={styles.settingCopy}>
                <span className={styles.settingLabel}>{t('remote.autoStart')}</span>
                <span className={styles.settingCaption}>{t('remote.autoStartHint')}</span>
              </span>
              <Dropdown
                rootClassName={styles.select}
                value={preferences.remoteAutoStart ? 'on' : 'off'}
                onChange={(rawValue) =>
                  setPreferences({ remoteAutoStart: rawValue === 'on' })
                }
                disabled={busy}
                ariaLabel={t('remote.autoStart')}
                options={[
                  { value: 'off', label: t('remote.autoStartOff') },
                  { value: 'on', label: t('remote.autoStartOn') },
                ]}
              />
            </label>
          </div>

          <p className={styles.securityNote}>
            {t(
              info?.reach_mode === 'tailscale'
                ? 'remote.settingsSecurityNoteTailscale'
                : 'remote.settingsSecurityNote',
            )}
          </p>
        </>
      ) : null}
    </div>
  )
}
