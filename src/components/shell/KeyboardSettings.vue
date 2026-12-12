<script setup lang="ts">
import type { Chord, HotkeyId } from '~/lib/hotkeys'
import type { KeyTarget } from '~/stores/hotkeyStore'
import { useEventListener } from '@vueuse/core'
import { computed, ref, watch } from 'vue'
import UiButton from '~/components/ui/UiButton.vue'
import UiIconButton from '~/components/ui/UiIconButton.vue'
import UiInput from '~/components/ui/UiInput.vue'
import UiKbd from '~/components/ui/UiKbd.vue'
import { chordId, chordOf, defaultKeys, forAction, HOTKEY_GROUPS, hotkeyAction, isAction, isModifierCode, MAX_KEYS, whyNot } from '~/lib/hotkeys'
import { keyLabel, MOD_KEY } from '~/lib/platform'
import { pluginKey } from '~/lib/playerControls'
import { useHotkeyStore } from '~/stores/hotkeyStore'
import { usePluginStore } from '~/stores/pluginStore'
import { useUiStore } from '~/stores/uiStore'

/**
 * Settings → Keyboard: every shortcut with its keys, to change.
 *
 * Click a key and press the new one; × takes a key off, + adds another (up
 * to MAX_KEYS), and the arrow puts a row back as it came. A key something
 * else already has is offered to swap (when one was replaced) or to move
 * here. Plugins' commands are listed under their plugin's name, with one key
 * each; what is set here beats what the plugin asked for.
 *
 * A few keys are locked (Esc for panic, Ctrl K, ?): they always work, so
 * there is always a way to stop everything and a way back to this list.
 * While a key is being picked, every key press comes here first (a listener
 * on the window, capturing): nothing else runs it, and Esc only cancels.
 */
const hotkeys = useHotkeyStore()
const plugins = usePluginStore()
const ui = useUiStore()

const filter = ref('')

const GROUP_ICON: Record<string, string> = {
  Playback: 'i-carbon-play-filled-alt',
  Navigate: 'i-carbon-compass',
  Library: 'i-carbon-video-chat',
  Audio: 'i-carbon-volume-up',
  Speed: 'i-carbon-meter',
  Session: 'i-carbon-hourglass',
  Safety: 'i-carbon-warning-hex',
  Help: 'i-carbon-help',
}

interface KeyRow {
  /** 'app:next', 'plugin:<plugin id>/<command id>'. */
  rowKey: string
  target: KeyTarget
  label: string
  /** Locked keys, as keycaps. */
  fixed: string[][]
  keys: Chord[]
  max: number
  changed: boolean
  /** Said on the reset button: what it goes back to. */
  resetTip: string
}

interface Group { title: string, icon: string, rows: KeyRow[] }

const capsText = (c: Chord) => hotkeys.caps(c).join(' ')

function appRow(id: HotkeyId): KeyRow {
  const a = hotkeyAction(id)
  const defaults = defaultKeys(id).map(capsText)
  return {
    rowKey: `app:${id}`,
    target: { kind: 'app', id },
    label: a.label,
    fixed: (a.fixed ?? []).map(f => keyLabel(f).split(' + ')),
    keys: hotkeys.keysOf(id),
    max: MAX_KEYS,
    changed: hotkeys.changed(id),
    resetTip: defaults.length ? `Back to ${defaults.join(', ')}` : 'Back to no key',
  }
}

const groups = computed<Group[]>(() => {
  const own = HOTKEY_GROUPS
    .map(g => ({ title: g.title, icon: GROUP_ICON[g.title] ?? 'i-carbon-keyboard', rows: g.rows.filter(isAction).map(a => appRow(a.id)) }))
  const theirs = plugins.commandGroups.map(p => ({
    title: p.manifest.name,
    icon: 'i-carbon-application',
    rows: p.commands.map((c): KeyRow => {
      const key = pluginKey(p.manifest.id, c.id)
      return {
        rowKey: `plugin:${key}`,
        target: { kind: 'plugin', key },
        label: c.title,
        fixed: [],
        keys: c.kbd ? [c.kbd] : [],
        max: 1,
        changed: hotkeys.pluginPick(key) !== undefined,
        resetTip: 'Back to the key the plugin asks for',
      }
    }),
  }))
  const q = filter.value.trim().toLowerCase()
  const text = (r: KeyRow) => [...r.fixed.map(f => f.join(' ')), ...r.keys.map(capsText)].join(' ').toLowerCase()
  return [...own, ...theirs]
    .map(g => ({ ...g, rows: g.rows.filter(r => !q || r.label.toLowerCase().includes(q) || g.title.toLowerCase().includes(q) || text(r).includes(q)) }))
    .filter(g => g.rows.length)
})

