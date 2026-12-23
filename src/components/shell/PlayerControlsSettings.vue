<script setup lang="ts">
/**
 * Settings → Player controls: what the player shows (lib/playerControls).
 * The desktop dock: a preset, or each control on or off. The phone: up to
 * two quick buttons on the player bar, a strip of buttons over the side of
 * the video, which side, and whether the strip stays while the video plays.
 * The layout in use comes first; the Android app only has the phone's.
 * Plugins' commands can be buttons on either, picked apart from the presets.
 */
import type { DockItem, PhoneItem, StripSide } from '~/lib/playerControls'
import { computed, ref } from 'vue'
import UiField from '~/components/ui/UiField.vue'
import UiSegmented from '~/components/ui/UiSegmented.vue'
import UiSettingsCard from '~/components/ui/UiSettingsCard.vue'
import UiSwitch from '~/components/ui/UiSwitch.vue'
import { useCompactLayout } from '~/composables/useCompactLayout'
import { usePlayerControls } from '~/composables/usePlayerControls'
import { isAndroidApp } from '~/lib/platform'
import { DOUBLE_TAP_OPTIONS, HIDE_AFTER_OPTIONS, playerBehaviour, SEEK_STEP_FAR_OPTIONS, SEEK_STEP_OPTIONS, setBehaviour } from '~/lib/playerBehaviour'
import { BAR_SLOTS, DOCK_GROUPS, DOCK_PRESETS, PHONE_ITEMS, PHONE_PRESETS, pluginKey } from '~/lib/playerControls'
import { useSessionControlStore } from '~/stores/sessionControlStore'

const controls = usePlayerControls()
const control = useSessionControlStore()
const compact = useCompactLayout()

const CUSTOM = 'custom'
const surface = ref<'phone' | 'dock'>(isAndroidApp || compact.value ? 'phone' : 'dock')
const SURFACES = [
  { value: 'dock' as const, label: 'Desktop bar', icon: 'i-carbon-laptop' },
  { value: 'phone' as const, label: 'Phone', icon: 'i-carbon-mobile' },
]

// ─── Desktop dock ────────────────────────────────────────────────────────────
const dockPreset = computed({
  get: () => controls.prefs.value.dock.preset,
  set: (id: string) => controls.setDockPreset(id),
})
const dockPresets = [...DOCK_PRESETS.map(p => ({ id: p.id, label: p.label, hint: p.hint })), { id: CUSTOM, label: 'Your own', hint: 'The controls ticked below' }]
/** Edge is only offered while edges are on. */
const dockGroups = computed(() => DOCK_GROUPS.map(g => ({ ...g, items: g.items.filter(i => i.id !== 'edge' || control.settings.enabled) })))
const dockOn = (id: DockItem) => controls.dock.value.has(id)

// ─── Phone ───────────────────────────────────────────────────────────────────
const phonePreset = computed({
  get: () => controls.prefs.value.phone.preset,
  set: (id: string) => controls.setPhonePreset(id),
})
const phonePresets = [...PHONE_PRESETS.map(p => ({ id: p.id, label: p.label, hint: p.hint })), { id: CUSTOM, label: 'Your own', hint: 'The buttons picked below' }]
const phoneItems = computed(() => PHONE_ITEMS.filter(i => i.id !== 'edge' || control.settings.enabled))
const barItems = computed(() => phoneItems.value.filter(i => i.slots > 0))
const onBar = (id: PhoneItem) => controls.phone.value.bar.includes(id)
const onStrip = (id: PhoneItem) => controls.phone.value.strip.includes(id)

const side = computed({
  get: () => controls.prefs.value.phone.side,
  set: (v: StripSide) => controls.setStripSide(v),
})
const SIDES = [
  { value: 'left' as const, label: 'Left' },
  { value: 'right' as const, label: 'Right' },
]
// ─── Plugins' commands ───────────────────────────────────────────────────────
/** The dock's picks on the desktop page, the strip's on the phone's. */
// ─── Behaviour ───────────────────────────────────────────────────────────────
const seconds = (list: readonly number[]) => list.map(value => ({ value, label: `${value} s` }))
const HIDE_AFTER = HIDE_AFTER_OPTIONS.map(o => ({ value: o.value, label: o.label }))
const SEEK_STEPS = seconds(SEEK_STEP_OPTIONS)
const SEEK_STEPS_FAR = seconds(SEEK_STEP_FAR_OPTIONS)
const DOUBLE_TAPS = seconds(DOUBLE_TAP_OPTIONS)
const CLOCKS = [{ value: 'duration' as const, label: 'Length' }, { value: 'remaining' as const, label: 'Time left' }]
const hideAfter = computed({ get: () => playerBehaviour.value.hideAfterMs, set: (v: number) => setBehaviour({ hideAfterMs: v }) })
const seekStep = computed({ get: () => playerBehaviour.value.seekStep, set: (v: number) => setBehaviour({ seekStep: v }) })
const seekStepFar = computed({ get: () => playerBehaviour.value.seekStepFar, set: (v: number) => setBehaviour({ seekStepFar: v }) })
const doubleTap = computed({ get: () => playerBehaviour.value.doubleTap, set: (v: number) => setBehaviour({ doubleTap: v }) })
const clock = computed({ get: () => playerBehaviour.value.clock, set: (v: 'duration' | 'remaining') => setBehaviour({ clock: v }) })

