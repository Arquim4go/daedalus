import { convertFileSrc } from '@tauri-apps/api/core'
import {
  AppWindow,
  ArrowUpRight,
  Copy,
  ExternalLink,
  Eye,
  FolderOpen,
  LayoutGrid,
} from 'lucide-react'
import { type MouseEvent, type ReactNode, useContext, useRef, useState } from 'react'

import { useOnClickOutside } from '../../hooks/useOnClickOutside'
import { useOnEscape } from '../../hooks/useOnEscape'
import { normalizeBrowserUrl } from '../../lib/browser/browserUrl'
import { getLocale, translate, useT } from '../../lib/i18n'
import { localMediaUrl } from '../../lib/platform/mediaUrl'
import { openInBrowser, openInFileExplorer, writeClipboardText } from '../../lib/tauri'
import { useProjectsStore } from '../../stores/projectsStore'
import { useUiStore } from '../../stores/uiStore'
import { LinkMenu, type LinkMenuItem } from '../ui/LinkMenu'
import { type LinkMenuPosition, linkMenuPosition } from '../ui/LinkMenu/linkMenuPosition'
import { ChatMediaContext, useChatLightbox } from './chatLightbox'
import styles from './ChatLink.module.css'

const EXTERNAL_LINK = /^https?:\/\//i
const LOCAL_IMAGE_RE = /\.(png|jpe?g|webp|gif|bmp|svg|ico)$/i
const LOCAL_VIDEO_RE = /\.(mp4|webm|mov|m4v|mkv|avi|ogv)$/i
const LOCAL_PREVIEW_PANE_RE =
  /\.(md|txt|log|json|csv|ts|tsx|js|jsx|py|rs|lua|css|html?|toml|ya?ml|xml|sql|sh)$/i

