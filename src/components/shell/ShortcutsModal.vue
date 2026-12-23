<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import UiButton from '~/components/ui/UiButton.vue'
import UiInput from '~/components/ui/UiInput.vue'
import UiKbd from '~/components/ui/UiKbd.vue'
import UiModal from '~/components/ui/UiModal.vue'
import { HOTKEY_GROUPS, isAction } from '~/lib/hotkeys'
import { keyLabel, MOD_KEY } from '~/lib/platform'
import { useHotkeyStore } from '~/stores/hotkeyStore'
import { usePluginStore } from '~/stores/pluginStore'
import { useUiStore } from '~/stores/uiStore'

/**
 * The cheat sheet. Rendered from HOTKEY_GROUPS, the same list the shell and
 * the player dispatch from, with the keys in use (hotkeyStore), so it cannot
 * fall out of date or show a key that was changed. Settings → Keyboard
 * changes them.
 */
const ui = useUiStore()
const hotkeys = useHotkeyStore()
const filter = ref('')

watch(() => ui.shortcutsOpen, (open) => {
  if (open)
    filter.value = ''
})

const GROUP_ICON: Record<string, string> = {
  'Playback': 'i-carbon-play-filled-alt',
  'Navigate': 'i-carbon-compass',
  'Library': 'i-carbon-video-chat',
  'Audio': 'i-carbon-volume-up',
  'Speed': 'i-carbon-meter',
  'Session': 'i-carbon-hourglass',
  'Script editor': 'i-carbon-edit',
  'Safety': 'i-carbon-warning-hex',
  'Help': 'i-carbon-help',
}

type Part = { kind: 'key', text: string } | { kind: 'sep', text: string } | { kind: 'text', text: string }
/** One way to do it: a combo that stays on one line, or a gesture in words. */
interface Alt { parts: Part[], gesture: boolean }

/** Something done with the mouse, not a key: said in plain text, not as a keycap. */
const GESTURE = /click|drag|wheel/i

/**
 * "Ctrl + Shift + Z  or  Ctrl + Y" → one line per way, each of keycaps with
 * the joiners between them. A mouse gesture alone ("Double-click left /
 * right") is plain text; in a combo ("Shift + click") only its word is.
 */
function parse(keys: string): Alt[] {
  return keys.split(/\s+or\s+/).filter(Boolean).map((alt): Alt => {
    if (GESTURE.test(alt) && !alt.includes('+'))
      return { parts: [{ kind: 'text', text: alt.trim() }], gesture: true }
    const parts = alt
      .split(/\s+([+/])\s+/)
      .filter(Boolean)
      .map((t, i): Part => (i % 2 ? { kind: 'sep', text: t } : { kind: GESTURE.test(t) ? 'text' : 'key', text: t.trim() }))
    return { parts, gesture: false }
  })
}

/** Each key as keycaps joined by "+", one line per key. */
function altsOf(keys: string[][]): Alt[] {
  return keys.map(caps => ({
    parts: caps.flatMap((c, j): Part[] => (j ? [{ kind: 'sep', text: '+' }, { kind: 'key', text: c }] : [{ kind: 'key', text: c }])),
    gesture: false,
  }))
}

interface Row { id: string, label: string, alts: Alt[], text: string }

/** Plugins' shortcuts, one group per plugin, after playhound's own. */
const pluginStore = usePluginStore()
const pluginGroups = computed(() => pluginStore.commandGroups
  .map(p => ({
    title: p.manifest.name,
    icon: 'i-carbon-application',
    rows: p.commands.filter(c => c.kbd).map((c): Row => {
      const caps = hotkeys.caps(c.kbd!)
      return { id: `plugin:${c.id}`, label: c.title, alts: altsOf([caps]), text: caps.join(' ') }
    }),
  }))
  .filter(g => g.rows.length))

