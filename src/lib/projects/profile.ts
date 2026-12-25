import archmageAvatar from '../../assets/avatars/archmage.png'
import knightAvatar from '../../assets/avatars/knight.png'
import necromancerAvatar from '../../assets/avatars/necromancer.png'
import rogueAvatar from '../../assets/avatars/rogue.png'
import { type AppIconTheme, DEFAULT_PREFERENCES, type Preferences } from '../types'

export type ProfileAvatarPresetId = 'archmage' | 'knight' | 'rogue' | 'necromancer'

export const PROFILE_AVATAR_PRESETS: ReadonlyArray<{
  id: ProfileAvatarPresetId
  url: string
}> = [
  { id: 'archmage', url: archmageAvatar },
  { id: 'knight', url: knightAvatar },
  { id: 'rogue', url: rogueAvatar },
  { id: 'necromancer', url: necromancerAvatar },
]

const AVATAR_BY_ID: Record<ProfileAvatarPresetId, string> = {
  archmage: archmageAvatar,
  knight: knightAvatar,
  rogue: rogueAvatar,
  necromancer: necromancerAvatar,
}

export function defaultProfileImageUrl(_appIconTheme: AppIconTheme): string {
  return archmageAvatar
}

export function resolveProfileAvatarUrl(
  rawUrl: string,
  appIconTheme: AppIconTheme = DEFAULT_PREFERENCES.appIconTheme,
): string {
  const trimmed = rawUrl.trim()
  if (!trimmed) return defaultProfileImageUrl(appIconTheme)
  if (trimmed.startsWith('preset:')) {
    const id = trimmed.slice('preset:'.length) as ProfileAvatarPresetId
    if (id in AVATAR_BY_ID) return AVATAR_BY_ID[id]
  }
  return trimmed
}

export const DEFAULT_PROFILE_IMAGE_URL = defaultProfileImageUrl(DEFAULT_PREFERENCES.appIconTheme)

type ProfileAccountNameInput = {
  profileId: string
  profileName: string
  activeProfileId: string
  displayName: string
}

export function getProfileAccountName({
  profileId,
  profileName,
  activeProfileId,
  displayName,
}: ProfileAccountNameInput): string {
  const activeDisplayName = displayName.trim()
  const isDefaultPlaceholder = profileId === 'default' && profileName === 'Default'
  return profileId === activeProfileId && isDefaultPlaceholder && activeDisplayName
    ? activeDisplayName
    : profileName
}

export function getProfileImageUrl(preferences: Preferences): string | null {
  return resolveProfileAvatarUrl(preferences.profileImageUrl, preferences.appIconTheme)
}

export function getProfileInitial(displayName: string): string {
  return displayName.trim().charAt(0).toUpperCase() || '?'
}

export function getFirstName(displayName: string): string {
  return displayName.trim().split(/\s+/)[0] || 'amigo'
}
