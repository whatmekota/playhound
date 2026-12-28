<script setup lang="ts">
import type { MotionLevel, RadiusLevel, ThemeId } from '~/lib/appearance'
import { computed } from 'vue'
import UiButton from '~/components/ui/UiButton.vue'
import UiField from '~/components/ui/UiField.vue'
import UiSegmented from '~/components/ui/UiSegmented.vue'
import UiSwitch from '~/components/ui/UiSwitch.vue'
import { useHideSystemBars } from '~/composables/useSystemBars'
import { appliedScale, UI_SCALE_AUTO, UI_SCALES, useUiScale } from '~/composables/useUiScale'
import { ACCENT_PRESETS, DEFAULT_APPEARANCE } from '~/lib/appearance'
import { LOGOS } from '~/lib/logos'
import { isAndroidApp, MOD_KEY } from '~/lib/platform'
import { useAppearanceStore } from '~/stores/appearanceStore'
import { THEMES, useThemeStore } from '~/stores/themeStore'
import { useUiStore } from '~/stores/uiStore'
import BrandMark from './BrandMark.vue'

/**
 * Settings → Appearance: the theme and the logo, then the user's own accent
 * colour and corner roundness, then how much moves and the frosted glass,
 * with the interface size and the sidebar labels.
 */
const ui = useUiStore()
const theme = useThemeStore()
const look = useAppearanceStore()

const THEME_NOTE: Record<ThemeId, string> = {
  dark: 'Neutral black, magenta accent',
  light: 'For daylight',
  catppuccin: 'Mocha, soft pastels',
  dracula: 'Purple night, pink accent',
}

const uiScale = useUiScale()
/** Auto first (the desktop app picks for the screen), then the sizes. */
const SCALE_OPTIONS = computed(() => [
  { value: UI_SCALE_AUTO, label: !isAndroidApp && uiScale.scale.value === UI_SCALE_AUTO ? `Auto (${Math.round(appliedScale.value * 100)}%)` : 'Auto' },
  ...UI_SCALES.map(s => ({ value: s as number, label: `${Math.round(s * 100)}%` })),
])
const hideSystemBars = useHideSystemBars()

// ── Colour and shape ────────────────────────────────────────────────────────
const accent = computed(() => look.state.accent)
/** A colour of the user's own that is none of the swatches. */
const customAccent = computed(() => !!accent.value && !ACCENT_PRESETS.some(p => p.value === accent.value))
function pickCustom(e: Event) {
  look.set({ accent: (e.target as HTMLInputElement).value })
}

const RADIUS_OPTIONS: { value: RadiusLevel, label: string }[] = [
  { value: 'sharp', label: 'Sharp' },
  { value: 'default', label: 'Default' },
  { value: 'round', label: 'Round' },
]
const radius = computed<RadiusLevel>({
  get: () => look.state.radius,
  set: v => look.set({ radius: v }),
})

const changed = computed(() => {
  const s = look.state
  return s.accent !== DEFAULT_APPEARANCE.accent || s.radius !== DEFAULT_APPEARANCE.radius
})
function resetShape() {
  look.set({ accent: DEFAULT_APPEARANCE.accent, radius: DEFAULT_APPEARANCE.radius })
}

// ── Motion and effects ──────────────────────────────────────────────────────
const MOTION_OPTIONS: { value: MotionLevel, label: string }[] = [
  { value: 'system', label: 'System' },
  { value: 'full', label: 'Full' },
  { value: 'subtle', label: 'Subtle' },
  { value: 'off', label: 'Off' },
]
const MOTION_HINT: Record<MotionLevel, string> = {
  system: 'Follows your system: if it asks for less motion, nothing is animated.',
  full: 'Everything is animated, whatever your system asks for.',
  subtle: 'Short fades only: nothing slides or bounces.',
  off: 'Nothing is animated. Loading spinners still turn.',
}
const motion = computed<MotionLevel>({
  get: () => look.state.motion,
  set: v => look.set({ motion: v }),
})
const glass = computed<boolean>({
  get: () => look.state.glass,
  set: v => look.set({ glass: v }),
})
</script>