const rowByKey = (k: string) => groups.value.flatMap(g => g.rows).find(r => r.rowKey === k)
const anyChanged = computed(() => Object.keys(hotkeys.prefs.app).length > 0 || Object.keys(hotkeys.prefs.plugins).length > 0)

// ─── Picking a key ───────────────────────────────────────────────────────────

/** The key being picked: which row, and which of its keys (null: one more). */
const capture = ref<{ rowKey: string, index: number | null } | null>(null)

/** Something that has a key now, and the key as it has it (for panic, maybe the Shift form). */
interface Holder { target: KeyTarget, label: string, chord: Chord }
/** A key picked that something else has: what to do about it is asked under the row. */
const conflict = ref<{ rowKey: string, target: KeyTarget, chord: Chord, replacing: Chord | null, holders: Holder[] } | null>(null)
/** A line under a row: why a key can't be had, or what a reset took back. */
const notice = ref<{ rowKey: string, text: string } | null>(null)

function clear() {
  capture.value = null
  conflict.value = null
  notice.value = null
}
watch(() => ui.settingsOpen, open => !open && clear())

function start(row: KeyRow, index: number | null) {
  clear()
  capture.value = { rowKey: row.rowKey, index }
}

const capturing = (row: KeyRow, index: number | null) => capture.value?.rowKey === row.rowKey && capture.value.index === index

function commandLabel(key: string) {
  for (const p of plugins.commandGroups) {
    const cmd = p.commands.find(c => pluginKey(p.manifest.id, c.id) === key)
    if (cmd)
      return `${p.manifest.name}: ${cmd.title}`
  }
  return `a command of ${key.split('/')[0]} (switched off)`
}

const sameTarget = (a: KeyTarget, b: KeyTarget) => (a.kind === 'app' ? b.kind === 'app' && a.id === b.id : b.kind === 'plugin' && a.key === b.key)

/**
 * Who has this key now, besides `self`: one of playhound's actions, a plugin's
 * command, or a command the user gave it to whose plugin is off. Panic's keys
 * work with Shift too, so for panic both are looked at.
 */
function holdersOf(c: Chord, self: KeyTarget): Holder[] {
  const variants = self.kind === 'app' && hotkeyAction(self.id).loose ? [c, { ...c, shift: true }] : [c]
  const out: Holder[] = []
  const add = (h: Holder) => {
    if (!sameTarget(h.target, self) && !out.some(o => sameTarget(o.target, h.target)))
      out.push(h)
  }
  for (const v of variants) {
    const app = hotkeys.ownerOf(v)
    if (app)
      add({ target: { kind: 'app', id: app }, label: hotkeyAction(app).label, chord: v })
    for (const p of plugins.commandGroups) {
      for (const cmd of p.commands) {
        if (cmd.kbd && chordId(cmd.kbd) === chordId(v))
          add({ target: { kind: 'plugin', key: pluginKey(p.manifest.id, cmd.id) }, label: `${p.manifest.name}: ${cmd.title}`, chord: v })
      }
    }
    const picked = hotkeys.pickedBy(v)
    if (picked)
      add({ target: { kind: 'plugin', key: picked }, label: commandLabel(picked), chord: v })
  }
  return out
}

function onCaptureKey(e: KeyboardEvent) {
  const c = capture.value
  if (!c)
    return
  e.preventDefault()
  e.stopImmediatePropagation()
  // Shift, Ctrl, Alt on their own: wait for the key that goes with them.
  if (isModifierCode(e.code))
    return
  capture.value = null
  const row = rowByKey(c.rowKey)
  if (!row)
    return
  // Esc only cancels: it can't be a key here (it is panic's), and it mustn't close Settings.
  if (e.code === 'Escape' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey)
    return
  const pressed = chordOf(e)
  const chord = row.target.kind === 'app' ? forAction(row.target.id, pressed) : pressed
  const why = whyNot(chord, e.key)
  if (why) {
    notice.value = { rowKey: row.rowKey, text: `${why}.` }
    return
  }
  if (row.keys.some(k => chordId(k) === chordId(chord)))
    return
  const replacing = c.index === null ? null : row.keys[c.index] ?? null
  const holders = holdersOf(chord, row.target)
  if (!holders.length) {
    hotkeys.assign(row.target, chord, replacing, null)
    return
  }
  conflict.value = { rowKey: row.rowKey, target: row.target, chord, replacing, holders }
}
useEventListener(window, 'keydown', onCaptureKey, { capture: true })

