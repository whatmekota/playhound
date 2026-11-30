import { useLocalStorage } from '@vueuse/core'
import { computed } from 'vue'
import { avatarUrl, parseAvatars, withAvatars } from '~/lib/avatars'
import { KEYS } from '~/lib/persist'

/** The pictures seen so far, by lowercase username. Read through parseAvatars every time: a restored backup may hold anything. */
const stored = useLocalStorage<unknown>(KEYS.esAvatars.key, {})
const avatars = computed(() => parseAvatars(stored.value))

/** Take the `users` of a forum list answer in. */
export function rememberAvatars(users: unknown) {
  const next = withAvatars(avatars.value, users)
  if (next !== avatars.value)
    stored.value = next
}

/** The picture of `username` at `size` px, or null when the forum never showed it. */
export function avatarFor(username: string | null | undefined, size = 48): string | null {
  return username ? avatarUrl(avatars.value[username.toLowerCase()], size) : null
}
