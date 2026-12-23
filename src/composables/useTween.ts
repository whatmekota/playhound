import type { MaybeRefOrGetter, Ref } from 'vue'
import { onScopeDispose, ref, toValue, watch } from 'vue'
import { motionReduced } from '~/composables/useMotionLevel'

/**
 * A number that glides to its source: a counter counting up, a bar's label
 * following its bar. Returns a ref that starts at the source's value and,
 * each time the source changes, eases to the new one over `ms`.
 * With animation off (Settings → Appearance, or the system's wish when left
 * to it) it simply jumps.
 */
export function useTween(source: MaybeRefOrGetter<number>, ms = 400): Readonly<Ref<number>> {
  const out = ref(Number(toValue(source)) || 0)
  let raf = 0

  function stop() {
    if (raf)
      cancelAnimationFrame(raf)
    raf = 0
  }

  watch(() => Number(toValue(source)), (to) => {
    stop()
    if (!Number.isFinite(to))
      return
    const from = out.value
    if (ms <= 0 || from === to || typeof requestAnimationFrame !== 'function' || motionReduced.value) {
      out.value = to
      return
    }
    const t0 = performance.now()
    const step = (now: number) => {
      const t = Math.min(1, (now - t0) / ms)
      // ease-out cubic
      const k = 1 - (1 - t) ** 3
      out.value = t >= 1 ? to : from + (to - from) * k
      raf = t >= 1 ? 0 : requestAnimationFrame(step)
    }
    raf = requestAnimationFrame(step)
  })

  onScopeDispose(stop)
  return out
}
