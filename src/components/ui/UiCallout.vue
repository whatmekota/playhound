<script setup lang="ts">
/**
 * A note inside a panel or a settings card: something to know (info), that
 * went well (ok), to watch (warn) or that is wrong (danger). The `action`
 * slot holds one button on the right.
 */
withDefaults(defineProps<{
  tone?: 'info' | 'ok' | 'warn' | 'danger'
  /** UnoCSS icon class; defaults by tone. */
  icon?: string
  title?: string
}>(), { tone: 'info' })

const ICON = {
  info: 'i-carbon-information',
  ok: 'i-carbon-checkmark-outline',
  warn: 'i-carbon-warning',
  danger: 'i-carbon-warning-alt',
}
const BOX = {
  info: 'bg-info/9 border-info/22',
  ok: 'bg-ok/9 border-ok/22',
  warn: 'bg-warn/9 border-warn/22',
  danger: 'bg-danger/9 border-danger/22',
}
const TONE = { info: 'text-info', ok: 'text-ok', warn: 'text-warn', danger: 'text-danger' }
</script>

<template>
  <div
    class="px-3 py-2.5 border rounded-[var(--radius-md)] flex gap-2.5 min-w-0 items-start"
    :class="BOX[tone]"
    :role="tone === 'danger' || tone === 'warn' ? 'alert' : 'note'"
  >
    <span :class="[icon ?? ICON[tone], TONE[tone]]" class="text-[16px] mt-px shrink-0" />
    <div class="flex flex-1 flex-col gap-0.5 min-w-0">
      <p v-if="title" class="text-[13px] text-fg font-medium">
        {{ title }}
      </p>
      <div v-if="$slots.default" class="text-[12.5px] text-fg-muted leading-snug">
        <slot />
      </div>
    </div>
    <div v-if="$slots.action" class="flex shrink-0 gap-1.5 items-center self-center">
      <slot name="action" />
    </div>
  </div>
</template>
