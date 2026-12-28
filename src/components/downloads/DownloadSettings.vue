<script setup lang="ts">
import type { RouteMode } from '~/lib/downloadRoutes'
import { computed, onMounted } from 'vue'
import UiSegmented from '~/components/ui/UiSegmented.vue'
import UiSelect from '~/components/ui/UiSelect.vue'
import UiSwitch from '~/components/ui/UiSwitch.vue'
import { downloadPrefs, MAX_ACTIVE, MAX_THREADS, setDownloadPrefs } from '~/composables/useDownloadPrefs'
import { downloadRoutes, loadDownloadRoutes } from '~/composables/usePostDownload'
import { formatSpeed } from '~/lib/downloadJobs'
import { pickedRoute, routeChoices } from '~/lib/downloadRoutes'

/**
 * How downloads go, as one column: the Downloads page's sidebar on a
 * computer, the panel its Settings button opens on a phone.
 *
 * Connections per download and the size of the pieces they fetch; how many
 * videos at the same time and the speed limit for all of them; the route
 * their connections take; and what happens when a file finishes (the check,
 * and naming VR videos for headset players).
 */

const KB = 1024
const MB = 1024 * KB
const GB = 1024 * MB

const threads = computed({
  get: () => downloadPrefs.value.threads,
  set: (v: number) => setDownloadPrefs({ threads: v }),
})
const maxActive = computed({
  get: () => downloadPrefs.value.maxActive,
  set: (v: number) => setDownloadPrefs({ maxActive: v }),
})
const route = computed({
  get: () => downloadPrefs.value.route,
  set: (v: RouteMode) => setDownloadPrefs({ route: v }),
})
const speedLimit = computed({
  get: () => downloadPrefs.value.speedLimit,
  set: (v: number) => setDownloadPrefs({ speedLimit: v }),
})
const chunkSize = computed({
  get: () => downloadPrefs.value.chunkSize,
  set: (v: number) => setDownloadPrefs({ chunkSize: v }),
})
const verify = computed({
  get: () => downloadPrefs.value.verify,
  set: (v: boolean) => setDownloadPrefs({ verify: v }),
})
const vrNames = computed({
  get: () => downloadPrefs.value.vrNames,
  set: (v: boolean) => setDownloadPrefs({ vrNames: v }),
})

const LIMITS = [0, 256 * KB, 512 * KB, MB, 2 * MB, 5 * MB, 10 * MB, 25 * MB, 50 * MB]
const limitOptions = computed(() => {
  const values = LIMITS.includes(speedLimit.value) ? LIMITS : [...LIMITS, speedLimit.value].sort((a, b) => a - b)
  return values.map(v => ({ value: v, label: v ? formatSpeed(v) : 'No limit' }))
})
const CHUNKS = [64 * MB, 128 * MB, 250 * MB, 500 * MB, GB, 2 * GB, 5 * GB]
const chunkOptions = computed(() => {
  const values = CHUNKS.includes(chunkSize.value) ? CHUNKS : [...CHUNKS, chunkSize.value].sort((a, b) => a - b)
  return values.map(v => ({ value: v, label: v >= GB ? `${+(v / GB).toFixed(1)} GB` : `${Math.round(v / MB)} MB` }))
})
const threadOptions = Array.from({ length: MAX_THREADS }, (_, i) => ({ value: i + 1, label: String(i + 1) }))
const activeOptions = Array.from({ length: MAX_ACTIVE }, (_, i) => ({ value: i + 1, label: String(i + 1) }))
// The routes Settings → Network has on now: Direct and each proxy profile.
onMounted(() => {
  void loadDownloadRoutes()
})
const routeOptions = computed(() => routeChoices(downloadRoutes.value, route.value))
/** With one route or none (no proxy profile on) there is nothing to choose. */
const routesToChoose = computed(() => downloadRoutes.value.length > 1)
const routeHint = computed(() => {
  if (route.value === 'all')
    return 'The connections are spread over Direct and every proxy, so their speeds add up. One that fails twice in a row is left out.'
  if (pickedRoute(route.value))
    return 'Every connection goes this way and stays on it, even when it fails. A download can have a route of its own, on its card.'
  return 'When a download starts, every route is asked for the same few MB of it at once, and the fastest carries all the connections. It stays on that route for the whole download, and moves only if the route stops working. A download can have a route of its own, on its card.'
})
</script>

<template>
  <div class="flex flex-col gap-5" aria-label="How downloads go" data-testid="downloads-settings">
    <section class="flex flex-col gap-3">
      <h3 class="eyebrow">
        Connections
      </h3>
      <div class="flex flex-col gap-1.5">
        <span class="text-[12.5px] text-fg font-medium">Per download</span>
        <UiSegmented v-model="threads" :options="threadOptions" size="xs" block />
        <span class="hint">Each download keeps this many connections to the host for itself, and fetches piece after piece over them, for hosts that allow it.</span>
      </div>
      <div class="flex flex-col gap-1.5">
        <span class="text-[12.5px] text-fg font-medium">Chunk size</span>
        <UiSelect v-model="chunkSize" :options="chunkOptions" size="sm" data-testid="downloads-chunk" />
        <span class="hint">Each connection fetches pieces this big, or smaller so every connection has one. Fewer, longer requests, which some hosts prefer.</span>
      </div>
    </section>

    <section class="pt-4 border-t border-edge flex flex-col gap-3">
      <h3 class="eyebrow">
        Queue
      </h3>
      <div class="flex flex-col gap-1.5">
        <span class="text-[12.5px] text-fg font-medium">At the same time</span>
        <UiSegmented v-model="maxActive" :options="activeOptions" size="xs" block />
        <span class="hint">Videos downloading at once. The others wait their turn.</span>
      </div>
      <div class="flex flex-col gap-1.5">
        <span class="text-[12.5px] text-fg font-medium">Speed limit</span>
        <UiSelect v-model="speedLimit" :options="limitOptions" size="sm" />
        <span class="hint">For all downloads together, so streaming and the forum keep some room.</span>
      </div>
    </section>

    <section class="pt-4 border-t border-edge flex flex-col gap-3">
      <h3 class="eyebrow">
        Route
      </h3>
      <div v-if="routesToChoose" class="flex flex-col gap-1.5">
        <UiSelect v-model="route" :options="routeOptions" size="sm" data-testid="downloads-route" />
        <span class="hint">{{ routeHint }}</span>
      </div>
      <span v-else class="hint" data-testid="downloads-route-none">Downloads go the way Settings → Network says. Add a proxy profile there to choose between routes here.</span>
    </section>

    <section class="pt-4 border-t border-edge flex flex-col gap-3">
      <h3 class="eyebrow">
        When a file finishes
      </h3>
      <UiSwitch
        v-model="verify"
        label="Check each file"
        hint="Before it gets its name: spots re-read from the source, the host's checksum when it gives one (the whole file is read again for that), and a look inside the video. Off, only that every byte arrived is checked, so a finished file gets its name at once."
        data-testid="downloads-verify"
      />
      <UiSwitch
        v-model="vrNames"
        label="Name VR videos for DeoVR"
        hint="A VR video whose name says nothing of it gets the tag headset players read, such as _180_LR, and its scripts are renamed with it. Without one, DeoVR plays it flat. Library → Name VR videos for DeoVR… does the same for videos you already have."
        data-testid="downloads-vrnames"
      />
    </section>
  </div>
</template>