const pluginWhere = computed(() => (surface.value === 'dock' ? 'dock' : 'strip') as 'dock' | 'strip')
const pluginOn = (pluginId: string, commandId: string) => controls.prefs.value.plugins[pluginWhere.value].includes(pluginKey(pluginId, commandId))

const always = computed({
  get: () => controls.prefs.value.phone.always,
  set: (v: boolean) => controls.setStripAlways(v),
})
</script>

<template>
  <div class="flex flex-col gap-3">
    <UiSegmented v-if="!isAndroidApp" v-model="surface" :options="SURFACES" size="xs" class="self-start" />

    <!-- ═══ Desktop bar ═══ -->
    <template v-if="surface === 'dock'">
      <div class="px-4 py-3 card flex flex-col gap-2">
        <span class="text-[13px] text-fg font-medium">The bar at the bottom</span>
        <div class="pcs-grid">
          <button
            v-for="p in dockPresets"
            :key="p.id"
            type="button"
            class="pcs-chip"
            :class="dockPreset === p.id ? 'is-on' : ''"
            :aria-pressed="dockPreset === p.id"
            @click="dockPreset = p.id"
          >
            <span class="min-w-0">
              <span class="font-medium block truncate">{{ p.label }}</span>
              <span class="pcs-sub">{{ p.hint }}</span>
            </span>
            <span class="pcs-check" :class="dockPreset === p.id ? 'i-carbon-checkmark' : ''" />
          </button>
        </div>
        <p class="hint">
          Play, previous, next, mute and fullscreen always stay. When the window is too narrow, what you keep folds into ⋯. Right-click the bar to switch presets from there.
        </p>
      </div>

      <div v-for="g in dockGroups" :key="g.label" class="px-4 py-3 card flex flex-col gap-2">
        <span class="eyebrow">{{ g.label }}</span>
        <div class="pcs-grid">
          <button
            v-for="i in g.items"
            :key="i.id"
            type="button"
            class="pcs-chip"
            :class="dockOn(i.id) ? 'is-on' : ''"
            :aria-pressed="dockOn(i.id)"
            @click="controls.toggleDock(i.id)"
          >
            <span :class="i.icon" class="text-[15px] shrink-0" />
            <span class="min-w-0">
              <span class="block truncate">{{ i.label }}</span>
              <span v-if="i.hint" class="pcs-sub">{{ i.hint }}</span>
            </span>
            <span class="pcs-check" :class="dockOn(i.id) ? 'i-carbon-checkmark' : ''" />
          </button>
        </div>
      </div>
    </template>

    <!-- ═══ Phone ═══ -->
    <template v-else>
      <div class="px-4 py-3 card flex flex-col gap-2">
        <span class="text-[13px] text-fg font-medium">On-screen controls</span>
        <div class="pcs-grid">
          <button
            v-for="p in phonePresets"
            :key="p.id"
            type="button"
            class="pcs-chip"
            :class="phonePreset === p.id ? 'is-on' : ''"
            :aria-pressed="phonePreset === p.id"
            @click="phonePreset = p.id"
          >
            <span class="min-w-0">
              <span class="font-medium block truncate">{{ p.label }}</span>
              <span class="pcs-sub">{{ p.hint }}</span>
            </span>
            <span class="pcs-check" :class="phonePreset === p.id ? 'i-carbon-checkmark' : ''" />
          </button>
        </div>
        <p class="hint">
          Everything stays in the player's <span class="font-semibold">…</span> controls as well.
        </p>
      </div>

      <div class="px-4 py-3 card flex flex-col gap-2">
        <div class="flex gap-2 items-baseline">
          <span class="text-[13px] text-fg font-medium">Over the video</span>
          <span class="hint">A strip of buttons down one side, there when the player's controls are</span>
        </div>
        <div class="pcs-grid">
          <button
            v-for="i in phoneItems"
            :key="i.id"
            type="button"
            class="pcs-chip"
            :class="onStrip(i.id) ? 'is-on' : ''"
            :aria-pressed="onStrip(i.id)"
            @click="controls.togglePhone('strip', i.id)"
          >
            <span :class="i.icon" class="text-[15px] shrink-0" />
            <span class="min-w-0">
              <span class="block truncate">{{ i.label }}</span>
              <span v-if="i.hint" class="pcs-sub">{{ i.hint }}</span>
            </span>
            <span class="pcs-check" :class="onStrip(i.id) ? 'i-carbon-checkmark' : ''" />
          </button>
        </div>
        <div class="my-1 divider-y" />
        <UiField label="Side">
          <UiSegmented v-model="side" :options="SIDES" size="xs" />
        </UiField>
        <UiSwitch v-model="always" label="Keep it while the video plays" hint="Dimmed, rather than fading with the player's controls" />
      </div>

      <div class="px-4 py-3 card flex flex-col gap-2">
        <div class="flex gap-2 items-baseline">
          <span class="text-[13px] text-fg font-medium">On the player bar</span>
          <span class="hint">Beside play, room for {{ BAR_SLOTS }} buttons; a pair takes both</span>
        </div>
        <div class="pcs-grid">
          <button
            v-for="i in barItems"
            :key="i.id"
            type="button"
            class="pcs-chip"
            :class="onBar(i.id) ? 'is-on' : ''"
            :aria-pressed="onBar(i.id)"
            @click="controls.togglePhone('bar', i.id)"
          >
            <span :class="i.icon" class="text-[15px] shrink-0" />
            <span class="min-w-0 block truncate">{{ i.label }}</span>
            <span class="pcs-check" :class="onBar(i.id) ? 'i-carbon-checkmark' : ''" />
          </button>
        </div>
      </div>
    </template>

    <!-- ═══ Plugins' commands ═══ -->
    <div class="px-4 py-3 card flex flex-col gap-2">
      <div class="flex gap-2 items-baseline">
        <span class="text-[13px] text-fg font-medium">Plugins</span>
        <span class="hint">Their commands as buttons {{ surface === 'dock' ? 'on the bar' : 'over the video' }}, whichever preset you pick</span>
      </div>
      <p v-if="!controls.pluginGroups.value.length" class="hint">
        None of the plugins that are on has a command to offer. Stroke effects, the beat bar and the board game's die are a few that do.
      </p>
      <template v-for="g in controls.pluginGroups.value" :key="g.manifest.id">
        <span class="eyebrow mt-1">{{ g.manifest.name }}</span>
        <div class="pcs-grid">
          <button
            v-for="c in g.commands"
            :key="c.id"
            type="button"
            class="pcs-chip"
            :class="pluginOn(g.manifest.id, c.id) ? 'is-on' : ''"
            :aria-pressed="pluginOn(g.manifest.id, c.id)"
            @click="controls.togglePlugin(pluginWhere, pluginKey(g.manifest.id, c.id))"
          >
            <span v-if="c.icon" class="plugin-icon text-[15px] shrink-0" v-html="c.icon" />
            <span v-else class="i-carbon-application text-[15px] shrink-0" />
            <span class="min-w-0 block truncate">{{ c.title }}</span>
            <span class="pcs-check" :class="pluginOn(g.manifest.id, c.id) ? 'i-carbon-checkmark' : ''" />
          </button>
        </div>
      </template>
    </div>

    <!-- ═══ Behaviour ═══ -->
    <UiSettingsCard title="Behaviour" hint="How the player answers, whichever buttons it shows">
      <UiField label="Controls over the video hide" hint="After the pointer or your finger rests. Paused, they stay.">
        <UiSegmented v-model="hideAfter" :options="HIDE_AFTER" size="xs" />
      </UiField>
      <UiField :label="isAndroidApp ? 'Double tap seeks' : 'Double-click seeks'" hint="On the left or right third of the video">
        <UiSegmented v-model="doubleTap" :options="DOUBLE_TAPS" size="xs" />
      </UiField>
      <template v-if="!isAndroidApp">
        <UiField label="Arrow keys seek">
          <UiSegmented v-model="seekStep" :options="SEEK_STEPS" size="xs" />
        </UiField>
        <UiField label="Shift + arrow keys seek">
          <UiSegmented v-model="seekStepFar" :options="SEEK_STEPS_FAR" size="xs" />
        </UiField>
        <UiField label="The clock shows" hint="Beside the time played. Clicking it on the bar switches it too.">
          <UiSegmented v-model="clock" :options="CLOCKS" size="xs" />
        </UiField>
      </template>
    </UiSettingsCard>
  </div>
</template>

<style scoped>
.pcs-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(196px, 1fr));
  gap: 6px;
}
.pcs-chip {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 40px;
  padding: 6px 10px;
  border-radius: var(--radius-md);
  font-size: 12.5px;
  line-height: 1.25;
  text-align: left;
  color: var(--text-muted);
  background: color-mix(in srgb, var(--text) 5%, transparent);
  transition:
    background-color var(--dur-fast),
    color var(--dur-fast);
}
.pcs-chip:hover {
  color: var(--text);
  background: color-mix(in srgb, var(--text) 8%, transparent);
}
.pcs-chip:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 60%, transparent);
}
.pcs-chip.is-on {
  color: var(--text);
  background: var(--accent-soft);
}
.pcs-chip > .min-w-0 {
  flex: 1 1 0;
}
.pcs-sub {
  display: block;
  margin-top: 1px;
  font-size: 11px;
  color: var(--text-faint);
}
.pcs-check {
  flex-shrink: 0;
  width: 15px;
  height: 15px;
  margin-left: auto;
  color: var(--accent-light);
}
</style>
