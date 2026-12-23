<script setup lang="ts">
/** The marks a topic carries in a list: Updated, Hidden, New, Forum, In library and Downloaded. Draws nothing when it has none. */
defineProps<{
  isNew: boolean
  /** Why the topic counts as updated since it was opened, or null. */
  updated: string | null
  hidden: boolean
  /** The topic is saved here or bookmarked on the forum, which is why a hidden one is still listed. */
  saved: boolean
  forum: boolean
  downloaded: boolean
  /** A video of the open library came from this topic. The stronger fact: Downloaded is then left out. */
  inLibrary?: boolean
  /** Solid fills, for badges over a cover. */
  solid?: boolean
}>()
</script>

<template>
  <div v-if="isNew || updated || hidden || forum || downloaded || inLibrary" class="flex flex-wrap gap-1 items-center">
    <UiBadge v-if="updated" v-tip="`Updated since you opened it: ${updated}`" tone="accent" size="xs" :solid="solid">
      Updated
    </UiBadge>
    <UiBadge v-if="hidden" v-tip="saved ? 'Hidden, but saved' : 'Hidden'" size="xs" :solid="solid" icon="i-carbon-view-off">
      Hidden
    </UiBadge>
    <UiBadge v-if="isNew" v-tip="'Posted since you last opened EroScripts'" tone="accent" size="xs" :solid="solid">
      New
    </UiBadge>
    <UiBadge v-if="forum" v-tip="'Bookmarked on the forum'" size="xs" :solid="solid" icon="i-carbon-bookmark-filled">
      Forum
    </UiBadge>
    <UiBadge v-if="inLibrary" v-tip="'In your library'" tone="ok" size="xs" :solid="solid" icon="i-carbon-video-chat">
      In library
    </UiBadge>
    <UiBadge v-else-if="downloaded" v-tip="'You downloaded this post'" size="xs" :solid="solid" icon="i-carbon-checkmark-filled">
      Downloaded
    </UiBadge>
  </div>
</template>
