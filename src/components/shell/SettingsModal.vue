<script setup lang="ts">
import type { SectionId } from './settingsSections'
import type { LibraryPlay } from '~/components/library/useLibraryQuery'
import { useLocalStorage } from '@vueuse/core'
import { computed, nextTick, ref, watch } from 'vue'
import HeadphoneDelayControl from '~/components/device/HeadphoneDelayControl.vue'
import { useLibraryPlay } from '~/components/library/useLibraryQuery'
import { useShowAutoTags } from '~/components/library/useLibraryTags'
import SubtitleText from '~/components/player/SubtitleText.vue'
import PluginsSettings from '~/components/plugins/PluginsSettings.vue'
import KeyboardSettings from '~/components/shell/KeyboardSettings.vue'
import PlayerControlsSettings from '~/components/shell/PlayerControlsSettings.vue'
import ThanksSettings from '~/components/thanks/ThanksSettings.vue'
import UiBadge from '~/components/ui/UiBadge.vue'
import UiButton from '~/components/ui/UiButton.vue'
import UiField from '~/components/ui/UiField.vue'
import UiIconButton from '~/components/ui/UiIconButton.vue'
import UiKbd from '~/components/ui/UiKbd.vue'
import UiModal from '~/components/ui/UiModal.vue'
import UiProgress from '~/components/ui/UiProgress.vue'
import UiSelect from '~/components/ui/UiSelect.vue'
import UiSwitch from '~/components/ui/UiSwitch.vue'
import { useCompactLayout } from '~/composables/useCompactLayout'
import { presenceStatus, usePresenceContext, usePresenceSettings } from '~/composables/useDiscordPresence'
import { toast } from '~/composables/useToast'
import { useUpdates } from '~/composables/useUpdates'
import { useVideoSound } from '~/composables/useVideoSound'
import { desktop } from '~/lib/browserApi'
import { deleteForGood } from '~/lib/fsDelete'
import { metadataFolderOn } from '~/lib/metadataFolder'
import { createPartyCounter, partyOpen } from '~/lib/party'
import { KEYS } from '~/lib/persist'
import { isAndroidApp, MOD_KEY } from '~/lib/platform'
import { buildActivity, DEFAULT_CLIENT_ID, DEFAULT_PRESENCE, isClientId, PRESENCE_PLACEHOLDERS } from '~/lib/presence'
import { retakeScriptedThumbs, thumbsHot } from '~/lib/thumbs'
import { useHotkeyStore } from '~/stores/hotkeyStore'
import { useLibraryStore } from '~/stores/libraryStore'
import { useSafetyStore } from '~/stores/safetyStore'
import { SUBTITLE_DEFAULTS, useSubtitleStore } from '~/stores/subtitleStore'
import { useUiStore } from '~/stores/uiStore'
import { version } from '../../../package.json'
import AndroidStatus from './AndroidStatus.vue'
import AppearanceSettings from './AppearanceSettings.vue'
import BrandMark from './BrandMark.vue'
import EdgeSettings from './EdgeSettings.vue'
import ForumWriteBudget from './ForumWriteBudget.vue'
import NetRoutesSettings from './NetRoutesSettings.vue'
import PrivacySettings from './PrivacySettings.vue'
import ProxySettings from './ProxySettings.vue'
import { SETTINGS_GROUPS, SETTINGS_SECTIONS } from './settingsSections'
import ToolUpdates from './ToolUpdates.vue'

/**
 * App-wide settings. Feature settings (device, audio, hypno…) live in their
 * own inspectors next to what they change; this is only for the things that
 * belong to the app as a whole.
 */
const ui = useUiStore()

// ── Playback ────────────────────────────────────────────────────────────────
const upNextDelay = useLocalStorage<number>(KEYS.upNextDelay.key, 5)
const UPNEXT_OPTIONS: { value: number, label: string }[] = [
  { value: 0, label: 'Instant' },
  { value: 3, label: '3 s' },
  { value: 5, label: '5 s' },
  { value: 10, label: '10 s' },
]
const libraryPlay = useLibraryPlay()
const LIBRARY_PLAY_OPTIONS: { value: LibraryPlay, label: string }[] = [
  { value: 'rest', label: 'The rest lines up' },
  { value: 'one', label: 'Just that video' },
]
const sound = useVideoSound()
const subtitles = useSubtitleStore()
const SUB_SIZES: { value: number, label: string }[] = [
  { value: 0.8, label: 'Small' },
  { value: 1, label: 'Medium' },
  { value: 1.3, label: 'Large' },
  { value: 1.6, label: 'Huge' },
]
const SUB_SAMPLE = 'This is how subtitles look\n<i>over a bright picture</i>'

