import type { DockItem, PhoneItem, PhoneSet, PlayerControlsPrefs, PluginPicks, StripSide } from '~/lib/playerControls'
import type { PluginCommand, PluginInfo } from '~/stores/pluginStore'
import { useLocalStorage } from '@vueuse/core'
import { computed } from 'vue'
import { KEYS } from '~/lib/persist'
import { DEFAULT_PREFS, dockItems, normalizePrefs, phoneSet, pluginKey, toggleDockItem, togglePhoneItem, togglePluginItem } from '~/lib/playerControls'
import { usePluginStore } from '~/stores/pluginStore'
import { useSessionControlStore } from '~/stores/sessionControlStore'

/** A plugin's command as a button on the player. */
export interface PluginButton {
  key: string
  plugin: PluginInfo
  command: PluginCommand
}

/**
 * The player's controls the viewer picked (lib/playerControls), shared by
 * the dock, the phone's bar and strip, and Settings.
 */
const stored = useLocalStorage<PlayerControlsPrefs>(KEYS.playerControls.key, DEFAULT_PREFS, {
  serializer: {
    read: (v) => {
      try {
        return normalizePrefs(JSON.parse(v))
      }
      catch {
        return normalizePrefs(null)
      }
    },
    write: v => JSON.stringify(v),
  },
})

export function usePlayerControls() {
  const control = useSessionControlStore()
  const plugins = usePluginStore()

  /** Every command of every plugin that is on, by key. */
  const commands = computed(() => {
    const out = new Map<string, PluginButton>()
    for (const p of plugins.commandGroups) {
      for (const c of p.commands)
        out.set(pluginKey(p.manifest.id, c.id), { key: pluginKey(p.manifest.id, c.id), plugin: p, command: c })
    }
    return out
  })
  /** The picked ones that are there now, in the order picked. */
  const picked = (where: keyof PluginPicks) => computed(() =>
    stored.value.plugins[where].map(k => commands.value.get(k)).filter((b): b is PluginButton => !!b))

  const dock = computed(() => new Set<DockItem>(dockItems(stored.value)))
  /** With edges off, Edge isn't offered anywhere. */
  const phone = computed<PhoneSet>(() => {
    const set = phoneSet(stored.value)
    if (control.settings.enabled)
      return set
    return { bar: set.bar.filter(i => i !== 'edge'), strip: set.strip.filter(i => i !== 'edge') }
  })

  return {
    prefs: computed(() => stored.value),
    dock,
    phone,
    pluginDock: picked('dock'),
    pluginStrip: picked('strip'),
    /** Plugins that are on, with their commands, for picking from. */
    pluginGroups: computed(() => plugins.commandGroups),
    runPlugin: (b: PluginButton) => plugins.runCommand(b.plugin, b.command),
    togglePlugin(where: keyof PluginPicks, key: string) {
      stored.value = togglePluginItem(stored.value, where, key)
    },
    showsDock: (id: DockItem) => dock.value.has(id),
    setDockPreset(id: string) {
      stored.value = { ...stored.value, dock: { ...stored.value.dock, preset: id } }
    },
    toggleDock(id: DockItem) {
      stored.value = toggleDockItem(stored.value, id)
    },
    setPhonePreset(id: string) {
      stored.value = { ...stored.value, phone: { ...stored.value.phone, preset: id } }
    },
    togglePhone(where: keyof PhoneSet, id: PhoneItem) {
      stored.value = togglePhoneItem(stored.value, where, id)
    },
    setStripSide(side: StripSide) {
      stored.value = { ...stored.value, phone: { ...stored.value.phone, side } }
    },
    setStripAlways(always: boolean) {
      stored.value = { ...stored.value, phone: { ...stored.value.phone, always } }
    },
  }
}