/** Settle a clash: the key moves here, and the others lose it — or, swapping, get the key it replaced. */
function resolve(swap: boolean) {
  const k = conflict.value
  if (!k)
    return
  conflict.value = null
  const [first, ...rest] = k.holders
  hotkeys.assign(k.target, k.chord, k.replacing, first.target, swap && rest.length === 0, first.chord)
  for (const h of rest)
    hotkeys.remove(h.target, h.chord)
}

function remove(row: KeyRow, c: Chord) {
  clear()
  hotkeys.remove(row.target, c)
}

function reset(row: KeyRow) {
  clear()
  if (row.target.kind === 'plugin') {
    hotkeys.resetPluginPick(row.target.key)
    return
  }
  const taken = hotkeys.resetKeys(row.target.id)
  if (taken.length) {
    notice.value = {
      rowKey: row.rowKey,
      text: `${taken.map(t => `${capsText(t.chord)} came back from “${t.from.kind === 'app' ? hotkeyAction(t.from.id).label : commandLabel(t.from.key)}”`).join('; ')}.`,
    }
  }
}

const confirmAll = ref(false)
watch(() => ui.settingsOpen, () => (confirmAll.value = false))
function resetAll() {
  clear()
  confirmAll.value = false
  hotkeys.resetAll()
}
</script>

<template>
  <div class="flex flex-col gap-3">
    <p class="hint">
      Click a key, then press the new one. Shortcuts never fire while you type in a field.
      A few always stay: <UiKbd>Esc</UiKbd> panics, <UiKbd>{{ MOD_KEY }} K</UiKbd> opens the palette and <UiKbd>?</UiKbd> the list.
    </p>

    <UiInput v-model="filter" icon="i-carbon-search" placeholder="Filter shortcuts…" clearable />

    <section
      v-for="g in groups"
      :key="g.title"
      class="px-4 py-2 card"
      :class="g.title === 'Safety' ? '!border-danger/30 !bg-danger/6' : ''"
    >
      <header class="py-1 flex gap-2 items-center">
        <span :class="[g.icon, g.title === 'Safety' ? 'text-danger' : 'text-accent-300']" class="text-[14px]" />
        <span class="eyebrow">{{ g.title }}</span>
      </header>
      <div
        v-for="row in g.rows"
        :key="row.rowKey"
        class="py-2 border-t border-edge flex flex-col gap-1.5 first-of-type:border-t-0"
      >
        <div class="flex flex-wrap gap-x-3 gap-y-1.5 items-center">
          <span class="text-[12.5px] leading-snug flex-[1_1_160px] min-w-0" :class="row.changed ? 'text-fg' : 'text-fg-muted'">{{ row.label }}</span>
          <span class="flex flex-wrap gap-1 items-center justify-end">
            <span
              v-for="(f, fi) in row.fixed"
              :key="`f${fi}`"
              v-tip="'Always works; can’t be changed'"
              class="kbs-fixed"
            >
              <span class="i-carbon-locked text-[11px]" />
              <UiKbd v-for="cap in f" :key="cap">{{ cap }}</UiKbd>
            </span>
            <span v-for="(k, ki) in row.keys" :key="chordId(k)" class="kbs-key" :class="capturing(row, ki) ? 'is-on' : ''">
              <button
                type="button"
                class="kbs-cap"
                :aria-label="capturing(row, ki) ? 'Press the new key' : `Change ${capsText(k)}`"
                @click="start(row, ki)"
                @blur="capturing(row, ki) && (capture = null)"
              >
                <span v-if="capturing(row, ki)" class="kbs-wait">Press a key…</span>
                <template v-else>
                  <UiKbd v-for="cap in hotkeys.caps(k)" :key="cap">{{ cap }}</UiKbd>
                </template>
              </button>
              <button v-tip="'Remove this key'" type="button" class="kbs-x" :aria-label="`Remove ${capsText(k)}`" @click="remove(row, k)">
                <span class="i-carbon-close" />
              </button>
            </span>
            <button
              v-if="row.keys.length < row.max"
              v-tip="capturing(row, null) ? undefined : row.keys.length ? 'Add another key' : 'Give it a key'"
              type="button"
              class="kbs-add"
              :class="capturing(row, null) ? 'is-on' : ''"
              :aria-label="capturing(row, null) ? 'Press the new key' : row.keys.length ? 'Add another key' : 'Give it a key'"
              @click="start(row, null)"
              @blur="capturing(row, null) && (capture = null)"
            >
              <span v-if="capturing(row, null)" class="kbs-wait">Press a key…</span>
              <template v-else>
                <span class="i-carbon-add" />
                <span v-if="!row.keys.length && !row.fixed.length">No key</span>
              </template>
            </button>
            <UiIconButton v-if="row.changed" icon="i-carbon-reset" :label="row.resetTip" size="xs" @click="reset(row)" />
          </span>
        </div>

        <div v-if="conflict?.rowKey === row.rowKey" class="kbs-ask" role="alert">
          <span class="text-[12px] text-fg-muted flex-[1_1_180px] min-w-0">
            <UiKbd v-for="cap in hotkeys.caps(conflict.chord)" :key="cap">{{ cap }}</UiKbd>
            is already on “{{ conflict.holders[0].label }}”{{ conflict.holders.length > 1 ? ` and “${conflict.holders[1].label}”` : '' }}.
          </span>
          <span class="flex flex-wrap gap-1.5">
            <UiButton v-if="conflict.replacing && conflict.holders.length === 1" size="xs" icon="i-carbon-arrows-horizontal" @click="resolve(true)">
              Swap for {{ capsText(conflict.replacing) }}
            </UiButton>
            <UiButton size="xs" variant="primary" @click="resolve(false)">
              Move it here
            </UiButton>
            <UiButton size="xs" variant="ghost" @click="conflict = null">
              Cancel
            </UiButton>
          </span>
        </div>
        <p v-else-if="notice?.rowKey === row.rowKey" class="text-[11.5px] text-warn m-0" aria-live="polite">
          {{ notice.text }}
        </p>
      </div>
    </section>

    <p v-if="!groups.length" class="hint py-6 text-center">
      No shortcut matches “{{ filter }}”.
    </p>

    <div class="flex flex-wrap gap-2 items-center">
      <span class="hint flex-[1_1_200px] min-w-0">The script editor’s keys and the mouse gestures stay as they are (the editor’s come first while it is open); the full list has them.</span>
      <template v-if="confirmAll">
        <span class="text-[12px] text-fg-muted">Every key back as it came, plugins’ too?</span>
        <UiButton size="sm" variant="danger" @click="resetAll">
          Reset all
        </UiButton>
        <UiButton size="sm" variant="ghost" @click="confirmAll = false">
          Cancel
        </UiButton>
      </template>
      <UiButton v-else size="sm" icon="i-carbon-reset" :disabled="!anyChanged" @click="confirmAll = true">
        Reset all keys
      </UiButton>
    </div>
  </div>
