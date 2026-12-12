<script setup lang="ts">
import type { MenuItem } from '~/components/ui/menu'
import type { ThreadRef } from '~/lib/threadThanks'
import { computed, onMounted, ref, watch } from 'vue'
import { filterLibraryByCreator } from '~/components/library/useLibraryTags'
import UiButton from '~/components/ui/UiButton.vue'
import UiMenu from '~/components/ui/UiMenu.vue'
import UiPopover from '~/components/ui/UiPopover.vue'
import { openCreatorInEroScripts } from '~/composables/useEroScriptsLink'
import { esApp, FORUM_BASE, forumSessionReady, forumSignedIn, signInToForum } from '~/composables/useForumSession'
import { likeThread, loadThread, sayThanks, threadInfo, threadLike } from '~/composables/useThreadThanks'
import { toast } from '~/composables/useToast'
import { toggleBlocked } from '~/lib/likes'
import { profilePath } from '~/lib/threadThanks'
import { useUiStore } from '~/stores/uiStore'

/**
 * Like a video's thread, open it to say thanks, and the creator's other
 * scripts: the buttons a video's info, the Scripts panel and Stats share.
 * One click on Like is one like from the user's own forum account; nothing
 * here writes by itself. The thread is read (its like state) once it shows,
 * signed in.
 */
const props = withDefaults(defineProps<{
  /** The thread; null for a creator alone (More by only). */
  thread: ThreadRef | null
  /** Who made the script, as the video's info says. */
  creator?: string | null
  /** Their videos in the library, for "In your library". */
  libraryCount?: number
  size?: 'xs' | 'sm'
  /** Offer More by. */
  more?: boolean
}>(), { creator: null, libraryCount: 0, size: 'xs', more: true })

const emit = defineEmits<{ acted: [what: 'like' | 'thanks' | 'more'] }>()

const ui = useUiStore()

const state = computed(() => (props.thread ? threadInfo(props.thread) ?? null : null))
const like = computed(() => (props.thread ? threadLike(props.thread) : undefined))
const busy = ref(false)

function load() {
  if (props.thread && forumSignedIn.value)
    void loadThread(props.thread)
}
onMounted(() => void forumSessionReady().then(load))
watch(() => [props.thread?.id, forumSignedIn.value], load)

const likeLabel = computed(() => {
  const s = like.value
  const word = s?.liked ? 'Liked' : 'Like'
  return s && s.count ? `${word} · ${s.count}` : word
})

/** Why a click would not go through, as the button's tip says it; null when it would. */
const likeTip = computed(() => {
  if (!forumSignedIn.value)
    return 'Sign in to EroScripts to like it from here'
  const s = like.value
  if (s)
    return toggleBlocked(s) ?? (s.liked ? 'Liked · click to take it back' : 'Like the thread on EroScripts, as you')
  if (state.value?.status === 'failed')
    return `${state.value.error}. Click to try again`
  return 'Like the thread on EroScripts, as you'
})
/** Own post, or a like the forum no longer lets go: a click only says why (a disabled button would hide the tip). */
const likeBlocked = computed(() => !!like.value && !!toggleBlocked(like.value))

async function onLike() {
  const t = props.thread
  if (!t || busy.value)
    return
  busy.value = true
  try {
    const r = await likeThread(t)
    if (r.ok) {
      emit('acted', 'like')
      toast.success(r.liked ? 'Liked on EroScripts' : 'Like taken back', { icon: 'i-carbon-favorite', key: 'es-like', detail: state.value?.title ?? undefined })
    }
    else if (r.signIn) {
      toast.warn(r.message, {
        icon: 'i-carbon-favorite',
        key: 'es-like',
        duration: 6000,
        action: esApp
          ? { label: 'Sign in', run: () => void signInToForum() }
          : { label: 'Open EroScripts', run: () => ui.openView('eroscripts') },
      })
    }
    else {
      toast.warn(r.message, { icon: 'i-carbon-favorite', key: 'es-like', duration: 5000 })
    }
  }
  finally {
    busy.value = false
  }
}

const thanksTip = esApp?.open
  ? 'Opens the thread at its end, in a window signed in as you: reply there'
  : 'Opens the thread at its end on EroScripts: reply there'

async function onThanks() {
  if (!props.thread)
    return
  emit('acted', 'thanks')
  await sayThanks(props.thread)
}

/** The forum's name for the creator once the thread says, else the video's info. */
const forumName = computed(() => state.value?.starter || props.creator || '')

const moreItems = computed<MenuItem[]>(() => {
  const items: MenuItem[] = []
  const who = forumName.value
  if (who) {
    items.push({
      label: 'Their scripts on EroScripts',
      icon: 'i-carbon-forum',
      run: () => {
        emit('acted', 'more')
        if (!openCreatorInEroScripts(who))
          window.open(`${FORUM_BASE}${profilePath(who)}`, '_blank', 'noopener')
      },
    })
  }
  if (props.creator && props.libraryCount > 1) {
    items.push({
      label: `In your library (${props.libraryCount})`,
      icon: 'i-carbon-video',
      run: () => {
        emit('acted', 'more')
        filterLibraryByCreator(props.creator!)
      },
    })
  }
  return items
})
</script>

<template>
  <div class="flex flex-wrap gap-1.5 items-center">
    <UiButton
      v-if="thread"
      v-tip="likeTip"
      :size="size"
      :icon="like?.liked ? 'i-carbon-favorite-filled' : 'i-carbon-favorite'"
      :loading="busy || state?.status === 'loading'"
      :active="like?.liked"
      :aria-pressed="!!like?.liked"
      :aria-disabled="likeBlocked"
      :class="likeBlocked ? 'opacity-60' : ''"
      data-testid="thanks-like"
      @click="onLike"
    >
      {{ likeLabel }}
    </UiButton>
    <UiButton v-if="thread" v-tip="thanksTip" :size="size" variant="ghost" icon="i-carbon-chat" data-testid="thanks-say" @click="onThanks">
      Say thanks
    </UiButton>
    <UiPopover v-if="more && moreItems.length" placement="bottom" align="start" flush>
      <template #trigger="{ toggle, open }">
        <UiButton :size="size" variant="ghost" icon="i-carbon-user" icon-right="i-carbon-chevron-down" :active="open" data-testid="thanks-more" @click="toggle">
          More by {{ forumName || creator }}
        </UiButton>
      </template>
      <template #default="{ close }">
        <div class="p-1">
          <UiMenu :items="moreItems" @done="close" />
        </div>
      </template>
    </UiPopover>
  </div>
</template>
