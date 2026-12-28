<script setup lang="ts">
/** On/off toggle with an optional label and hint, laid out as a settings row. */
withDefaults(defineProps<{
  label?: string
  /** Its name for screen readers, where the label stands elsewhere. */
  ariaLabel?: string
  hint?: string
  disabled?: boolean
  size?: 'sm' | 'md'
  tone?: 'accent' | 'info' | 'ok' | 'warn' | 'danger'
}>(), { size: 'md', tone: 'accent' })

const model = defineModel<boolean>({ default: false })

const TONE = { accent: 'var(--accent)', info: 'var(--info)', ok: 'var(--ok)', warn: 'var(--warn)', danger: 'var(--danger)' }
</script>

<template>
  <label
    class="flex gap-3 select-none items-center"
    :class="[label || $slots.default ? 'justify-between w-full' : 'inline-flex', disabled ? 'opacity-45 pointer-events-none' : 'cursor-pointer']"
  >
    <span v-if="label || hint || $slots.default" class="flex flex-col gap-0.5 min-w-0">
      <span v-if="label" class="text-[13px] text-fg">{{ label }}</span>
      <span v-if="hint" class="hint">{{ hint }}</span>
      <slot />
    </span>
    <button
      type="button"
      role="switch"
      :aria-checked="model"
      :aria-label="ariaLabel ?? label"
      :disabled="disabled"
      class="ui-switch focusable rounded-full shrink-0 transition-colors relative duration-200"
      :class="[size === 'sm' ? 'h-4 w-7' : 'h-5 w-9', model ? 'is-on' : '', tone === 'accent' ? 'is-accent' : '']"
      :style="{ '--tone': TONE[tone] }"
      @click.prevent="model = !model"
    >
      <span
        class="ui-switch-knob rounded-full shadow-sm transition-transform ease-[var(--ease-spring)] left-0.5 top-0.5 absolute duration-250"
        :class="[
          size === 'sm' ? 'h-3 w-3' : 'h-4 w-4',
          model ? (size === 'sm' ? 'translate-x-3' : 'translate-x-4') : 'translate-x-0',
        ]"
      />
    </button>
  </label>
</template>

<style scoped>
/* Off: the track alone barely differs from a card, so it gets an edge, and a
   knob in the muted text colour. */
.ui-switch {
  background: var(--bg-600);
  box-shadow: inset 0 0 0 1px var(--border-strong);
}
.ui-switch-knob {
  background: var(--text-muted);
}
.ui-switch.is-on {
  background: var(--tone);
  box-shadow: none;
}
/* On: the knob in whatever reads on the track. For the status tones that is
   black or white by how light the theme's colour is. */
.ui-switch.is-on .ui-switch-knob {
  background: #fff;
  background: lch(from var(--tone) calc((58 - l) * 1000) 0 0);
}
.ui-switch.is-on.is-accent .ui-switch-knob {
  background: var(--accent-contrast);
}
</style>