// ── Discord ─────────────────────────────────────────────────────────────────
const presence = usePresenceSettings()
const presenceCtx = usePresenceContext()
/** Rendered as if switched on, so the preview shows what would be sent. */
const previewActivity = computed(() => buildActivity(
  { ...presence.value, enabled: true, clientId: '000000000000000000', hideWhenIdle: false },
  presenceCtx.value,
  { sessionStart: Date.now(), videoStart: Date.now() },
))
const MODE_OPTIONS: { value: 'minimal' | 'custom', label: string }[] = [
  { value: 'minimal', label: 'Minimal' },
  { value: 'custom', label: 'Custom' },
]
const VERB_OPTIONS: { value: 0 | 2 | 3, label: string }[] = [
  { value: 0, label: 'Playing' },
  { value: 3, label: 'Watching' },
  { value: 2, label: 'Listening' },
]
const VERB_LABEL: Record<number, string> = { 0: 'Playing', 2: 'Listening to', 3: 'Watching' }
const TIMER_OPTIONS: { value: 'session' | 'video' | 'none', label: string }[] = [
  { value: 'session', label: 'Session' },
  { value: 'video', label: 'Video' },
  { value: 'none', label: 'None' },
]
const PRESENCE_LABEL: Record<string, string> = {
  'off': 'Not showing anything',
  'connecting': 'Connecting to Discord…',
  'connected': 'Showing on Discord',
  'no-discord': 'Discord is not running — will connect when it starts',
  'error': 'Discord refused the update',
}
const PRESENCE_DOT: Record<string, string> = {
  'off': 'bg-fg/25',
  'connecting': 'bg-warn animate-pulse-dot text-warn',
  'connected': 'bg-ok',
  'no-discord': 'bg-fg/25',
  'error': 'bg-danger',
}
function placeholderText(key: string) {
  return `{{${key}}}`
}
function addPlaceholder(key: string) {
  presence.value.state = `${presence.value.state} ${placeholderText(key)}`.trim()
}
const safety = useSafetyStore()
const hotkeys = useHotkeyStore()
const library = useLibraryStore()

// Five quick clicks on the mark in About: the party (src/lib/party.ts).
const partyClick = createPartyCounter()
const poked = ref(false)
function pokeMark() {
  poked.value = false
  requestAnimationFrame(() => (poked.value = true))
  if (partyClick())
    partyOpen.value = true
}
/** Where playhound lives outside the app, under About. */
const COMMUNITY_LINKS = [
  { label: 'EroScripts thread', icon: 'i-carbon-forum', url: 'https://discuss.eroscripts.com/t/playhound-audiovisual-session-engine-yet-another-funscript-player/345390' },
  { label: 'Discord', icon: 'i-carbon-logo-discord', url: 'https://discord.gg/sMDEwJtbkn' },
  { label: 'Site', icon: 'i-carbon-earth', url: 'https://playhound.messy.here' },
  { label: 'Tip', icon: 'i-carbon-favorite', url: 'https://playhound.messy.here/tip/' },
]
const openLink = (url: string) => window.open(url, '_blank', 'noopener')

// Shared with SplashScreen; VueUse keeps same-key refs in sync.
const splash = useLocalStorage('ph:ui.splash', true)
const resumeOnStart = useLocalStorage(KEYS.resumeOnStart.key, true)
// The desktop app's tray: kept by the main process (it decides what a close does before any page runs).
const traySettings = ref(desktop?.tray?.settings() ?? { tray: false, closeToTray: false })
const setTray = (change: { tray?: boolean, closeToTray?: boolean }) => void desktop?.tray?.set(change).then(s => (traySettings.value = s))
const trayIcon = computed({ get: () => traySettings.value.tray, set: (v: boolean) => setTray({ tray: v }) })
const closeToTray = computed({ get: () => traySettings.value.closeToTray, set: (v: boolean) => setTray({ closeToTray: v }) })
const showAutoTags = useShowAutoTags()

/** Pictures from the hottest part: switching it takes the scripted videos' pictures again. */
function setThumbsHot(on: boolean) {
  if (thumbsHot.value === on)
    return
  thumbsHot.value = on
  retakeScriptedThumbs(library.videos)
}
const updates = useUpdates()
const upd = computed(() => updates.state.value)
const updateLine = computed(() => {
  const s = upd.value
  if (!s)
    return ''
  switch (s.status) {
    case 'off': return 'A development build: updates are off.'
    case 'idle': return s.auto ? 'Checks shortly after startup.' : 'Not checked yet.'
    case 'checking': return 'Asking GitHub…'
    case 'none': return 'Up to date.'
    case 'downloading': return `Downloading ${s.version ?? 'the update'}… ${s.percent}%`
    case 'ready': return isAndroidApp ? `${s.version} is downloaded. Install opens Android's installer.` : `${s.version} is downloaded. It installs when you quit, or restart now.`
    case 'available':
      if (isAndroidApp)
        return s.manual ? `${s.version} is out. This debug build cannot be updated by a release: uninstall it, then install the release by hand.` : `${s.version} is out.`
      return `${s.version} is out. ${s.portable ? 'The portable version' : 'This copy'} updates by hand.`
    case 'error': return s.error ?? 'The last check failed.'
  }
  return ''
})

const GROUPS = SETTINGS_GROUPS
const SECTIONS = SETTINGS_SECTIONS
const section = ref<SectionId>(isAndroidApp ? 'android' : 'appearance')
/** On a phone the sections run along the top. */
const compact = useCompactLayout()
const current = computed(() => SECTIONS.find(s => s.id === section.value)!)
// …in a row wider than the screen: the open one is scrolled into sight, also
// when Settings opens at a section further along.
const navEl = ref<HTMLElement | null>(null)
watch([section, () => ui.settingsOpen, compact], () => {
  if (compact.value && ui.settingsOpen)
    void nextTick(() => navEl.value?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }))
})

