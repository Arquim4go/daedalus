import { Minus, Plus, RotateCcw, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { APP_ICON_OPTIONS, getThemeIcon } from '../../../lib/appearance/themeIcons'
import { UI_THEME_OPTIONS, useThemeOptions } from '../../../lib/appearance/themes'
import { useT } from '../../../lib/i18n'
import { sidebarTabContributions, sidebarTabLabel, useContributions } from '../../../lib/plugins'
import type { Theme } from '../../../lib/types'
import { UI_ZOOM_LIMITS, useProjectsStore } from '../../../stores/projectsStore'
import { Segmented, SettingRow, SettingRows } from './appearance/appearanceControls'
import { AppearancePreview } from './appearance/AppearancePreview'
import { TerminalThemeGrid, ThemeGrid } from './appearance/ThemeTiles'
import appearance from './AppearancePage.module.css'
import styles from './PreferencesModal.module.css'
import { SettingsSection } from './primitives'

const OPACITY_PERCENT = { min: 60, max: 100, step: 5 } as const
const CUSTOM_THEMES_KEY = 'daedalus.customCssThemes'

type CustomCssTheme = {
  id: string
  name: string
  css: string
}

function loadCustomCssThemes(): CustomCssTheme[] {
  try {
    const raw = window.localStorage.getItem(CUSTOM_THEMES_KEY)
    const parsed = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function applyCustomCssTag(theme: CustomCssTheme | null) {
  const existing = document.getElementById('daedalus-custom-theme-style')
  if (!theme) {
    existing?.remove()
    return
  }
  const el = existing ?? document.createElement('style')
  el.id = 'daedalus-custom-theme-style'
  el.textContent = theme.css
  if (!el.parentNode) document.head.appendChild(el)
}

export function AppearancePage() {
  const t = useT()
  const themeOptions = useThemeOptions()
  const contributedViews = useContributions(sidebarTabContributions)
  const visualStyle = useProjectsStore((state) => state.preferences.visualStyle)
  const sidebarLayout = useProjectsStore((state) => state.preferences.sidebarLayout)
  const motionPreference = useProjectsStore((state) => state.preferences.motionPreference)
  const appIconTheme = useProjectsStore((state) => state.preferences.appIconTheme)
  const terminalTheme = useProjectsStore((state) => state.preferences.terminalTheme)
  const uiZoom = useProjectsStore((state) => state.preferences.uiZoom)
  const topbarStyle = useProjectsStore((state) => state.preferences.topbarStyle)
  const viewPlacements = useProjectsStore((state) => state.preferences.viewPlacements)
  const windowOpacity = useProjectsStore((state) => state.preferences.windowOpacity)
  const setUiTheme = useProjectsStore((state) => state.setUiTheme)
  const setTerminalTheme = useProjectsStore((state) => state.setTerminalTheme)
  const setUiZoom = useProjectsStore((state) => state.setUiZoom)
  const setPreferences = useProjectsStore((state) => state.setPreferences)

  const shownTheme: Theme = 'elite-pure-black'
  const opacityPercent = Math.round(windowOpacity * 100)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const [customThemes, setCustomThemes] = useState<CustomCssTheme[]>(loadCustomCssThemes)
  const [activeCustomId, setActiveCustomId] = useState<string | null>(() => {
    try {
      return window.localStorage.getItem(`${CUSTOM_THEMES_KEY}.active`)
    } catch {
      return null
    }
  })

  useEffect(() => {
    const found = customThemes.find((item) => item.id === activeCustomId) ?? null
    applyCustomCssTag(found)
  }, [activeCustomId, customThemes])

  const saveCustomThemes = (next: CustomCssTheme[], nextActive: string | null) => {
    setCustomThemes(next)
    setActiveCustomId(nextActive)
    try {
      window.localStorage.setItem(CUSTOM_THEMES_KEY, JSON.stringify(next))
      if (nextActive) window.localStorage.setItem(`${CUSTOM_THEMES_KEY}.active`, nextActive)
      else window.localStorage.removeItem(`${CUSTOM_THEMES_KEY}.active`)
    } catch {
      // ignore storage errors
    }
  }

  const chooseTheme = () => {
    saveCustomThemes(customThemes, null)
    setUiTheme('elite-pure-black')
  }

  const onImportThemeFile = async (file: File) => {
    const css = await file.text()
    const id = `custom-${Date.now()}`
    const name = file.name.replace(/\.css$/i, '') || 'Tema customizado'
    const next = [...customThemes, { id, name, css }]
    saveCustomThemes(next, id)
  }

  return (
    <>
      <div className={appearance.previewBlock}>
        <AppearancePreview
          theme={shownTheme}
          terminalTheme={terminalTheme ?? shownTheme}
          visualStyle={visualStyle}
          sidebarLayout={sidebarLayout}
          label={t('prefs.appearancePreviewLabel')}
        />
        <span className={appearance.previewHint}>{t('prefs.appearancePreviewHint')}</span>
      </div>

      <SettingsSection
        id="ui-theme"
        title={t('prefs.uiTheme')}
        description={t('prefs.uiThemeDesc')}
      >
        <ThemeGrid
          options={UI_THEME_OPTIONS}
          selected={activeCustomId ? ('' as Theme) : shownTheme}
          onSelect={chooseTheme}
        />
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 10 }}>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <input
              ref={fileInputRef}
              type="file"
              accept=".css"
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0]
                e.target.value = ''
                if (f) void onImportThemeFile(f)
              }}
            />
            <button
              type="button"
              className={styles.secondaryButton}
              onClick={() => fileInputRef.current?.click()}
            >
              <Plus size={14} />
              Adicionar tema (.css)
            </button>
          </div>
          {customThemes.map((item) => {
            const isActive = activeCustomId === item.id
            return (
              <div
                key={item.id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  padding: '6px 10px',
                  borderRadius: 8,
                  border: `1px solid ${isActive ? 'var(--border-strong)' : 'var(--border-subtle)'}`,
                }}
              >
                <button
                  type="button"
                  onClick={() => saveCustomThemes(customThemes, isActive ? null : item.id)}
                  style={{
                    border: 'none',
                    background: 'transparent',
                    color: 'var(--fg)',
                    fontSize: 12,
                    fontWeight: isActive ? 600 : 400,
                    cursor: 'pointer',
                    textAlign: 'left',
                    flex: 1,
                  }}
                >
                  {item.name} {isActive ? '· Ativo' : ''}
                </button>
                <button
                  type="button"
                  aria-label="Remover tema"
                  onClick={() => {
                    const next = customThemes.filter((tItem) => tItem.id !== item.id)
                    saveCustomThemes(next, isActive ? null : activeCustomId)
                  }}
                  style={{
                    border: 'none',
                    background: 'transparent',
                    color: 'var(--fg-muted)',
                    cursor: 'pointer',
                  }}
                >
                  <Trash2 size={13} />
                </button>
              </div>
            )
          })}
        </div>
      </SettingsSection>

      <SettingsSection
        id="terminal-theme"
        title={t('prefs.terminalTheme')}
        description={t('prefs.terminalThemeDesc')}
      >
        <TerminalThemeGrid
          options={themeOptions}
          selected={terminalTheme}
          uiTheme={shownTheme}
          onSelect={setTerminalTheme}
        />
      </SettingsSection>

      <SettingsSection id="layout" title={t('prefs.layout')} description={t('prefs.layoutDesc')}>
        <SettingRows>
          <SettingRow
            settingId="visual-style"
            title={t('prefs.visualStyle')}
            description={t('prefs.visualStyleDesc')}
          >
            <Segmented
              value={visualStyle}
              ariaLabel={t('prefs.visualStyle')}
              onChange={(value) => setPreferences({ visualStyle: value })}
              options={[
                { value: 'normal', label: t('prefs.visualStyleNormal') },
                { value: 'clean', label: t('prefs.visualStyleClean') },
              ]}
            />
          </SettingRow>
          <SettingRow
            settingId="sidebar-layout"
            title={t('prefs.sidebarLayout')}
            description={t('prefs.sidebarLayoutDesc')}
          >
            <Segmented
              value={sidebarLayout}
              ariaLabel={t('prefs.sidebarLayout')}
              onChange={(value) => setPreferences({ sidebarLayout: value })}
              options={[
                { value: 'sessions', label: t('prefs.sidebarLayoutSessions') },
                { value: 'minimal', label: t('prefs.sidebarLayoutMinimal') },
              ]}
            />
          </SettingRow>
          <SettingRow
            settingId="topbar-style"
            title={t('prefs.topbarStyle')}
            description={t('prefs.topbarStyleDesc')}
          >
            <Segmented
              value={topbarStyle}
              ariaLabel={t('prefs.topbarStyle')}
              onChange={(value) => setPreferences({ topbarStyle: value })}
              options={[
                { value: 'classic', label: t('prefs.topbarStyleClassic') },
                { value: 'three-areas', label: t('prefs.topbarStyleThreeAreas') },
              ]}
            />
          </SettingRow>
          {contributedViews.length === 0 ? (
            <SettingRow
              settingId="view-placement"
              title={t('prefs.viewPlacement')}
              description={t('prefs.viewPlacementEmpty')}
            >
              {null}
            </SettingRow>
          ) : (
            contributedViews.map((view, index) => {
              const label = sidebarTabLabel(t, view)
              return (
                <SettingRow
                  key={view.id}
                  settingId={index === 0 ? 'view-placement' : undefined}
                  title={label}
                  description={index === 0 ? t('prefs.viewPlacementDesc') : undefined}
                >
                  <Segmented
                    value={viewPlacements[view.id] ?? view.side}
                    ariaLabel={label}
                    onChange={(side) =>
                      setPreferences({ viewPlacements: { ...viewPlacements, [view.id]: side } })
                    }
                    options={[
                      { value: 'left', label: t('prefs.viewPlacementLeft') },
                      { value: 'right', label: t('prefs.viewPlacementRight') },
                    ]}
                  />
                </SettingRow>
              )
            })
          )}
        </SettingRows>
      </SettingsSection>

      <SettingsSection
        id="window"
        title={t('prefs.windowSection')}
        description={t('prefs.windowSectionDesc')}
      >
        <SettingRows>
          <SettingRow
            settingId="ui-zoom"
            title={t('prefs.uiZoom')}
            description={t('prefs.uiZoomDesc')}
          >
            <div className={styles.zoomControl}>
              <button
                type="button"
                onClick={() => setUiZoom(uiZoom - UI_ZOOM_LIMITS.step)}
                disabled={uiZoom <= UI_ZOOM_LIMITS.min}
                aria-label={t('prefs.zoomDecrease')}
              >
                <Minus size={15} />
              </button>
              <strong>{Math.round(uiZoom * 100)}%</strong>
              <button
                type="button"
                onClick={() => setUiZoom(uiZoom + UI_ZOOM_LIMITS.step)}
                disabled={uiZoom >= UI_ZOOM_LIMITS.max}
                aria-label={t('prefs.zoomIncrease')}
              >
                <Plus size={15} />
              </button>
              <button
                type="button"
                onClick={() => setUiZoom(1)}
                disabled={uiZoom === 1}
                aria-label={t('prefs.zoomReset')}
              >
                <RotateCcw size={15} />
              </button>
            </div>
          </SettingRow>
          <SettingRow
            settingId="window-opacity"
            title={t('prefs.windowOpacity')}
            description={t('prefs.windowOpacityHint')}
          >
            <div className={appearance.opacity}>
              <input
                type="range"
                min={OPACITY_PERCENT.min}
                max={OPACITY_PERCENT.max}
                step={OPACITY_PERCENT.step}
                value={opacityPercent}
                onChange={(event) =>
                  setPreferences({ windowOpacity: Number(event.target.value) / 100 })
                }
                aria-label={t('prefs.windowOpacity')}
              />
              <span className={appearance.value}>{opacityPercent}%</span>
              <button
                type="button"
                className={appearance.iconButton}
                onClick={() => setPreferences({ windowOpacity: 1 })}
                disabled={windowOpacity === 1}
                aria-label={t('prefs.opacityReset')}
                title={t('prefs.opacityReset')}
              >
                <RotateCcw size={13} />
              </button>
            </div>
          </SettingRow>
          <SettingRow
            settingId="motion"
            title={t('prefs.motion')}
            description={t('prefs.motionDesc')}
          >
            <Segmented
              value={motionPreference}
              ariaLabel={t('prefs.motion')}
              onChange={(value) => setPreferences({ motionPreference: value })}
              options={[
                { value: 'animated', label: t('prefs.motionAnimated') },
                { value: 'reduced', label: t('prefs.motionReduced') },
              ]}
            />
          </SettingRow>
          <SettingRow
            settingId="app-icon-theme"
            title={t('prefs.appIconTheme')}
            description={t('prefs.appIconThemeDesc')}
          >
            <div className={appearance.appIcons}>
              {APP_ICON_OPTIONS.map((icon) => (
                <button
                  key={icon.id}
                  type="button"
                  className={`${appearance.appIcon} ${appIconTheme === icon.id ? appearance.appIconActive : ''}`}
                  onClick={() => setPreferences({ appIconTheme: icon.id })}
                  aria-pressed={appIconTheme === icon.id}
                  aria-label={icon.label}
                  title={icon.label}
                >
                  <img src={getThemeIcon(icon.id, 64)} alt="" draggable={false} />
                </button>
              ))}
            </div>
          </SettingRow>
        </SettingRows>
      </SettingsSection>
    </>
  )
}
