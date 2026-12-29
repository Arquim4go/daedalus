import { Check, Copy } from 'lucide-react'
import { useState } from 'react'

import { useT } from '../../../lib/i18n'
import { Button } from '../../ui/Button'
import styles from './RemotePairingQr.module.css'

type RemotePairingQrProps = {
  qrSvg: string
  pairingUrl: string
  expiresIn: number
}

export function RemotePairingQr({ qrSvg, pairingUrl, expiresIn }: RemotePairingQrProps) {
  const t = useT()
  const [copied, setCopied] = useState(false)

  const copyLink = () => {
    void navigator.clipboard
      .writeText(pairingUrl)
      .then(() => {
        setCopied(true)
        window.setTimeout(() => setCopied(false), 2000)
      })
      .catch(() => {})
  }

  return (
    <section className={styles.card}>
      <img
        className={styles.qr}
        src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(qrSvg)}`}
        alt={t('remote.qrAlt')}
      />
      <span className={styles.scanHint}>
        {t('remote.pairingCountdown', { seconds: String(expiresIn) })}
      </span>
      <div className={styles.urlBlock}>
        <span className={styles.metricLabel}>{t('remote.urlLabel')}</span>
        <code>{pairingUrl}</code>
        <Button type="button" onClick={copyLink}>
          {copied ? <Check size={13} /> : <Copy size={13} />}
          {copied ? t('remote.copiedPairingUrl') : t('remote.copyPairingUrl')}
        </Button>
      </div>
    </section>
  )
}
