// Sandboxed browser-only preload. No IPC, globals or Node APIs exposed.
const { contextBridge } = require('electron')

if (location.protocol === 'https:' && /(?:^|\.)(?:youtube|youtube-nocookie)\.com$/.test(location.hostname)) {
  contextBridge.executeInMainWorld({ func: filterPlayer })
  document.addEventListener('DOMContentLoaded', () => {
    const style = document.createElement('style')
    style.textContent = `ytd-ad-slot-renderer, ytd-in-feed-ad-layout-renderer, ytd-promoted-sparkles-web-renderer,
ytd-display-ad-renderer, ytd-promoted-video-renderer, ytd-banner-promo-renderer,
ytm-promoted-sparkles-web-renderer, #masthead-ad, #player-ads, .ytp-ad-overlay-container {
  display: none !important;
}
#movie_player.ad-showing .html5-video-container,
#movie_player.ad-showing .ytp-ad-player-overlay,
#movie_player.ad-showing .ytp-ad-action-interstitial,
#movie_player.ad-showing .ytp-ad-image-overlay {
  opacity: 0 !important;
  pointer-events: none !important;
}
#movie_player.ad-showing::before {
  content: "Skipping ad…";
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  background: #101015;
  color: #eee;
  pointer-events: none;
  z-index: 2;
}
`
    document.head?.append(style)
  }, { once: true })
}

// Leave the player responses and native JSON, fetch and XHR readers intact.
// Rewriting them can stop YouTube from buffering past the first minute.
// uBlock handles network filtering. Handle residual ads in the player UI.
function filterPlayer() {
  // An ad can already be queued when switching tracks. Watch only the player
  // class and media lifecycle, including consecutive ads on the same element.
  // Never click the advertiser overlay or change the user's volume or speed.
  let player
  let retry
  let lastSkip
  let clickedAt = -Infinity
  let mutedClip
  function restoreAudio() {
    if (mutedClip) {
      mutedClip.muted = false
      mutedClip = undefined
    }
  }
  const observer = new MutationObserver(checkBreak)
  function checkBreak() {
    clearTimeout(retry)
    if (!player?.isConnected || !player.classList.contains('ad-showing')) {
      restoreAudio()
      lastSkip = undefined
      return
    }
    retry = setTimeout(checkBreak, 250)
    const skip = player.querySelector('button.ytp-skip-ad-button, button.ytp-ad-skip-button-modern, button.ytp-ad-skip-button')
    if (skip && (skip !== lastSkip || performance.now() - clickedAt >= 240) && !skip.disabled && skip.getClientRects().length && getComputedStyle(skip).visibility === 'visible') {
      lastSkip = skip
      // YouTube can reuse the same button after the countdown unlocks.
      clickedAt = performance.now()
      skip.click()
      if (!skip.isConnected)
        return
      if (!player.classList.contains('ad-showing'))
        return restoreAudio()
    }

    // Only advance a separate ad clip. During a transition YouTube can
    // retain ad-showing briefly after the actual music has resumed.
    const video = player.querySelector('video.html5-main-video')
    if (mutedClip !== video)
      restoreAudio()
    if (!video || video.paused || video.seeking || video.ended || !Number.isFinite(video.duration) || video.duration <= 0)
      return
    const state = player.getAdState?.()
    const length = Number(player.getPlayerResponse?.()?.videoDetails?.lengthSeconds || window.ytInitialPlayerResponse?.videoDetails?.lengthSeconds)
    if (length && Math.abs(length - video.duration) < 1.5)
      return restoreAudio()
    // In a real multi-ad break getAdState() returned -1 throughout. Require
    // the visible ad controls AND a distinct duration in that case.
    const overlay = player.querySelector('.ytp-ad-player-overlay-layout__skip-or-preview-container, .ytp-ad-preview-container, .ytp-ad-text')
    if (!(state > 0) && !(length && (overlay?.getClientRects().length || skip?.getClientRects().length)))
      return
    if (!video.muted) {
      mutedClip = video
      video.muted = true
    }
    if (video.currentTime < video.duration - 0.05)
      video.currentTime = video.duration
  }
  function bindPlayer() {
    const next = document.getElementById('movie_player')
    if (player !== next) {
      restoreAudio()
      observer.disconnect()
      player = next
      if (player)
        observer.observe(player, { attributes: true, attributeFilter: ['class'] })
    }
    checkBreak()
  }
  document.addEventListener('DOMContentLoaded', bindPlayer, { once: true })
  document.addEventListener('yt-navigate-finish', bindPlayer)
  document.addEventListener('playing', bindPlayer, true)
  document.addEventListener('loadedmetadata', bindPlayer, true)
}