function resolveLocalTarget(rawHref: string, cwd: string): string | null {
  const trimmed = rawHref.trim()
  if (
    !trimmed ||
    EXTERNAL_LINK.test(trimmed) ||
    /^(mailto:|tel:|data:|javascript:|#)/i.test(trimmed)
  ) {
    return null
  }
  let withoutAnchor = trimmed.split('#')[0]?.split('?')[0] ?? trimmed
  if (/^file:\/\//i.test(withoutAnchor)) {
    withoutAnchor = withoutAnchor.replace(/^file:\/\/\/?/i, '')
    if (!/^[A-Za-z]:[\\/]/.test(withoutAnchor) && !withoutAnchor.startsWith('/')) {
      withoutAnchor = `/${withoutAnchor}`
    }
  }
  let decoded = withoutAnchor
  try {
    decoded = decodeURIComponent(withoutAnchor)
  } catch {
    // Keep as-is if percent decoding fails on literal % signs.
  }
  // Strip `:line:col` suffix on plain file paths (e.g. `D:/repo/src/app.ts:42:10` -> `D:/repo/src/app.ts`).
  decoded = decoded.replace(/(^|[\\/][^\\/]+):\d+(?::\d+)?$/, '$1')
  if (!decoded) return null

  const isAbsolute =
    /^[A-Za-z]:[\\/]/.test(decoded) || decoded.startsWith('\\\\') || decoded.startsWith('/')
  if (isAbsolute) return decoded

  const base = cwd.trim().replace(/[\\/]+$/, '')
  if (!base) return decoded
  const rel = decoded.replace(/^\.[\\/]+/, '')
  return `${base}/${rel}`
}

async function revealInFolder(targetPath: string): Promise<void> {
  try {
    await openInFileExplorer(targetPath)
  } catch (err) {
    useUiStore.getState().pushToast({
      title: translate(getLocale(), 'xterm.toastRevealFolderFail'),
      body: String(err),
    })
  }
}

async function openExternal(target: string): Promise<void> {
  try {
    await openInBrowser(target)
  } catch (err) {
    useUiStore.getState().pushToast({
      title: translate(getLocale(), 'xterm.toastOpenBrowserFail'),
      body: String(err),
    })
  }
}

async function copyTarget(target: string): Promise<void> {
  try {
    await writeClipboardText(target)
    useUiStore
      .getState()
      .pushToast({ title: translate(getLocale(), 'xterm.toastCopied'), body: target })
  } catch (err) {
    useUiStore.getState().pushToast({
      title: translate(getLocale(), 'xterm.toastCopyFail'),
      body: String(err),
    })
  }
}

function openInGrid(projectId: string, target: string): void {
  const url = normalizeBrowserUrl(target)
  if (!url) return
  useProjectsStore.getState().createWebPane(projectId, { url })
  useUiStore.getState().setActiveView('workspace')
}

type ChatLinkProps = { href?: string; children: ReactNode }

export function ChatLink({ href, children }: ChatLinkProps): ReactNode {
  const t = useT()
  const { owner, cwd } = useContext(ChatMediaContext)
  const projectId = useProjectsStore((s) => s.activeProjectId)
  const [menu, setMenu] = useState<LinkMenuPosition | null>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const close = () => setMenu(null)
  useOnClickOutside(menuRef, close, menu !== null)
  useOnEscape(close, menu !== null, { capture: true })

  if (!href) return <span>{children}</span>
  const external = EXTERNAL_LINK.test(href)
  const localTarget = external ? null : resolveLocalTarget(href, cwd)
  const isLocalImage = Boolean(localTarget && LOCAL_IMAGE_RE.test(localTarget))
  const isLocalVideo = Boolean(localTarget && LOCAL_VIDEO_RE.test(localTarget))
  const isLocalPanePreview = Boolean(
    localTarget && projectId && LOCAL_PREVIEW_PANE_RE.test(localTarget),
  )
  const canPreviewLocal = isLocalImage || isLocalVideo || isLocalPanePreview

  const openLocalPreview = () => {
    if (!localTarget) return
    if (isLocalImage || isLocalVideo) {
      const name = localTarget.split(/[/\\]/).pop() || localTarget
      useChatLightbox.getState().open({
        kind: isLocalVideo ? 'video' : 'image',
        src: isLocalVideo ? localMediaUrl(localTarget) : convertFileSrc(localTarget),
        alt: name,
        owner,
        source: localTarget,
      })
      return
    }
    if (isLocalPanePreview && projectId) {
      const pane = useProjectsStore.getState().createFilePane(projectId, { filePath: localTarget })
      useUiStore.getState().setActiveTerminal(projectId, pane.id)
      useUiStore.getState().setActiveView('workspace')
    }
  }

  const onClick = (event: MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault()
    event.stopPropagation()
    if (external && (event.ctrlKey || event.metaKey)) {
      void openExternal(href)
      return
    }
    if (localTarget && (event.ctrlKey || event.metaKey)) {
      void revealInFolder(localTarget)
      return
    }
    if (canPreviewLocal) {
      openLocalPreview()
      return
    }
    setMenu(menu ? null : linkMenuPosition(event.currentTarget.getBoundingClientRect()))
  }

  const onContextMenu = (event: MouseEvent<HTMLAnchorElement>) => {
    if (!localTarget) return
    event.preventDefault()
    event.stopPropagation()
    setMenu(linkMenuPosition(event.currentTarget.getBoundingClientRect()))
  }

  const items: LinkMenuItem[] = []
  if (external && projectId) {
    items.push({
      id: 'grid',
      icon: <LayoutGrid size={15} />,
      label: t('xterm.openInGrid'),
      onSelect: () => openInGrid(projectId, href),
    })
  }
  if (external) {
    items.push(
      {
        id: 'app',
        icon: <AppWindow size={15} />,
        label: t('xterm.openInApp'),
        onSelect: () => useUiStore.getState().openLinkViewer(href),
      },
      {
        id: 'browser',
        icon: <ExternalLink size={15} />,
        label: t('xterm.openInBrowser'),
        onSelect: () => void openExternal(href),
      },
    )
  }
  if (canPreviewLocal) {
    items.push({
      id: 'preview',
      icon: <Eye size={15} />,
      label: t('xterm.openPreview'),
      onSelect: openLocalPreview,
    })
  }
  items.push({
    id: 'copy',
    icon: <Copy size={15} />,
    label: t('xterm.copy'),
    onSelect: () => void copyTarget(localTarget ?? href),
  })
  if (localTarget) {
    items.push({
      id: 'reveal',
      icon: <FolderOpen size={15} />,
      label: t('xterm.revealInFolder'),
      onSelect: () => void revealInFolder(localTarget),
    })
  }

  return (
    <>
      <a
        href={href}
        className={styles.link}
        title={localTarget ?? href}
        onClick={onClick}
        onContextMenu={onContextMenu}
      >
        {children}
        {external ? <ArrowUpRight size={12} className={styles.icon} aria-hidden /> : null}
      </a>
      {menu ? (
        <LinkMenu
          ref={menuRef}
          text={localTarget ?? href}
          position={menu}
          items={items}
          label={t('xterm.linkMenu')}
          closeLabel={t('common.close')}
          onClose={close}
        />
      ) : null}
    </>
  )
}
