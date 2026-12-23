/**
 * The sections of Settings: one list for the dialog's nav and for the command
 * palette's "Settings: …" entries.
 */
import { useUpdates } from '~/composables/useUpdates'
import { desktop } from '~/lib/browserApi'
import { isAndroidApp } from '~/lib/platform'

export type SectionId = 'android' | 'appearance' | 'playback' | 'controls' | 'edges' | 'startup' | 'safety' | 'privacy' | 'library' | 'network' | 'keyboard' | 'discord' | 'plugins' | 'updates' | 'about'
export interface SectionDef { id: SectionId, label: string, icon: string }
/** The sections, under a heading each group (the Android app's own section comes first, with none). */
const ALL_GROUPS: { label: string, items: SectionDef[] }[] = [
  { label: '', items: [
    { id: 'android', label: 'Android app', icon: 'i-carbon-mobile' },
  ] },
  { label: 'Look', items: [
    { id: 'appearance', label: 'Appearance', icon: 'i-carbon-color-palette' },
    { id: 'controls', label: 'Player controls', icon: 'i-carbon-settings-adjust' },
  ] },
  { label: 'Playback', items: [
    { id: 'playback', label: 'Playback', icon: 'i-carbon-play-outline' },
    { id: 'edges', label: 'Edges and finishes', icon: 'i-carbon-hourglass' },
    { id: 'safety', label: 'Safety', icon: 'i-carbon-security' },
    { id: 'keyboard', label: 'Keyboard', icon: 'i-carbon-keyboard' },
  ] },
  { label: 'Library and network', items: [
    { id: 'library', label: 'Library', icon: 'i-carbon-folder' },
    { id: 'network', label: 'Network', icon: 'i-carbon-network-3' },
    { id: 'plugins', label: 'Plugins', icon: 'i-carbon-application' },
    { id: 'discord', label: 'Discord', icon: 'i-carbon-logo-discord' },
  ] },
  { label: 'System', items: [
    { id: 'startup', label: 'Startup', icon: 'i-carbon-rocket' },
    { id: 'privacy', label: 'Privacy', icon: 'i-carbon-locked' },
    { id: 'updates', label: 'Updates', icon: 'i-carbon-renew' },
    { id: 'about', label: 'About', icon: 'i-carbon-information' },
  ] },
]
/**
 * What this build has something to show for: the Android app has its own
 * section and no Discord; Discord's Rich Presence and the updater are the
 * desktop app's (the updater the Android app's too), so in a browser those
 * two sections, which had one sentence each, are left out.
 */
function offered(id: SectionId): boolean {
  if (id === 'android')
    return isAndroidApp
  if (id === 'discord')
    return !isAndroidApp && !!desktop?.presence
  if (id === 'updates')
    return useUpdates().supported
  return true
}
/** The groups this build shows, in order. */
export const SETTINGS_GROUPS = ALL_GROUPS.map(g => ({ ...g, items: g.items.filter(s => offered(s.id)) })).filter(g => g.items.length)
/** Every section this build shows. */
export const SETTINGS_SECTIONS: SectionDef[] = SETTINGS_GROUPS.flatMap(g => g.items)
