<script setup lang="ts">
import type { AllowedExpr } from '~/lib/kerfusLook'
import { computed } from 'vue'
import UiField from '~/components/ui/UiField.vue'
import UiSegmented from '~/components/ui/UiSegmented.vue'
import UiSelect from '~/components/ui/UiSelect.vue'
import UiSwitch from '~/components/ui/UiSwitch.vue'
import { faceScreenSettings } from '~/composables/useFaceScreen'
import { ALLOWED_EXPRS, EXPR_NAME, normaliseAllowed } from '~/lib/kerfusLook'

/**
 * What Kerfus feels: which expressions he may show, how readily they change,
 * and what he does at an edge and a finish. Used in the Face panel and in the
 * floating window's own popover (the Android app has no Face panel).
 *
 * All of it acts before a frame is built (useFaceLink), so the CYD board
 * follows too, apart from the two reactions as their hints say.
 */
const cfg = faceScreenSettings()
const mood = computed(() => cfg.value.mood)

/** The one ladder expression left on cannot be switched off: he has to wear something. */
const lastOne = computed(() => {
  const ladder = mood.value.allowed.filter(e => e !== 'sleepy')
  return ladder.length === 1 ? ladder[0] : null
})

function allow(e: AllowedExpr, on: boolean) {
  const next = on ? [...mood.value.allowed, e] : mood.value.allowed.filter(x => x !== e)
  if (next.some(x => x !== 'sleepy'))
    cfg.value.mood.allowed = normaliseAllowed(next)
}

const LIVELY = [
  { value: 'steady' as const, label: 'Steady' },
  { value: 'normal' as const, label: 'Normal' },
  { value: 'lively' as const, label: 'Lively' },
]
const SLEEP = [
  { value: 20 as const, label: '20 s' },
  { value: 45 as const, label: '45 s' },
  { value: 120 as const, label: '2 min' },
  { value: 300 as const, label: '5 min' },
]
</script>

<template>
  <div class="flex flex-col gap-3">
    <p class="hint">
      What he feels. The CYD shows the same.
    </p>

    <div class="flex flex-col gap-2">
      <span class="eyebrow">Expressions he shows</span>
      <div class="gap-x-5 gap-y-2 grid grid-cols-2">
        <UiSwitch
          v-for="e in ALLOWED_EXPRS"
          :key="e"
          size="sm"
          :label="EXPR_NAME[e]"
          :model-value="mood.allowed.includes(e)"
          :disabled="lastOne === e"
          @update:model-value="allow(e, $event)"
        />
      </div>
      <p class="hint">
        {{ lastOne ? `${EXPR_NAME[lastOne]} only. One always stays on, and panic always shows.` : 'Panic always shows.' }}
      </p>
    </div>

    <UiField label="How lively" hint="How readily his mood changes" stacked>
      <UiSegmented v-model="cfg.mood.lively" :options="LIVELY" block />
    </UiField>

    <UiField v-if="mood.allowed.includes('sleepy')" label="Falls asleep after" hint="With nothing going on">
      <UiSelect v-model="cfg.mood.sleepAfterSec" :options="SLEEP" />
    </UiField>

    <UiSwitch
      v-model="cfg.mood.onEdge"
      size="sm"
      label="React to an edge"
      hint="Sad eyes while an edge holds. The CYD hears about edges from the remote, so it still shows them"
    />
    <UiSwitch v-model="cfg.mood.onFinish" size="sm" label="React to a finish" hint="Hearts for a few seconds" />
    <UiSwitch
      v-if="mood.onFinish"
      v-model="cfg.mood.finishOnBoard"
      size="sm"
      label="On the CYD too"
      hint="It gets the flustered face for those seconds"
    />
  </div>
</template>