// Each section starts at its top, not where the last one was left.
const scrollEl = ref<HTMLElement | null>(null)
watch(section, () => scrollEl.value && (scrollEl.value.scrollTop = 0), { flush: 'post' })

// ─── Safety ──────────────────────────────────────────────────────────────────
const IDLE_OPTIONS = [
  { value: 0, label: 'Never' },
  { value: 5, label: 'After 5 minutes' },
  { value: 10, label: 'After 10 minutes' },
  { value: 15, label: 'After 15 minutes' },
  { value: 30, label: 'After 30 minutes' },
  { value: 60, label: 'After 1 hour' },
]
const idleOptions = computed(() =>
  IDLE_OPTIONS.some(o => o.value === safety.idleStopMinutes)
    ? IDLE_OPTIONS
    : [...IDLE_OPTIONS, { value: safety.idleStopMinutes, label: `After ${safety.idleStopMinutes} minutes` }],
)

// ─── Library ─────────────────────────────────────────────────────────────────
const folder = computed(() => library.folderName || library.savedFolderName)
const folderState = computed<{ label: string, tone: 'ok' | 'warn' | 'neutral' | 'info' }>(() => {
  if (library.restoring)
    return { label: 'Restoring', tone: 'info' }
  if (library.needsReconnect)
    return { label: 'Needs reconnect', tone: 'warn' }
  if (library.isWatching)
    return { label: 'Watching for new files', tone: 'ok' }
  if (library.hasVideos)
    return { label: 'Loaded', tone: 'ok' }
  return { label: 'No folder', tone: 'neutral' }
})
const scripted = computed(() => library.videos.reduce((n, v) => n + (v.hasScript ? 1 : 0), 0))

/** Swapping one of several folders needs the folder picker (not in every browser). */
const canSwap = computed(() => library.folders.length === 1 || 'showDirectoryPicker' in window)
/** One row per library folder, with how many videos came from it. */
const folderRows = computed(() => {
  const counts = new Map<string, number>()
  for (const v of library.videos) {
    if (v.folder)
      counts.set(v.folder, (counts.get(v.folder) ?? 0) + 1)
  }
  return library.folders.map((label, index) => ({
    label,
    index,
    loaded: library.folderLoaded[index] ?? false,
    count: counts.get(label) ?? 0,
  }))
})

async function addFolder() {
  if (await library.addFolder())
    toast.success(`Added ${library.folders.at(-1)}`, { icon: 'i-carbon-folder-add' })
}

async function replaceFolder(index: number) {
  const old = library.folders[index]
  try {
    if (await library.replaceFolder(index) && library.folders[index] !== old)
      toast.success(`${old} → ${library.folders[index]}`, { icon: 'i-carbon-folder' })
  }
  catch (err) {
    console.error('Folder pick failed:', err)
  }
}

async function removeFolder(index: number) {
  const name = library.folders[index]
  await library.removeFolder(index)
  toast(`Removed ${name}`, { detail: 'The files stay where they are', icon: 'i-carbon-folder' })
}

const picking = ref(false)
async function pickFolder() {
  picking.value = true
  try {
    if (await library.pickFolder()) {
      ui.settingsOpen = false
      ui.openView('library')
    }
  }
  catch (err) {
    console.error('Folder pick failed:', err)
  }
  finally {
    picking.value = false
  }
}

async function reconnect() {
  const ok = await library.reconnect()
  if (ok)
    toast.success(`Reconnected ${library.folderName}`, { icon: 'i-carbon-folder' })
}

const rescanning = ref(false)
async function rescan() {
  rescanning.value = true
  try {
    await library.rescan()
    toast.success('Library rescanned', { detail: `${library.videos.length} videos`, icon: 'i-carbon-renew' })
  }
  finally {
    rescanning.value = false
  }
}

/** Forgetting is destructive (the library empties), so it takes two clicks. */
const confirmForget = ref(false)
let confirmTimer: ReturnType<typeof setTimeout> | null = null
async function forget() {
  if (!confirmForget.value) {
    confirmForget.value = true
    confirmTimer = setTimeout(() => (confirmForget.value = false), 3500)
    return
  }
  if (confirmTimer)
    clearTimeout(confirmTimer)
  confirmForget.value = false
  const name = folder.value
  await library.forgetFolder()
  toast(`Forgot ${name}`, { icon: 'i-carbon-folder' })
}

watch(() => ui.settingsOpen, (open) => {
  if (!open)
    confirmForget.value = false
})
// Something asked for a particular section (a plugin's "settings" link).
watch(() => [ui.settingsOpen, ui.settingsSection] as const, ([open, want]) => {
  if (open && want && SECTIONS.some(s => s.id === want)) {
    section.value = want as SectionId
    ui.settingsSection = null
  }
}, { immediate: true })

// ─── Elsewhere ───────────────────────────────────────────────────────────────
function openShortcuts() {
  ui.settingsOpen = false
  ui.shortcutsOpen = true
}
function openPalette() {
  ui.settingsOpen = false
  ui.paletteOpen = true
}
function openBackup() {
  ui.settingsOpen = false
  ui.openInspector('backup')
}
function runSetup() {
  ui.settingsOpen = false
  ui.setupOpen = true
}
</script>