<template>
  <!-- Theme -->
  <section class="flex flex-col gap-3" aria-label="Theme">
    <div class="gap-3 grid grid-cols-2" role="radiogroup" aria-label="Theme">
      <button
        v-for="t in THEMES"
        :key="t.id"
        type="button"
        role="radio"
        :aria-checked="theme.current === t.id"
        class="group p-1.5 text-left focusable rounded-[var(--radius-lg)] flex flex-col gap-2 transition-[box-shadow,transform] duration-200 hover:-translate-y-0.5"
        :class="theme.current === t.id ? 'ring-2 ring-accent shadow-[var(--shadow-md)]' : 'ring-1 ring-edge-strong hover:ring-fg/25'"
        @click="theme.apply(t.id)"
      >
        <!-- A tiny copy of the shell, drawn in that theme's own tokens:
             data-theme scopes the variables to this subtree. -->
        <span :data-theme="t.id" class="rounded-[var(--radius-md)] bg-surface-950 flex h-[92px] w-full pointer-events-none overflow-hidden">
          <span class="pt-2 border-r border-edge bg-surface-900 flex shrink-0 flex-col gap-1.5 w-6 items-center">
            <span class="rounded-[3px] bg-accent h-2.5 w-2.5" />
            <span class="rounded-full bg-fg/25 h-1 w-2.5" />
            <span class="rounded-full bg-fg/15 h-1 w-2.5" />
            <span class="rounded-full bg-fg/15 h-1 w-2.5" />
          </span>
          <span class="p-2 flex flex-1 flex-col gap-1.5 min-w-0">
            <span class="rounded-[5px] bg-surface-800 flex-1 relative">
              <span class="text-accent-contrast rounded-full bg-accent center h-4 w-4 left-1/2 top-1/2 absolute -translate-x-1/2 -translate-y-1/2">
                <span class="i-carbon-play-filled-alt text-[8px]" />
              </span>
            </span>
            <span class="flex gap-1 items-center">
              <span class="rounded-full bg-fg/80 h-1 w-8" />
              <span class="rounded-full bg-fg-faint h-1 w-5" />
            </span>
            <span class="rounded-full bg-surface-700 h-1 relative overflow-hidden">
              <span class="rounded-full bg-accent w-2/5 inset-y-0 left-0 absolute" />
            </span>
          </span>
          <span class="p-1.5 border-l border-edge bg-surface-900 flex shrink-0 flex-col gap-1 w-9">
            <span class="rounded-[3px] bg-surface-800 h-3" />
            <span class="rounded-[3px] bg-accent-soft h-3" />
            <span class="rounded-[3px] bg-surface-800 h-3" />
          </span>
        </span>
        <span class="px-1.5 pb-1 flex gap-2 items-center">
          <span class="flex flex-1 flex-col min-w-0">
            <span class="text-[13px] text-fg font-medium">{{ t.label }}</span>
            <span class="hint truncate">{{ THEME_NOTE[t.id] }}</span>
          </span>
          <span
            class="text-accent-contrast rounded-full bg-accent center shrink-0 h-5 w-5 transition-all duration-200"
            :class="theme.current === t.id ? 'scale-100 opacity-100' : 'scale-50 opacity-0'"
          >
            <span class="i-carbon-checkmark text-[12px]" />
          </span>
        </span>
      </button>
    </div>

    <!-- Logo: also swaps the favicon, so the browser tab follows. -->
    <div class="flex flex-col gap-2">
      <div class="flex gap-2 items-baseline">
        <span class="text-[13px] text-fg font-medium">Logo</span>
        <span class="hint">Shown in the sidebar, on the splash and as the tab icon</span>
      </div>
      <div class="gap-2 grid grid-cols-4" role="radiogroup" aria-label="Logo">
        <button
          v-for="l in LOGOS"
          :key="l.id"
          v-tip="l.note"
          type="button"
          role="radio"
          :aria-checked="theme.logo === l.id"
          :aria-label="l.label"
          class="group p-2 focusable rounded-[var(--radius-lg)] flex flex-col gap-1.5 transition-[box-shadow,transform] items-center duration-200 hover:-translate-y-0.5"
          :class="theme.logo === l.id ? 'ring-2 ring-accent shadow-[var(--shadow-md)] bg-accent-soft' : 'ring-1 ring-edge-strong hover:ring-fg/25'"
          @click="theme.setLogo(l.id)"
        >
          <BrandMark :logo="l.id" :tongue="theme.logoTongue" :size="52" class="transition-transform ease-[var(--ease-spring)] duration-300 group-hover:scale-105" />
          <span class="text-[12px] font-medium" :class="theme.logo === l.id ? 'text-fg' : 'text-fg-muted'">{{ l.label }}</span>
        </button>
      </div>
      <div class="mt-1 px-4 py-3 card">
        <UiSwitch
          :model-value="theme.logoTongue"
          label="Tongue out"
          hint="The same grin, with the tongue hanging out"
          @update:model-value="theme.setLogoTongue"
        />
      </div>
    </div>
  </section>

  <!-- Colour and shape -->
  <section class="px-4 py-3 card flex flex-col gap-3" aria-labelledby="appearance-shape">
    <div class="flex gap-2 min-h-6 items-center">
      <span id="appearance-shape" class="text-[13px] text-fg font-medium flex-1">Colour and shape</span>
      <UiButton v-if="changed" variant="ghost" size="xs" icon="i-carbon-reset" @click="resetShape">
        Reset
      </UiButton>
    </div>

    <UiField label="Accent" hint="The colour of buttons, sliders and what is selected. Every theme has its own; pick another to use it in all of them." stacked>
      <div class="flex flex-wrap gap-2 items-center" role="radiogroup" aria-label="Accent colour">
        <!-- data-theme scopes the tokens to this button, so it shows the
             theme's own accent while another colour is in use. -->
        <button
          v-tip="'Theme\'s own'"
          type="button"
          role="radio"
          aria-label="Theme's own"
          :aria-checked="!accent"
          :data-theme="theme.current"
          class="as-swatch focusable bg-transparent"
          :class="!accent ? 'is-on' : ''"
          @click="look.set({ accent: null })"
        >
          <span class="as-dot bg-[var(--accent)]">
            <span v-if="!accent" class="i-carbon-checkmark text-[12px] text-[var(--accent-contrast)]" />
          </span>
          <span class="text-[12px] pr-1" :class="!accent ? 'text-fg' : 'text-fg-muted'">Theme's own</span>
        </button>
        <button
          v-for="p in ACCENT_PRESETS"
          :key="p.id"
          v-tip="p.label"
          type="button"
          role="radio"
          :aria-label="p.label"
          :aria-checked="accent === p.value"
          class="as-swatch focusable"
          :class="accent === p.value ? 'is-on' : ''"
          @click="look.set({ accent: p.value })"
        >
          <span class="as-dot" :style="{ background: p.value }">
            <span v-if="accent === p.value" class="i-carbon-checkmark text-[12px] text-[var(--accent-contrast)]" />
          </span>
        </button>
        <label
          v-tip="'Your own colour'"
          class="as-swatch cursor-pointer relative"
          :class="customAccent ? 'is-on' : ''"
        >
          <span class="as-dot" :class="customAccent ? '' : 'as-any'" :style="customAccent ? { background: accent! } : undefined">
            <span class="text-[12px]" :class="customAccent ? 'i-carbon-checkmark text-[var(--accent-contrast)]' : 'i-carbon-add text-white'" />
          </span>
          <span class="text-[12px] pr-1" :class="customAccent ? 'text-fg num' : 'text-fg-muted'">{{ customAccent ? accent : 'Custom' }}</span>
          <input
            type="color"
            class="opacity-0 h-full w-full cursor-pointer inset-0 absolute"
            aria-label="Your own accent colour"
            :value="accent ?? '#d946ef'"
            @input="pickCustom"
          >
        </label>
      </div>
    </UiField>

    <div class="divider-y" />

    <UiField label="Corners" hint="How round panels, buttons and cards are.">
      <UiSegmented v-model="radius" :options="RADIUS_OPTIONS" size="xs" />
    </UiField>
  </section>

  <!-- Motion and effects -->
  <section class="px-4 py-3 card flex flex-col gap-3" aria-labelledby="appearance-motion">
    <span id="appearance-motion" class="text-[13px] text-fg font-medium">Motion and effects</span>

    <UiField label="Animation" :hint="MOTION_HINT[motion]">
      <UiSegmented v-model="motion" :options="MOTION_OPTIONS" size="xs" />
    </UiField>

    <template v-if="!isAndroidApp">
      <div class="divider-y" />
      <UiSwitch
        v-model="glass"
        label="Frosted glass"
        hint="Blurred panels over the video and behind dialogs. Switch it off if the picture stutters while one is open."
      />
    </template>

    <div class="divider-y" />
    <UiField
      label="Interface size"
      :hint="isAndroidApp
        ? 'Everything larger, easier to read and to tap. On a small screen, a larger size can switch to the phone layout.'
        : uiScale.supported
          ? `Everything larger, for a big screen far away. Auto picks for the screen: 100% where the system already scales it to about 1080p or 1440p, larger on a 4K screen at 100%. ${MOD_KEY} + = and ${MOD_KEY} + − change it too, ${MOD_KEY} + 0 goes back to Auto.`
          : `In a browser, use its own zoom: ${MOD_KEY} + = and ${MOD_KEY} + −, ${MOD_KEY} + 0 to go back. The desktop app has it here.`"
    >
      <UiSegmented v-if="uiScale.supported" v-model="uiScale.scale.value" :options="SCALE_OPTIONS" size="xs" />
    </UiField>

    <div class="divider-y" />
    <UiSwitch v-model="ui.navExpanded" label="Sidebar labels" hint="Show view names next to the icons in the left bar" />

    <template v-if="isAndroidApp">
      <div class="divider-y" />
      <UiSwitch
        v-model="hideSystemBars"
        label="Hide the status and navigation bars"
        hint="Use the whole screen. Swipe in from the edge to show them for a moment."
      />
    </template>
  </section>
</template>

<style scoped>
.as-swatch {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px;
  border: 0;
  border-radius: 9999px;
  box-shadow: inset 0 0 0 1px var(--border-strong);
  transition: box-shadow var(--dur-fast) var(--ease-out);
}
.as-swatch:hover {
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--text) 30%, transparent);
}
.as-swatch.is-on {
  box-shadow: inset 0 0 0 2px var(--accent);
}
.as-swatch:focus-within:has(input:focus-visible) {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
.as-dot {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border-radius: 9999px;
}
/* "Any colour": the wheel. */
.as-any {
  background: conic-gradient(#f43f5e, #f59e0b, #22c55e, #14b8a6, #3b82f6, #8b5cf6, #ec4899, #f43f5e);
}
</style>
