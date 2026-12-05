import { reactive } from 'vue'

/**
 * The player's controls, shown or faded while a video plays untouched
 * (VideoPlayer owns the timer). The phone layout held sideways lays its
 * player bar over the video and fades it with them; touching the bar keeps
 * them up.
 */
export const playerChrome = reactive({
  /** The player's own bars are showing (or would be, on the full-size player). */
  shown: true,
  /** Wake them, as moving the pointer over the video does. Set by VideoPlayer. */
  poke: () => {},
  /**
   * The phone layout's "…" player controls are open (PhoneControls): beside
   * the video on the player, in a sheet over it in phone fullscreen.
   */
  controls: false,
  /**
   * The phone strip over the video shows the intensity level (its slider, or
   * − and + with the level between): the player doesn't say a change of it
   * again in its notice. Set by PhoneStrip.
   */
  levelShown: false,
})