const ownGroups = computed(() => HOTKEY_GROUPS.map(g => ({
  title: g.title,
  icon: GROUP_ICON[g.title] ?? 'i-carbon-keyboard',
  rows: g.rows.map((r): Row => {
    if (!isAction(r)) {
      const shown = keyLabel(r.shown)
      return { id: `info:${r.shown}`, label: r.label, alts: parse(shown), text: shown }
    }
    const keys = hotkeys.shown(r.id)
    return { id: r.id, label: r.label, alts: altsOf(keys), text: keys.map(k => k.join(' ')).join(' ') }
  }),
})))

const groups = computed(() => {
  const q = filter.value.trim().toLowerCase()
  return [...ownGroups.value, ...pluginGroups.value]
    .map(g => ({
      ...g,
      rows: g.rows.filter(r => !q || r.label.toLowerCase().includes(q) || r.text.toLowerCase().includes(q) || g.title.toLowerCase().includes(q)),
    }))
    .filter(g => g.rows.length)
})

function openPalette() {
  ui.shortcutsOpen = false
  ui.paletteOpen = true
}

function changeKeys() {
  ui.shortcutsOpen = false
  ui.settingsSection = 'keyboard'
  ui.settingsOpen = true
}
</script>

<template>
  <UiModal
    v-model:open="ui.shortcutsOpen"
    title="Keyboard shortcuts"
    :subtitle="`Keys are ignored while you type in a field — except ${MOD_KEY} K.`"
    icon="i-carbon-keyboard"
    width="820px"
  >
    <div class="flex flex-col gap-4">
      <UiInput
        v-model="filter"
        icon="i-carbon-search"
        placeholder="Filter shortcuts…"
        size="md"
        clearable
      />

      <div v-if="groups.length" class="gap-3 columns-1 sm:columns-2">
        <section
          v-for="(g, gi) in groups"
          :key="g.title"
          class="mb-3 p-3 card animate-rise break-inside-avoid"
          :class="g.title === 'Safety' ? '!border-danger/30 !bg-danger/6' : ''"
          :style="{ animationDelay: `${gi * 35}ms` }"
        >
          <header class="mb-2 flex gap-2 items-center">
            <span :class="[g.icon, g.title === 'Safety' ? 'text-danger' : 'text-accent-300']" class="text-[14px]" />
            <span class="eyebrow">{{ g.title }}</span>
          </header>
          <div class="flex flex-col">
            <div
              v-for="k in g.rows"
              :key="k.id"
              class="py-1.5 border-t border-edge flex gap-3 items-center first:border-t-0"
            >
              <span class="text-[12.5px] text-fg-muted leading-snug flex-1 min-w-0">{{ k.label }}</span>
              <!-- One line per way to do it; a combo never breaks in the middle. -->
              <span class="flex shrink-0 flex-col gap-1 max-w-[60%] items-end">
                <span
                  v-for="(a, ai) in k.alts"
                  :key="ai"
                  class="inline-flex gap-1 items-center"
                  :class="a.gesture ? 'text-right' : 'whitespace-nowrap'"
                >
                  <span v-if="ai > 0" class="text-[10.5px] text-fg-faint shrink-0">or</span>
                  <template v-for="(p, pi) in a.parts" :key="pi">
                    <UiKbd v-if="p.kind === 'key'" class="whitespace-nowrap">
                      {{ p.text }}
                    </UiKbd>
                    <span v-else-if="p.kind === 'text'" class="text-[11.5px] text-fg-faint leading-snug">{{ p.text }}</span>
                    <span v-else class="text-[10.5px] text-fg-faint">{{ p.text }}</span>
                  </template>
                </span>
                <span v-if="!k.alts.length" class="text-[11px] text-fg-faint">No key</span>
              </span>
            </div>
          </div>
        </section>
      </div>

      <p v-else class="hint py-8 text-center">
        No shortcut matches “{{ filter }}”.
      </p>
    </div>

    <template #footer>
      <span class="hint mr-auto">
        Press <UiKbd>?</UiKbd> anywhere to bring this back.
      </span>
      <UiButton icon="i-carbon-edit" @click="changeKeys">
        Change keys
      </UiButton>
      <UiButton icon="i-carbon-search" @click="openPalette">
        Command palette
      </UiButton>
    </template>
  </UiModal>
</template>
