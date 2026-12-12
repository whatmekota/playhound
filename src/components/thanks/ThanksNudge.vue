<script setup lang="ts">
import type { Nudge } from '~/lib/thanksNudges'
import { computed, onDeactivated, ref } from 'vue'
import { filterLibraryByCreator } from '~/components/library/useLibraryTags'
import UiButton from '~/components/ui/UiButton.vue'
import UiIconButton from '~/components/ui/UiIconButton.vue'
import { openCreatorInEroScripts } from '~/composables/useEroScriptsLink'
import { FORUM_BASE } from '~/composables/useForumSession'
import { useThanksNudges } from '~/composables/useThanksNudges'
import { profilePath } from '~/lib/threadThanks'
import ThanksButtons from './ThanksButtons.vue'

/**
 * Stats' Say thanks suggestion (lib/thanksNudges): one at a time, put away
 * with ×, never shown twice. Acting on it counts as putting it away, but it
 * stays on screen for this visit, so a like can be followed by a reply.
 */
const nudges = useThanksNudges()

/** The one acted on during this visit, kept until × or leaving Stats. */
const acted = ref<Nudge | null>(null)
const shown = computed(() => acted.value ?? nudges.next.value)

function onActed() {
  const n = shown.value
  if (!n || acted.value)
    return
  acted.value = n
  nudges.done(n.id)
}

function close() {
  const n = shown.value
  acted.value = null
  if (n)
    nudges.done(n.id)
}
onDeactivated(() => (acted.value = null))

const ICON: Record<Nudge['kind'], string> = {
  'most-watched': 'i-carbon-favorite',
  'edge-record': 'i-carbon-temperature-hot',
  'favourite-creator': 'i-carbon-user-favorite',
  'after-video': 'i-carbon-favorite',
}

function theirScripts(name: string) {
  onActed()
  if (!openCreatorInEroScripts(name))
    window.open(`${FORUM_BASE}${profilePath(name)}`, '_blank', 'noopener')
}
function inLibrary(name: string) {
  onActed()
  filterLibraryByCreator(name)
}
</script>

<template>
  <Transition name="t-fade">
    <section v-if="shown" class="p-4 card flex flex-col gap-2.5" aria-labelledby="thanks-nudge-title" data-testid="thanks-nudge">
      <header class="flex gap-2.5 items-center">
        <span class="text-[15px] text-accent-300 rounded-[var(--radius-sm)] bg-accent-soft center shrink-0 h-7 w-7">
          <span :class="ICON[shown.kind]" />
        </span>
        <div class="flex flex-1 flex-col min-w-0">
          <span class="eyebrow">Say thanks</span>
          <h3 id="thanks-nudge-title" class="text-[13px] text-fg font-semibold truncate">
            {{ shown.title }}
          </h3>
        </div>
        <UiIconButton icon="i-carbon-close" label="Put away: it won’t show again" size="sm" data-testid="thanks-nudge-close" @click="close" />
      </header>
      <p class="text-[13px] text-fg leading-relaxed">
        {{ shown.text }}
      </p>
      <p class="text-[12.5px] text-fg-muted leading-relaxed -mt-1">
        {{ shown.more }}
      </p>
      <ThanksButtons
        v-if="shown.video?.thread"
        :thread="shown.video.thread"
        :creator="shown.creator"
        :library-count="shown.libraryCount"
        size="sm"
        @acted="onActed"
      />
      <div v-else-if="shown.creator" class="flex flex-wrap gap-1.5 items-center">
        <UiButton size="sm" icon="i-carbon-forum" @click="theirScripts(shown.creator)">
          Their scripts on EroScripts
        </UiButton>
        <UiButton v-if="shown.libraryCount > 1" size="sm" variant="ghost" icon="i-carbon-video" @click="inLibrary(shown.creator)">
          In your library ({{ shown.libraryCount }})
        </UiButton>
      </div>
      <p class="hint">
        A like goes from your own forum account, only when you click it. Turn these suggestions off in Settings → Network.
      </p>
    </section>
  </Transition>
</template>