<template>
  <UiModal v-model:open="ui.settingsOpen" title="Settings" icon="i-carbon-settings" width="min(1040px, 92vw)" max-height="min(820px, 88vh)" :fill="!compact" flush>
    <div class="border-t border-edge flex" :class="compact ? 'flex-col h-[calc(100dvh-76px)]' : 'flex-1 min-h-0'">
      <!-- Sections -->
      <nav
        ref="navEl"
        class="p-2 bg-surface-900/40 flex shrink-0 gap-0.5"
        :class="compact ? 'border-b border-edge overflow-x-auto' : 'border-r border-edge flex-col w-[200px] scroll-y'"
        aria-label="Settings sections"
      >
        <template v-for="(g, gi) in GROUPS" :key="g.label">
          <!-- Headings in the column; along the top of a phone the sections just follow on. -->
          <div v-if="g.label && !compact" class="eyebrow px-2.5 pb-1 shrink-0" :class="gi > 0 ? 'pt-3' : 'pt-1'">
            {{ g.label }}
          </div>
          <button
            v-for="s in g.items"
            :key="s.id"
            type="button"
            class="text-[13px] px-2.5 focusable rounded-[var(--radius-md)] flex shrink-0 gap-2.5 whitespace-nowrap transition-colors items-center"
            :class="[compact ? 'h-10' : 'h-9', section === s.id ? 'bg-fg/8 text-fg font-medium' : 'text-fg-muted hover:text-fg hover:bg-fg/4']"
            :aria-current="section === s.id ? 'page' : undefined"
            @click="section = s.id"
          >
            <span :class="[s.icon, section === s.id ? 'text-accent-300' : '']" class="text-[16px] shrink-0" />
            {{ s.label }}
          </button>
        </template>
      </nav>

      <!-- Content -->
      <div ref="scrollEl" class="scroll-y flex-1 min-h-0 min-w-0" :class="compact ? 'px-4 py-4' : 'px-6 py-5'">
        <Transition name="t-swap" mode="out-in">
          <div :key="section" class="flex flex-col gap-5">
            <h3 class="text-[15px] text-fg font-semibold m-0">
              {{ current.label }}
            </h3>

            <!-- Appearance -->
            <AppearanceSettings v-if="section === 'appearance'" />

            <!-- Playback -->
            <template v-else-if="section === 'playback'">
              <div class="px-4 py-3 card flex flex-col gap-3">
                <UiField label="Before the next video" hint="How long the Up next card waits when a video ends. Instant skips the card.">
                  <UiSegmented v-model="upNextDelay" :options="UPNEXT_OPTIONS" size="xs" />
                </UiField>
              </div>

              <div class="px-4 py-3 card flex flex-col gap-3">
                <UiField label="A video played from the library" hint="The rest of the list can line up behind it in the queue, or it plays on its own and what you queued yourself stays. Play all, Shuffle and a selection always line up their list.">
                  <UiSegmented v-model="libraryPlay" :options="LIBRARY_PLAY_OPTIONS" size="xs" />
                </UiField>
              </div>

              <div class="px-4 py-3 card flex flex-col gap-3">
                <div class="flex gap-2 items-baseline">
                  <span class="text-[13px] text-fg font-medium">Sound</span>
                  <span class="hint">A quiet video can go past 100%: the Sound button beside the volume boosts it, and remembers that for the video.</span>
                </div>
                <UiSwitch
                  v-model="sound.normalise.value"
                  label="Even out loudness"
                  hint="Every video at about the same level: loud ones turned down, quiet ones up, slowly, so each keeps its own ups and downs. Not for a video straight from a site that doesn't allow it."
                />
                <HeadphoneDelayControl />
              </div>

              <div class="px-4 py-3 card flex flex-col gap-3">
                <div class="flex gap-2 items-baseline">
                  <span class="text-[13px] text-fg font-medium">Subtitles</span>
                  <span class="hint">Found next to the video as .srt, .vtt or .ass. <UiKbd>V</UiKbd> turns them on and off.</span>
                </div>
                <!-- A bright, busy frame: the hardest case for legibility. -->
                <div class="sub-sample rounded-[var(--radius-md)] h-28 relative overflow-hidden">
                  <SubtitleText :html="SUB_SAMPLE" :prefs="subtitles.prefs" preview />
                </div>
                <UiField label="Text size">
                  <UiSegmented v-model="subtitles.prefs.size" :options="SUB_SIZES" size="xs" />
                </UiField>
                <UiSlider
                  v-model="subtitles.prefs.background"
                  label="Background"
                  :min="0" :max="1" :step="0.05" :reset="SUBTITLE_DEFAULTS.background"
                  :format="v => `${Math.round(v * 100)}%`"
                  hint="The box behind the text. The outline keeps it readable even at 0%."
                />
                <UiSlider
                  v-model="subtitles.prefs.raise"
                  label="Position"
                  :min="0" :max="30" :step="1" :reset="0"
                  :format="v => (v ? `${v}% up` : 'Bottom')"
                  hint="Lift them off the bottom, clear of hardcoded text or a watermark."
                />
              </div>
            </template>

            <template v-else-if="section === 'controls'">
              <PlayerControlsSettings />
            </template>

            <template v-else-if="section === 'edges'">
              <EdgeSettings />
            </template>

            <!-- Updates -->
            <template v-else-if="section === 'plugins'">
              <PluginsSettings />
            </template>

            <template v-else-if="section === 'android'">
              <AndroidStatus />
            </template>

            <template v-else-if="section === 'updates'">
              <div v-if="updates.supported && upd" class="p-4 card flex flex-col gap-4">
                <div class="flex gap-3 items-center">
                  <span class="text-accent-300 rounded-[var(--radius-md)] bg-accent-soft center shrink-0 h-10 w-10">
                    <span :class="upd.status === 'checking' || upd.status === 'downloading' ? 'i-carbon-renew animate-spin' : 'i-carbon-renew'" class="text-[19px]" />
                  </span>
                  <div class="flex flex-1 flex-col gap-0.5 min-w-0">
                    <span class="text-[14px] text-fg font-medium">playhound {{ upd.current }}{{ upd.portable ? ' (portable)' : '' }}</span>
                    <span class="hint">{{ updateLine }}</span>
                  </div>
                </div>
                <UiProgress v-if="upd.status === 'downloading'" :value="upd.percent / 100" />
                <div class="flex flex-wrap gap-2">
                  <UiButton v-if="upd.status === 'ready'" variant="primary" icon="i-carbon-renew" @click="updates.install()">
                    {{ isAndroidApp ? 'Install' : 'Restart and update' }}
                  </UiButton>
                  <UiButton v-else-if="upd.status === 'available' && isAndroidApp && !upd.manual" variant="primary" icon="i-carbon-download" @click="updates.install()">
                    Update to {{ upd.version }}
                  </UiButton>
                  <UiButton v-else-if="upd.status === 'available'" variant="primary" icon="i-carbon-download" @click="updates.download()">
                    Download {{ upd.version }}
                  </UiButton>
                  <UiButton
                    v-if="(upd.status !== 'ready' || isAndroidApp) && upd.status !== 'off'"
                    icon="i-carbon-search"
                    :loading="upd.status === 'checking'"
                    :disabled="upd.status === 'downloading'"
                    @click="updates.check()"
                  >
                    Check now
                  </UiButton>
                </div>
              </div>
              <div v-if="updates.supported && upd" class="px-4 py-3 card">
                <UiSwitch
                  :model-value="upd.auto"
                  label="Check for updates on my own"
                  :hint="isAndroidApp
                    ? 'When the app starts, and once a day. It says when one is out; Update downloads it and opens the installer.'
                    : upd.manual ?? upd.portable
                      ? `At startup and every few hours. ${upd.portable ? 'The portable version' : 'This copy'} only says when one is out; download it by hand.`
                      : 'At startup and every few hours. A new version downloads in the background and installs when you quit, or when you restart from the title bar.'"
                  :disabled="upd.status === 'off'"
                  @update:model-value="updates.setAuto($event)"
                />
              </div>
              <div v-else-if="!updates.supported" class="px-4 py-3 card">
                <p class="hint m-0">
                  The browser version is always the latest: it updates when the page does. The desktop app updates
                  itself from GitHub.
                </p>
              </div>
              <ToolUpdates v-if="!isAndroidApp" />
            </template>

            <!-- Startup -->
            <template v-else-if="section === 'startup'">
              <div class="px-4 py-3 card flex flex-col gap-3">
                <UiSwitch v-model="splash" label="Intro animation" hint="Plays once per browser session; reloads go straight in. Add ?nosplash to the address to skip it once." />
              </div>
              <div v-if="desktop?.tray" class="px-4 py-3 card flex flex-col gap-3" data-testid="settings-tray">
                <UiSwitch
                  v-model="trayIcon"
                  label="Show in the tray"
                  hint="An icon in the notification area (the menu bar on a Mac). Click it to bring playhound back; its menu opens Downloads or quits, and it says how downloads are going."
                />
                <UiSwitch
                  v-model="closeToTray"
                  :disabled="!trayIcon"
                  label="Close to the tray"
                  hint="Closing the window keeps playhound running in the tray, so downloads, devices and the remote carry on. Quit from the icon's menu. Needs the icon."
                />
              </div>
              <div class="px-4 py-3 card flex flex-col gap-3">
                <UiSwitch
                  v-model="resumeOnStart"
                  label="Resume where you left off"
                  hint="Loads the video you were watching, paused a few seconds before where you stopped, with its queue. Off, startup opens on the home screen."
                />
                <p class="hint m-0">
                  Your last folder reopens either way. If the browser asks for permission again, one Reconnect click on
                  the home screen brings it back.
                </p>
              </div>
              <div class="px-4 py-3 card flex gap-3 items-center">
                <div class="flex flex-1 flex-col gap-0.5 min-w-0">
                  <span class="text-[13px] text-fg">First-run setup</span>
                  <span class="hint">Your device, a speed limit, edges, the network and plugins, one question at a time.</span>
                </div>
                <UiButton icon="i-carbon-list-checked" class="shrink-0" @click="runSetup">
                  Run setup again
                </UiButton>
              </div>
            </template>

            <!-- Safety -->
            <template v-else-if="section === 'safety'">
              <div class="p-4 border border-danger/25 rounded-[var(--radius-lg)] bg-danger/6 flex gap-3">
                <span class="i-carbon-warning-hex text-[20px] text-danger shrink-0" />
                <div class="flex flex-col gap-1.5">
                  <span class="text-[13px] text-fg font-medium">Panic</span>
                  <span class="hint">
                    Stops the device, pauses video and audio and covers the screen with a plain clock.
                    Press it again to put everything back exactly as it was.
                  </span>
                  <span class="text-[12px] text-fg-muted flex flex-wrap gap-1.5 items-center">
                    <template v-for="(k, i) in hotkeys.shown('panic')" :key="i">
                      <span v-if="i">or</span>
                      <UiKbd>{{ k.join(' + ') }}</UiKbd>
                    </template>
                    anywhere
                  </span>
                </div>
              </div>
              <div class="px-4 py-3 card flex flex-col gap-4">
                <UiSwitch
                  v-model="safety.panicOnBlur"
                  label="Panic when the window loses focus"
                  hint="Switching to another app or tab triggers panic straight away."
                  tone="danger"
                />
                <div class="divider-y" />
                <UiField label="Stop the device when idle" hint="No mouse or keyboard input for this long homes the device. The screen is left alone.">
                  <UiSelect v-model="safety.idleStopMinutes" :options="idleOptions" />
                </UiField>
              </div>
            </template>

            <!-- Privacy: the app lock -->
            <template v-else-if="section === 'privacy'">
              <PrivacySettings />
            </template>

            <!-- Library -->
            <template v-else-if="section === 'library'">
              <div class="p-4 card flex flex-col gap-4">
                <div class="flex gap-3 items-center">
                  <span class="text-accent-300 rounded-[var(--radius-md)] bg-accent-soft center shrink-0 h-10 w-10">
                    <span class="i-carbon-folder text-[19px]" />
                  </span>
                  <div class="flex flex-1 flex-col gap-0.5 min-w-0">
                    <span class="text-[14px] text-fg font-medium truncate">{{ folderRows.length > 1 ? `${folderRows.length} folders` : folder || 'No folder yet' }}</span>
                    <span class="hint">
                      <template v-if="library.hasVideos">{{ library.videos.length.toLocaleString() }} videos · {{ scripted.toLocaleString() }} with scripts</template>
                      <template v-else-if="folder">Remembered, not loaded</template>
                      <template v-else>Open a folder to build your library</template>
                    </span>
                  </div>
                  <UiBadge :tone="folderState.tone" dot :pulse="library.isWatching || library.restoring">
                    {{ folderState.label }}
                  </UiBadge>
                </div>
                <ul v-if="folderRows.length" class="m-0 p-0 list-none border border-edge rounded-[var(--radius-md)]" aria-label="Library folders">
                  <li
                    v-for="f in folderRows"
                    :key="f.index"
                    class="pl-3 pr-1.5 border-t border-edge flex gap-2.5 h-10 items-center first:border-t-0"
                  >
                    <span class="i-carbon-folder text-[15px] text-fg-muted shrink-0" />
                    <span class="text-[13px] text-fg flex-1 min-w-0 truncate">{{ f.label }}</span>
                    <span class="hint shrink-0" :class="!f.loaded && 'text-warn'">
                      {{ f.loaded ? `${f.count.toLocaleString()} ${f.count === 1 ? 'video' : 'videos'}` : 'Needs reconnect' }}
                    </span>
                    <span class="flex shrink-0 gap-0.5">
                      <UiIconButton v-if="canSwap" icon="i-carbon-edit" label="Swap for another folder" size="xs" @click="replaceFolder(f.index)" />
                      <UiIconButton v-if="folderRows.length > 1" icon="i-carbon-close" label="Remove from library" size="xs" @click="removeFolder(f.index)" />
                    </span>
                  </li>
                </ul>
                <div class="flex flex-wrap gap-2">
                  <UiButton v-if="library.needsReconnect" variant="primary" icon="i-carbon-connect" @click="reconnect">
                    Reconnect
                  </UiButton>
                  <UiButton v-if="!folder" variant="primary" icon="i-carbon-folder-open" :loading="picking" @click="pickFolder">
                    Open a folder
                  </UiButton>
                  <UiButton v-else icon="i-carbon-folder-add" @click="addFolder">
                    Add folder
                  </UiButton>
                  <UiButton v-if="library.folders.length" icon="i-carbon-renew" :loading="rescanning" @click="rescan">
                    Rescan
                  </UiButton>
                  <UiButton v-if="folder" variant="danger" icon="i-carbon-trash-can" class="ml-auto" @click="forget">
                    {{ confirmForget ? 'Click again to forget' : folderRows.length > 1 ? 'Forget all' : 'Forget folder' }}
                  </UiButton>
                </div>
              </div>
              <div class="px-4 py-3 card flex flex-col gap-3">
                <UiSwitch
                  :model-value="library.watchOn"
                  label="Watch for new videos"
                  :hint="desktop?.files?.roots ? 'New and removed videos show up as they happen.' : 'The folders are checked every minute while nothing plays.'"
                  @update:model-value="library.setWatching($event)"
                />
                <UiSwitch
                  v-model="showAutoTags"
                  label="Show automatic tags"
                  hint="Worked out from each video and its script: fast, long, vr and so on. Shown outlined. Off, they leave cards and tag lists, but searches that name one still work."
                />
                <UiSwitch
                  :model-value="thumbsHot"
                  label="Pictures from the hottest part"
                  hint="A scripted video's picture is taken where its script moves the most, instead of near the start. Switching it takes them again as they come into view."
                  @update:model-value="setThumbsHot"
                />
                <UiSwitch
                  :model-value="library.allAudio"
                  label="List audio files without a script"
                  hint="Audio is normally listed only with a script next to it, so a folder that also holds music does not fill the library. On, every audio file is listed."
                  @update:model-value="library.setAllAudio($event)"
                />
                <UiSwitch
                  v-model="metadataFolderOn"
                  label="Keep previews and video info in the library"
                  hint="Pictures, scrub previews and each video's length and size are also saved in a _metadata folder inside each library folder. Another computer or a fresh install reading the folder finds them there, without opening every video again. Only written where playhound may already change files."
                  data-testid="settings-metadata-folder"
                />
                <UiSwitch
                  v-if="desktop?.files?.trash"
                  v-model="deleteForGood"
                  label="Delete files for good"
                  hint="Deleting normally moves files to the Recycle Bin, where they can be restored. A drive without a bin (a mapped network drive, for one) refuses that; on, files are deleted straight off the disk, everywhere."
                />
              </div>
              <p class="hint m-0">
                Files never leave this browser. playhound keeps a handle to the folder so it can reopen it, plus
                thumbnails, stars, tags, stats and playlists — see the Backup panel to export them.
              </p>
              <div>
                <UiButton variant="ghost" icon="i-carbon-save" @click="openBackup">
                  Open Backup
                </UiButton>
              </div>
            </template>

            <!-- Network -->
            <template v-else-if="section === 'network'">
              <ProxySettings />
              <NetRoutesSettings />
              <ForumWriteBudget />
              <ThanksSettings />
            </template>

            <!-- Keyboard -->
            <template v-else-if="section === 'keyboard'">
              <div class="gap-3 grid grid-cols-2">
                <button type="button" class="group p-4 text-left focusable card flex flex-col gap-2 transition-colors hover:bg-surface-800" @click="openPalette">
                  <span class="flex gap-1"><UiKbd>{{ MOD_KEY }}</UiKbd><UiKbd>K</UiKbd></span>
                  <span class="text-[13px] text-fg font-medium">Command palette</span>
                  <span class="hint">Every view, command and video, a few letters away.</span>
                </button>
                <button type="button" class="group p-4 text-left focusable card flex flex-col gap-2 transition-colors hover:bg-surface-800" @click="openShortcuts">
                  <span class="flex gap-1"><UiKbd>?</UiKbd></span>
                  <span class="text-[13px] text-fg font-medium">All shortcuts</span>
                  <span class="hint">The full cheat sheet, with the keys set here.</span>
                </button>
              </div>
              <KeyboardSettings />
            </template>

            <!-- Discord Rich Presence -->
            <template v-else-if="section === 'discord'">
              <div v-if="!desktop?.presence" class="hint px-4 py-3 card">
                Rich Presence needs the desktop app: a browser tab cannot talk to the Discord client.
              </div>
              <template v-else>
                <div class="px-4 py-3 card flex flex-col gap-3">
                  <UiSwitch
                    v-model="presence.enabled"
                    label="Show what I'm doing on Discord"
                    hint="Off by default. Your friends see it on your profile."
                  />
                  <div class="flex gap-2 items-center">
                    <span class="rounded-full shrink-0 h-1.5 w-1.5" :class="PRESENCE_DOT[presenceStatus.status]" />
                    <span class="text-[12px] text-fg-muted">{{ PRESENCE_LABEL[presenceStatus.status] }}<template v-if="presenceStatus.detail"> · {{ presenceStatus.detail }}</template></span>
                  </div>
                </div>

                <div class="px-4 py-3 card flex flex-col gap-3" :class="presence.enabled ? '' : 'opacity-60'">
                  <UiInput v-model="presence.clientId" label="Application ID" :placeholder="DEFAULT_CLIENT_ID" mono clearable />
                  <p class="hint">
                    Empty uses playhound's own application. To show a different name, paste another one from discord.com/developers → your application → General Information; its name is what Discord shows as "Playing …". Never paste a bot token here — it is not needed.
                  </p>
                  <p v-if="presence.clientId && !isClientId(presence.clientId)" class="hint text-warn">
                    That doesn't look like an Application ID — it should be a long number.
                  </p>

                  <UiField label="What to show">
                    <UiSegmented v-model="presence.mode" :options="MODE_OPTIONS" size="xs" />
                  </UiField>
                  <p v-if="presence.mode === 'minimal'" class="hint">
                    Just the app, its image and a timer — nothing about what is playing.
                  </p>
                  <template v-else>
                    <UiInput v-model="presence.details" label="First line" :placeholder="DEFAULT_PRESENCE.details" />
                    <UiInput v-model="presence.state" label="Second line" :placeholder="DEFAULT_PRESENCE.state" />
                    <div class="flex flex-wrap gap-1">
                      <button
                        v-for="ph in PRESENCE_PLACEHOLDERS"
                        :key="ph.key"
                        v-tip="`${ph.label} — e.g. ${ph.example}`"
                        type="button"
                        class="text-[11px] text-fg-muted font-mono px-1.5 rounded-[var(--radius-xs)] bg-fg/6 h-5 hover:text-fg hover:bg-fg/10"
                        @click="addPlaceholder(ph.key)"
                      >
                        {{ placeholderText(ph.key) }}
                      </button>
                    </div>
                    <p class="hint">
                      Click a placeholder to add it to the second line. A part with nothing to show (no tempo, no edges yet) drops out with its separator.
                    </p>
                  </template>

                  <UiField label="Status verb">
                    <UiSegmented v-model="presence.activityType" :options="VERB_OPTIONS" size="xs" />
                  </UiField>
                  <UiField label="Timer">
                    <UiSegmented v-model="presence.timer" :options="TIMER_OPTIONS" size="xs" />
                  </UiField>
                  <UiSwitch v-model="presence.hideWhenIdle" size="sm" label="Hide while nothing is playing" />
                  <div class="gap-2 grid grid-cols-2">
                    <UiInput v-model="presence.largeImageKey" label="Image asset name" placeholder="logo" mono />
                    <UiInput v-model="presence.largeImageText" label="Image hover text" placeholder="playhound" />
                  </div>
                  <p class="hint">
                    Upload the logo under your application's Rich Presence → Art Assets and use that asset's name here.
                  </p>
                </div>

                <!-- What friends will see, rendered from the live session. -->
                <div class="px-4 py-3 card flex flex-col gap-2">
                  <span class="eyebrow">Preview</span>
                  <div class="p-3 rounded-[var(--radius-md)] bg-[#232428] flex gap-3 items-center">
                    <BrandMark :size="56" :tongue="false" />
                    <div class="text-[12.5px] leading-snug flex flex-col min-w-0">
                      <span class="text-[#f2f3f5] font-semibold truncate">{{ VERB_LABEL[presence.activityType] }} your app</span>
                      <span v-if="previewActivity?.details" class="text-[#b5bac1] truncate">{{ previewActivity.details }}</span>
                      <span v-if="previewActivity?.state" class="text-[#b5bac1] truncate">{{ previewActivity.state }}</span>
                      <span v-if="previewActivity?.startTimestamp" class="text-[#b5bac1] num">00:42 elapsed</span>
                    </div>
                  </div>
                </div>
              </template>
            </template>

            <!-- About -->
            <template v-else>
              <div class="about p-6 text-center card flex flex-col gap-4 items-center relative overflow-hidden">
                <button
                  type="button"
                  class="about-mark focusable rounded-[var(--radius-md)]"
                  :class="{ 'is-poked': poked }"
                  aria-label="playhound"
                  @click="pokeMark"
                  @animationend="poked = false"
                >
                  <BrandMark :size="56" animated />
                </button>
                <div class="flex flex-col gap-1 items-center">
                  <span class="text-[22px] tracking-[-0.03em] font-semibold">play<span class="text-accent-300">hound</span></span>
                  <UiBadge tone="accent" size="xs">
                    v{{ version }}
                  </UiBadge>
                </div>
                <p class="text-[12.5px] text-fg-muted leading-relaxed m-0 max-w-[380px]">
                  A funscript video player and audiovisual session engine for TCode / OSR devices.
                  Runs entirely in your browser; nothing is uploaded anywhere.
                </p>
                <div class="flex flex-wrap gap-2 justify-center">
                  <UiButton
                    v-for="l in COMMUNITY_LINKS"
                    :key="l.url"
                    size="sm"
                    variant="secondary"
                    :icon="l.icon"
                    :title="l.url"
                    @click="openLink(l.url)"
                  >
                    {{ l.label }}
                  </UiButton>
                </div>
              </div>
              <div class="text-[12px] text-fg-faint flex flex-wrap gap-x-4 gap-y-1 justify-center">
                <span>Vue 3 · Pinia · UnoCSS</span>
                <span>Web Serial · Buttplug</span>
                <span>Geist</span>
              </div>
            </template>
          </div>
        </Transition>
      </div>
    </div>
  </UiModal>
</template>

<style scoped>
.about::before {
  content: '';
  position: absolute;
  inset: -40% -10% auto;
  height: 120%;
  background: radial-gradient(closest-side, color-mix(in srgb, var(--accent) 14%, transparent), transparent);
  pointer-events: none;
}
.about > * {
  position: relative;
}
.about-mark {
  line-height: 0;
  cursor: pointer;
}
.about-mark.is-poked {
  animation: about-poke 260ms cubic-bezier(0.34, 1.56, 0.64, 1);
}
@keyframes about-poke {
  40% {
    transform: scale(0.88) rotate(-6deg);
  }
}

/* Sky, sun and skin tones: bright and uneven, like the frames that wash out white text. */
.sub-sample {
  background:
    radial-gradient(circle at 78% 30%, #fffbe8 0 14%, transparent 34%),
    linear-gradient(160deg, #bfe3ff 0%, #f6efe4 45%, #f2c7a5 72%, #e9a77f 100%);
}
</style>
