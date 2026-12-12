<script setup lang="ts">
import UiSwitch from '~/components/ui/UiSwitch.vue'
import { useThanksNudgesOn } from '~/composables/useThanksNudges'

/**
 * Settings → Network: the Say thanks suggestions on Stats and in the player,
 * on or off, and what a like from a video does. lib/thanksNudges says when
 * one shows.
 */
const on = useThanksNudgesOn()
</script>

<template>
  <div class="p-4 card flex flex-col gap-3">
    <div class="flex flex-col gap-1">
      <span class="text-[13px] text-fg font-medium">Say thanks</span>
      <span class="hint">
        A video whose source link is an EroScripts thread gets a Like and a Say thanks button, in its info and in the
        Scripts panel. The like goes from your own forum account, signed in here, and only when you click it. Say
        thanks opens the thread at its end, where you reply yourself.
      </span>
    </div>
    <UiSwitch
      v-model="on"
      label="Suggest thanking scripters"
      hint="Now and then Stats, or the player once a video has ended, points at a script you watch a lot and offers its thread. One at a time, each one only once, never while something plays."
      data-testid="thanks-nudges-on"
    />
  </div>
</template>
