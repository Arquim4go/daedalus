import { applyBootAppearance } from './lib/appearance/bootAppearance'

if (import.meta.env.DEV) {
  document.title = '(DEV) Daedalus'
}

// Paint the startup screen with the last known theme; App.tsx takes over after hydration.
applyBootAppearance()