</template>

<style scoped>
.kbs-key {
  display: inline-flex;
  align-items: center;
  border-radius: var(--radius-sm);
  background: color-mix(in srgb, var(--text) 5%, transparent);
  transition: background-color var(--dur-fast);
}
.kbs-key:hover {
  background: color-mix(in srgb, var(--text) 9%, transparent);
}
.kbs-key.is-on,
.kbs-add.is-on {
  background: var(--accent-soft);
  box-shadow: 0 0 0 1.5px color-mix(in srgb, var(--accent) 70%, transparent);
}
.kbs-cap {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 26px;
  padding: 0 4px 0 5px;
  border-radius: var(--radius-sm);
  cursor: pointer;
}
.kbs-cap:focus-visible,
.kbs-x:focus-visible,
.kbs-add:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 60%, transparent);
}
.kbs-x {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 26px;
  font-size: 11px;
  color: var(--text-faint);
  border-radius: var(--radius-sm);
}
.kbs-x:hover {
  color: var(--danger);
}
.kbs-add {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 26px;
  min-width: 26px;
  padding: 0 6px;
  justify-content: center;
  font-size: 11.5px;
  color: var(--text-faint);
  border: 1px dashed var(--border-strong);
  border-radius: var(--radius-sm);
  transition:
    color var(--dur-fast),
    border-color var(--dur-fast);
}
.kbs-add:hover {
  color: var(--text);
  border-color: color-mix(in srgb, var(--text) 35%, transparent);
}
.kbs-wait {
  padding: 0 4px;
  font-size: 11.5px;
  color: var(--accent-light);
  white-space: nowrap;
  animation: kbs-pulse 1.2s ease-in-out infinite;
}
@keyframes kbs-pulse {
  50% {
    opacity: 0.55;
  }
}
.kbs-fixed {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 26px;
  padding: 0 6px 0 5px;
  color: var(--text-faint);
}
.kbs-ask {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 10px;
  padding: 8px 10px;
  border-radius: var(--radius-md);
  background: color-mix(in srgb, var(--warn, var(--accent)) 10%, transparent);
}
.kbs-ask :deep(kbd) {
  margin-right: 2px;
}
</style>
