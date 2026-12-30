import { localMediaUrl } from '../../lib/platform/mediaUrl'
import styles from './VideoPreview.module.css'

export function VideoPreview({
  path,
  className,
  autoPlay = false,
}: {
  path: string
  className?: string
  autoPlay?: boolean
}) {
  return (
    <video
      className={`${styles.video} ${className ?? ''}`}
      controls
      autoPlay={autoPlay}
      playsInline
      preload="metadata"
      src={localMediaUrl(path)}
    >
      <track kind="captions" />
    </video>
  )
}
