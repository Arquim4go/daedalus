import { useT } from '../../../lib/i18n'
import { PROFILE_AVATAR_PRESETS, type ProfileAvatarPresetId } from '../../../lib/projects/profile'
import styles from './ProfileAvatarPresets.module.css'

const PRESET_LABELS: Record<ProfileAvatarPresetId, { en: string; pt: string; zh: string }> = {
  archmage: { en: 'Archmage', pt: 'Arquimago', zh: '大法师' },
  knight: { en: 'Knight', pt: 'Cavaleiro', zh: '骑士' },
  rogue: { en: 'Rogue', pt: 'Ladino', zh: '潜行者' },
  necromancer: { en: 'Necromancer', pt: 'Necromante', zh: '死灵法师' },
}

export function ProfileAvatarPresets({
  value,
  onSelect,
}: {
  value: string
  onSelect: (nextValue: string) => void
}) {
  const t = useT()
  const trimmed = value.trim()
  const activeId: ProfileAvatarPresetId | null =
    trimmed === ''
      ? 'archmage'
      : trimmed.startsWith('preset:')
        ? (trimmed.slice('preset:'.length) as ProfileAvatarPresetId)
        : null

  return (
    <div className={styles.row}>
      <span className={styles.label}>{t('prefs.profileClasses')}</span>
      <div className={styles.grid} role="radiogroup" aria-label={t('prefs.profileClasses')}>
        {PROFILE_AVATAR_PRESETS.map((preset) => {
          const active = activeId === preset.id
          const label = t(`prefs.profileClass.${preset.id}`) || PRESET_LABELS[preset.id].en
          return (
            <button
              key={preset.id}
              type="button"
              role="radio"
              aria-checked={active}
              data-active={active}
              className={styles.item}
              onClick={() => onSelect(preset.id === 'archmage' ? '' : `preset:${preset.id}`)}
            >
              <img className={styles.thumb} src={preset.url} alt={label} draggable={false} />
              <span className={styles.name}>{label}</span>
            </button>
          )
        })}
      </div>
    </div>
  )
}
