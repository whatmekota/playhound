<script setup lang="ts">
import { FORUM_WRITE_GAP_MS } from '~/lib/eroscripts'

/**
 * What playhound may write to the EroScripts forum, and how fast. Shown, not
 * editable: the budget is one constant in lib/eroscripts, so it cannot be
 * loosened from a setting. Settings → Network.
 */
const gap = `${FORUM_WRITE_GAP_MS / 1000} s`
</script>

<template>
  <div class="p-4 card flex flex-col gap-3">
    <div class="flex flex-col gap-1">
      <span class="text-[13px] text-fg font-medium">Forum writes</span>
      <span class="hint">
        Likes and forum bookmarks are the only things playhound ever writes to EroScripts, from your own account,
        signed in here. Each click makes one write, after fetching a fresh token, and nothing is sent by itself or
        in bulk. This limit is fixed.
      </span>
    </div>
    <div class="flex items-center justify-between">
      <span class="text-[12.5px] text-fg-muted">Least time between two writes</span>
      <span class="text-[13px] text-fg font-medium font-mono" data-testid="forum-write-gap">{{ gap }}</span>
    </div>
    <p class="text-[12px] text-fg-faint flex gap-1.5 items-start">
      <span class="i-carbon-information text-[14px] mt-px shrink-0" />
      A click inside that gap is refused with "Slow down a little". If the forum answers 429 (too many requests),
      playhound pauses all writes for as long as the forum says, then you can try again.
    </p>
  </div>
</template>
