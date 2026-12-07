<script setup lang="ts">
import type { PluginBlock } from '~/stores/motionStore'
import { computed, ref, shallowRef, watch } from 'vue'
import UiButton from '~/components/ui/UiButton.vue'
import UiModal from '~/components/ui/UiModal.vue'
import { useMotionStore } from '~/stores/motionStore'
import { usePluginStore } from '~/stores/pluginStore'
import { useSafetyStore } from '~/stores/safetyStore'

// A plugin the user just clicked or keyed something in was refused the device:
// say so there and then, with the way to allow it (the Motion panel's Allow).
const motion = useMotionStore()
const pluginStore = usePluginStore()
const safety = useSafetyStore()

/** Kept after closing, so the words don't change while it fades out. */
const shown = shallowRef<{ name: string, why: PluginBlock }>({ name: '', why: 'stop' })
watch(() => motion.asking, (ask) => {
  if (ask)
    shown.value = { name: pluginStore.plugins.find(p => p.manifest.id === ask.id)?.manifest.name ?? ask.id, why: ask.why }
}, { immediate: true, flush: 'sync' })

const reason = computed(() => ({
  stop: 'Motion was stopped, and plugins stay stopped until you allow them.',
  lock: 'The app lock stopped a plugin while it was in control of your device, and plugins stay stopped until you allow them.',
  stopped: `You stopped ${shown.value.name}, and it stays stopped until you allow it.`,
})[shown.value.why])

const open = computed({ get: () => !!motion.asking, set: v => v || motion.closeAsk() })

// Panic, or the block lifted or changed elsewhere (Start, Allow in the Motion
// panel): there is nothing left to ask.
watch(() => !!motion.asking && (safety.panicked || motion.blockOf(motion.asking.id) !== motion.asking.why), (stale) => {
  if (stale)
    motion.closeAsk()
}, { flush: 'sync' })

function allow() {
  const ask = motion.asking
  if (!ask || safety.panicked)
    return
  motion.closeAsk()
  if (ask.why === 'stopped')
    motion.allowPlugin(ask.id)
  else
    motion.allowPlugins()
}

// Focus goes to Not now once the click or key that opened this is over: moved
// there during a key press, that same Enter would press it.
const notNow = ref<InstanceType<typeof UiButton>>()
watch(open, on => on && setTimeout(() => notNow.value?.$el.focus()))

/** Space and Enter belong to the buttons here, not to the app's shortcuts; panic's keys go through. */
function keepKeys(e: KeyboardEvent) {
  if (e.key !== 'Escape' && e.code !== 'Backquote')
    e.stopPropagation()
}
</script>

<template>
  <UiModal v-model:open="open" pass-escape icon="i-carbon-plug" width="420px" :title="`${shown.name} can't move your device`">
    <div class="text-[13px] text-fg-muted flex flex-col gap-1.5">
      <p class="text-fg">
        {{ reason }}
      </p>
      <p>Allow lets {{ shown.why === 'stopped' ? shown.name : 'plugins' }} move your device again. Nothing moves until {{ shown.name }} asks.</p>
    </div>
    <template #footer>
      <div class="flex gap-2" @keydown="keepKeys">
        <UiButton ref="notNow" variant="ghost" @click="motion.closeAsk()">
          Not now
        </UiButton>
        <UiButton variant="primary" @click="allow">
          Allow
        </UiButton>
      </div>
    </template>
  </UiModal>
</template>
