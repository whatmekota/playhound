import { isThemeId, normaliseAppearance } from '~/lib/appearance'
import { onAndroid, storage } from '~/lib/browserApi'
import { saveFile } from '~/lib/saveFile'
import { useAppearanceStore } from '~/stores/appearanceStore'
import { useDeviceStore } from '~/stores/deviceStore'
import { usePlayerStore } from '~/stores/playerStore'
import { useThemeStore } from '~/stores/themeStore'
import { toast } from './useToast'

const GOON_VERSION = 1

export function useSettings() {
  const deviceStore = useDeviceStore()

  function save() {
    storage.set('ph:device.config', deviceStore.serialize())
  }

  function load() {
    const data = storage.get('ph:device.config')
    deviceStore.deserialize(data)
  }

  /** Collect ALL app settings into a single object */
  function exportAll(): object {
    const playerStore = usePlayerStore()
    const themeStore = useThemeStore()
    return {
      _version: GOON_VERSION,
      _app: 'playhound',
      _exportedAt: new Date().toISOString(),
      device: deviceStore.serialize(),
      player: {
        volume: playerStore.volume,
        isMuted: playerStore.isMuted,
        playbackSpeed: playerStore.playbackSpeed,
      },
      theme: themeStore.current,
      appearance: { ...useAppearanceStore().state },
    }
  }

  /** Settings as a .goon file: a download, or Android's Save as screen in the app. */
  async function downloadGoon() {
    const data = exportAll()
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
    try {
      const r = await saveFile(blob, `playhound-settings-${new Date().toISOString().slice(0, 10)}.goon`, { dialog: false })
      if (r.kind === 'saved')
        toast.success('Settings saved', { detail: r.name, icon: 'i-carbon-save' })
    }
    catch (err) {
      toast.error('Could not save the settings', { detail: (err as Error)?.message })
    }
  }

  /** Import settings from a .goon file (opens file picker) */
  function importGoon(): Promise<void> {
    return new Promise((resolve, reject) => {
      const input = document.createElement('input')
      input.type = 'file'
      // Android knows no type for .goon and would grey the files out.
      if (!onAndroid())
        input.accept = '.goon,application/json'
      input.onchange = async () => {
        const file = input.files?.[0]
        if (!file) { resolve(); return }
        try {
          const text = await file.text()
          const data = JSON.parse(text)
          // MWHOPlayer is the pre-merge name; keep reading files it exported
          if (data._app !== 'playhound' && data._app !== 'MWHOPlayer')
            throw new Error('Not a playhound settings file')

          // Apply all sections
          if (data.device)
            deviceStore.deserialize(data.device)
          if (data.player) {
            const playerStore = usePlayerStore()
            if (typeof data.player.volume === 'number')
              playerStore.volume = data.player.volume
            if (typeof data.player.isMuted === 'boolean')
              playerStore.isMuted = data.player.isMuted
            if (typeof data.player.playbackSpeed === 'number')
              playerStore.playbackSpeed = data.player.playbackSpeed
          }
          // A theme this build does not have is left out, not put on the page.
          if (isThemeId(data.theme))
            useThemeStore().apply(data.theme)
          if (data.appearance && typeof data.appearance === 'object')
            useAppearanceStore().set(normaliseAppearance(data.appearance))

          save()
          resolve()
        }
        catch (e: any) {
          reject(new Error(e?.message ?? 'Failed to import settings'))
        }
      }
      input.click()
    })
  }

  return { save, load, downloadGoon, importGoon, exportAll }
}
