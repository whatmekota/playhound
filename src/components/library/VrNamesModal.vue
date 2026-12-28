<script setup lang="ts">
import type { VrNameItem } from '~/stores/vrNames'
import { computed } from 'vue'
import UiButton from '~/components/ui/UiButton.vue'
import UiEmpty from '~/components/ui/UiEmpty.vue'
import UiModal from '~/components/ui/UiModal.vue'
import UiProgress from '~/components/ui/UiProgress.vue'
import { plural } from '~/lib/entryInfo'
import { stemOf } from '~/lib/renamePlan'
import { useVrNamesStore } from '~/stores/vrNames'

/**
 * Library → Name VR videos for DeoVR… (stores/vrNames): the VR videos whose
 * names a headset player can't read, the tag each would get and why, ticked
 * to be renamed with their scripts and subtitles.
 */
const vr = useVrNamesStore()

const open = computed({
  get: () => vr.open,
  set: (v) => {
    if (!v)
      vr.close()
  },
})

const subtitle = computed(() => {
  if (vr.scanning)
    return `Looking at ${vr.looked.toLocaleString()} of ${vr.total.toLocaleString()} videos`
  return 'DeoVR and other headset players tell a VR video from a tag in its name, such as _180_LR. Without one it plays flat there.'
})

const allPicked = computed(() => vr.items.length > 0 && vr.items.every(i => i.pick || i.state === 'done'))

function toggleAll() {
  const on = !allPicked.value
  for (const i of vr.items) {
    if (i.state !== 'done')
      i.pick = on
  }
}

const ICON: Record<VrNameItem['state'], string> = {
  waiting: '',
  renaming: 'i-carbon-renew text-accent animate-spin',
  done: 'i-carbon-checkmark-filled text-ok',
  failed: 'i-carbon-warning-filled text-danger',
}
</script>

<template>
  <UiModal v-model:open="open" title="Name VR videos for DeoVR" :subtitle="subtitle" icon="i-carbon-3d-cursor" width="640px" :persistent="vr.renaming" data-testid="vr-names">
    <div class="flex flex-col gap-3">
      <UiProgress v-if="vr.scanning" :value="vr.total ? vr.looked / vr.total : 0" />
      <UiEmpty
        v-if="!vr.scanning && !vr.items.length"
        icon="i-carbon-checkmark-outline"
        title="Every VR video has a name players can read"
        description="Videos with a tag such as _180_LR, _3dh or _MKX200 already show in VR. A video whose frame isn't VR-shaped is left out, unless its VR view is on in playhound."
        size="sm"
      />
      <template v-else-if="vr.items.length">
        <button
          type="button"
          role="checkbox"
          :aria-checked="allPicked"
          class="px-1 text-left focusable rounded-[var(--radius-sm)] flex gap-2.5 h-7 items-center self-start"
          :disabled="vr.renaming"
          @click="toggleAll"
        >
          <span class="tick rounded center shrink-0 h-4 w-4" :class="allPicked ? 'is-on' : ''">
            <span v-if="allPicked" class="i-carbon-checkmark text-[11px]" />
          </span>
          <span class="text-[12.5px] text-fg-muted">{{ plural(vr.items.length, 'video') }}</span>
        </button>
        <ul class="flex flex-col gap-1 max-h-[380px] overflow-y-auto" data-testid="vr-names-list">
          <li v-for="it in vr.items" :key="it.name" class="flex gap-2.5 min-w-0 items-start">
            <button
              type="button"
              role="checkbox"
              :aria-checked="it.pick"
              :aria-label="it.name"
              class="mt-0.5 focusable rounded-[var(--radius-sm)] shrink-0"
              :disabled="vr.renaming || it.state === 'done'"
              @click="it.pick = !it.pick"
            >
              <span class="tick rounded center h-4 w-4" :class="it.pick || it.state === 'done' ? 'is-on' : ''">
                <span v-if="it.pick || it.state === 'done'" class="i-carbon-checkmark text-[11px]" />
              </span>
            </button>
            <div class="flex flex-1 flex-col min-w-0">
              <span class="text-[12.5px] text-fg truncate" :title="it.to">
                {{ stemOf(it.name) }}<span class="text-accent font-medium">{{ it.tag }}</span>{{ it.name.slice(stemOf(it.name).length) }}
              </span>
              <span class="text-[11.5px] truncate" :class="it.state === 'failed' ? 'text-danger' : 'text-fg-faint'">
                {{ it.state === 'failed' ? it.error : it.why }}
              </span>
            </div>
            <span v-if="ICON[it.state]" :class="ICON[it.state]" class="mt-0.5 shrink-0" />
          </li>
        </ul>
        <p class="text-[11.5px] text-fg-faint">
          Each video's scripts and subtitles are renamed with it, and what playhound keeps for it (stars, tags, stats, playlists) goes along.
        </p>
      </template>
    </div>
    <template #footer>
      <UiButton variant="ghost" :disabled="vr.renaming" @click="open = false">
        {{ vr.doneCount ? 'Done' : 'Cancel' }}
      </UiButton>
      <UiButton
        variant="primary"
        icon="i-carbon-edit"
        :loading="vr.renaming"
        :disabled="vr.scanning || !vr.picked.length"
        data-testid="vr-names-apply"
        @click="vr.apply()"
      >
        Rename {{ plural(vr.picked.length, 'video') }}
      </UiButton>
    </template>
  </UiModal>
</template>

<style scoped>
.tick {
  box-shadow: inset 0 0 0 1.5px var(--border-strong);
}
.tick.is-on {
  background: var(--accent);
  color: var(--accent-contrast);
  box-shadow: none;
}
</style>
