<script setup lang="ts">
import type { FaceMessage } from '~/lib/faceState'
import type { KerfusLook } from '~/lib/kerfusLook'
import { computed, onBeforeUnmount, onMounted, ref, useId } from 'vue'
import { KERFUS as K, KERFUS_BLUSH, KERFUS_BOX, KERFUS_COLORS, kerfusPose } from '~/lib/kerfus'
import { BLINK_FACTOR, DEFAULT_LOOK, EYE_SCALE, LED_GRID } from '~/lib/kerfusLook'
import { cancelPaint, requestPaint } from '~/lib/videoSolo'

/**
 * The Kerfus face, drawn from the same frames the CYD gets.
 *
 * The animation (blinks, a wandering gaze, the bob riding the stroke rate) is
 * the firmware's faceTick() in miniature, so the screen face and the board
 * behave alike side by side.
 *
 * It may fill a 4K screen, so it is kept cheap: 30 frames a second, and the
 * glow and the dot matrix are CSS the compositor applies (a drop-shadow, and a
 * grid laid over the top) rather than SVG filters and masks redrawn on the
 * main thread every frame.
 */
const props = withDefaults(defineProps<{
  msg: FaceMessage | null
  edging?: boolean
  /** A finish just happened: heart eyes and a blush while it is set. Panic and an edge still win. */
  celebrate?: boolean
  /** The colour of his lines, any CSS colour (kerfusLook's resolveInk). */
  ink?: string
  /** Draw it as a dot-matrix screen. Off for small previews, where it only shimmers. */
  led?: boolean
  /** Glow around the lines. */
  glow?: boolean
  /**
   * How he is painted (kerfusLook.ts): eye size, pupils, hearts, blinking,
   * whether he follows the stroke and bobs, the dot size. Screen faces only;
   * whatever is left out is the look he always had.
   */
  look?: Partial<Pick<KerfusLook, 'eyes' | 'pupil' | 'hearts' | 'blink' | 'followStroke' | 'bob' | 'dot'>>
}>(), { edging: false, celebrate: false, ink: KERFUS_COLORS.blue, led: false, glow: true })

const id = useId()

const style = computed(() => ({ ...DEFAULT_LOOK, ...props.look }))
/** The ring's radius and the pupil's, at the chosen eye size. */
const eyeScale = computed(() => EYE_SCALE[style.value.eyes] ?? 1)
const R = computed(() => K.eyeR0 * eyeScale.value)
const grid = computed(() => LED_GRID[style.value.dot] ?? LED_GRID.normal)

const intensity = computed(() => props.msg?.intensity ?? 0)
const pose = computed(() => {
  const expr = props.msg?.expr ?? null
  // Celebrating, he is flustered whatever he was (asleep, even), bar a fright.
  const party = props.celebrate && expr !== 'shocked'
  return kerfusPose({
    expr: party ? 'flustered' : expr,
    panicked: !!props.msg?.panic,
    edging: props.edging,
    intensity: intensity.value,
    hearts: party ? 'always' : style.value.hearts,
  })
})
/** Something is driving strokes, so the bob has a rhythm to ride. */
const moving = computed(() => {
  const m = props.msg
  return !!m && !m.panic && (m.spm ?? 0) > 1 && (m.playing || m.src === 'motion' || m.src === 'session')
})

// ─── Animation ───────────────────────────────────────────────────────────────
const lid = ref(1)
const lookX = ref(0)
const lookY = ref(0)
const bobY = ref(0)

let raf = 0
let last = 0
let nextBlinkAt = 0
let blinkUntil = 0
let nextLookAt = 0
let lookTX = 0
let lookTY = 0
let bobPhase = 0

/** A frame every ~33ms is plenty for blinks and a 2px bob. */
const FRAME_MS = 1000 / 30

function approach(cur: number, target: number, rate: number, dt: number) {
  const d = target - cur
  const step = rate * dt
  return Math.abs(d) <= step ? target : cur + Math.sign(d) * step
}
const rand = (lo: number, hi: number) => lo + Math.random() * (hi - lo)

function frame(t: number) {
  raf = requestPaint(frame)
  if (last && t - last < FRAME_MS - 2)
    return
  const dt = Math.min(0.1, (t - (last || t)) / 1000)
  last = t
  const p = pose.value
  const x = intensity.value
  const spm = props.msg?.spm ?? 0

  // Blinks: quicker as the stroke rate climbs, slow and heavy when sleepy.
  const blinkK = BLINK_FACTOR[style.value.blink] ?? 1
  const blinks = p.blinks && Number.isFinite(blinkK)
  if (blinks && t > nextBlinkAt) {
    blinkUntil = t + 120
    nextBlinkAt = t + ((moving.value ? 2600 - Math.min(spm, 140) * 12 - x * 700 : 4200) + rand(0, 1600)) * blinkK
  }
  lid.value = approach(lid.value, blinks && t < blinkUntil ? 0.08 : 1, 9, dt)

  // Gaze wanders, drifting up as intensity climbs; once strokes run it can ride them.
  if (t > nextLookAt) {
    lookTX = rand(-1, 1) * 0.7
    lookTY = rand(-1, 1) * 0.45 - x * 0.55
    nextLookAt = t + (moving.value ? 1500 : 2600) + rand(0, 2200)
  }
  const sp = props.msg?.strokePos
  const follow = style.value.followStroke && p.followStroke && sp !== undefined && moving.value
  let ty = follow ? (0.5 - sp) * 2 : lookTY
  let tx = lookTX
  if (p.pupil < 1 || p.dim) {
    tx = 0
    ty = 0
  }
  ty = Math.max(-1, Math.min(1, ty))
  lookX.value = approach(lookX.value, tx, 2.2, dt)
  lookY.value = approach(lookY.value, ty, follow ? 9 : 2.2, dt)

  if (moving.value && style.value.bob) {
    bobPhase = (bobPhase + (spm / 60) * dt) % 1
    bobY.value = Math.round(Math.sin(bobPhase * Math.PI * 2) * 2 * 4) / 4
  }
  else {
    bobY.value = approach(bobY.value, 0, 12, dt)
  }
}

onMounted(() => {
  raf = requestPaint(frame)
})
onBeforeUnmount(() => cancelPaint(raf))

// ─── Shapes ──────────────────────────────────────────────────────────────────
const eyes = [{ cx: K.eyeL, side: -1 }, { cx: K.eyeR, side: 1 }] as const

/** Which shape each eye wears; the wink is the right eye only. */
function eyeShape(side: -1 | 1) {
  const e = pose.value.eyes
  if (e === 'wink')
    return side === 1 ? 'chevron' : 'ring'
  if (e === 'squeeze')
    return 'chevron'
  return e
}

/** The ring's thickness around a pupil at rest. */
const ringT = computed(() => (K.eyeR0 - K.pupilR) * eyeScale.value)

const pupil = computed(() => {
  const r = K.pupilR * eyeScale.value * pose.value.pupil
  const travel = R.value - r - 3
  const dx = lookX.value * travel
  const dy = lookY.value * travel
  const n = Math.hypot(dx, dy)
  const k = n > travel ? travel / n : 1
  return { r, dx: dx * k, dy: dy * k }
})

/** `>` on the left eye and `<` on the right: both point at the nose. */
function chevron(cx: number, side: -1 | 1) {
  const w = 22
  const h = 20
  const tip = cx - side * w
  const back = cx + side * w
  return `M${back} ${K.eyeY - h} L${tip} ${K.eyeY} L${back} ${K.eyeY + h}`
}

/** A bar drooping toward the outer corner, and the tear hanging off it. */
function sadBar(cx: number, side: -1 | 1) {
  const inner = { x: cx - side * 38, y: K.eyeY - 8 }
  const outer = { x: cx + side * 38, y: K.eyeY + 4 }
  return { d: `M${inner.x} ${inner.y} L${outer.x} ${outer.y}`, tear: { x: outer.x - side * 2, y: outer.y + 11 } }
}

function heart(cx: number) {
  const y = K.eyeY - 4
  const s = 1.25
  return `M${cx} ${y + 26 * s} C${cx - 6 * s} ${y + 18 * s} ${cx - 30 * s} ${y + 6 * s} ${cx - 30 * s} ${y - 8 * s}`
    + ` C${cx - 30 * s} ${y - 20 * s} ${cx - 14 * s} ${y - 26 * s} ${cx} ${y - 12 * s}`
    + ` C${cx + 14 * s} ${y - 26 * s} ${cx + 30 * s} ${y - 20 * s} ${cx + 30 * s} ${y - 8 * s}`
    + ` C${cx + 30 * s} ${y + 6 * s} ${cx + 6 * s} ${y + 18 * s} ${cx} ${y + 26 * s} Z`
}

const mouthW = computed(() => {
  const g = K.mouthGap
  const r = K.mouthR
  const y = K.mouthY
  return pose.value.mouth === 'm'
    ? `M${160 - 2 * g} ${y + r} A${r} ${r} 0 0 1 160 ${y + r} A${r} ${r} 0 0 1 ${160 + 2 * g} ${y + r}`
    : `M${160 - 2 * g} ${y} A${r} ${r} 0 0 0 160 ${y} A${r} ${r} 0 0 0 ${160 + 2 * g} ${y}`
})

const viewBox = `${KERFUS_BOX.x} ${KERFUS_BOX.y} ${KERFUS_BOX.w} ${KERFUS_BOX.h}`
</script>

<template>
  <div class="kerfus" :class="{ glow }" :style="{ color: ink }" aria-hidden="true">
    <svg :viewBox="viewBox">
      <defs>
        <clipPath v-for="e in eyes" :id="`${id}-lid${e.side}`" :key="e.side">
          <rect :x="e.cx - R - 6" :y="K.eyeY - R * K.lidCut" :width="2 * R + 12" :height="2 * R" />
        </clipPath>
      </defs>

      <g>
        <g class="body" :style="{ opacity: pose.dim ? 0.28 : 1 }">
          <!-- Brows and eyes bob together -->
          <g :transform="`translate(0 ${bobY})`">
            <ellipse
              v-for="e in eyes"
              :key="`b${e.side}`"
              :cx="e.side < 0 ? K.browL : K.browR"
              :cy="K.browY + pose.browDy"
              :rx="K.browRx"
              :ry="K.browRy"
              fill="currentColor"
              :transform="`rotate(${-e.side * pose.browTilt} ${e.side < 0 ? K.browL : K.browR} ${K.browY + pose.browDy})`"
              class="brow"
            />

            <g v-for="e in eyes" :key="`e${e.side}`">
              <path
                v-if="(eyeShape(e.side) === 'ring' || eyeShape(e.side) === 'lid') && pose.blinks && lid < 0.3"
                :d="`M${e.cx - R + 6} ${K.eyeY} L${e.cx + R - 6} ${K.eyeY}`"
                stroke="currentColor"
                stroke-width="8"
                stroke-linecap="round"
              />
              <template v-else-if="eyeShape(e.side) === 'ring' || eyeShape(e.side) === 'lid'">
                <g
                  :clip-path="eyeShape(e.side) === 'lid' ? `url(#${id}-lid${e.side})` : undefined"
                  :transform="`translate(0 ${K.eyeY}) scale(1 ${Math.max(0.1, lid)}) translate(0 ${-K.eyeY})`"
                >
                  <!-- No pupil: the ring alone, as thick as it is around a pupil at rest -->
                  <circle
                    v-if="style.pupil === 'none'"
                    :cx="e.cx"
                    :cy="K.eyeY"
                    :r="R - ringT / 2"
                    fill="none"
                    stroke="currentColor"
                    :stroke-width="ringT"
                  />
                  <template v-else>
                    <circle :cx="e.cx" :cy="K.eyeY" :r="R" fill="currentColor" />
                    <ellipse
                      :cx="e.cx + pupil.dx"
                      :cy="K.eyeY + pupil.dy"
                      :rx="style.pupil === 'slit' ? pupil.r * 0.38 : pupil.r"
                      :ry="pupil.r"
                      fill="#000"
                    />
                  </template>
                </g>
                <path
                  v-if="eyeShape(e.side) === 'lid'"
                  :d="`M${e.cx - R + 2} ${K.eyeY - R * K.lidCut} L${e.cx + R - 2} ${K.eyeY - R * K.lidCut}`"
                  stroke="currentColor"
                  :stroke-width="K.lineT"
                  stroke-linecap="round"
                />
              </template>
              <path
                v-else-if="eyeShape(e.side) === 'chevron'"
                :d="chevron(e.cx, e.side)"
                fill="none"
                stroke="currentColor"
                :stroke-width="K.lineT"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
              <path v-else-if="eyeShape(e.side) === 'hearts'" :d="heart(e.cx)" :fill="KERFUS_BLUSH" />
              <template v-else-if="eyeShape(e.side) === 'sad'">
                <path :d="sadBar(e.cx, e.side).d" stroke="currentColor" :stroke-width="K.lineT + 3" stroke-linecap="round" />
                <circle :cx="sadBar(e.cx, e.side).tear.x" :cy="sadBar(e.cx, e.side).tear.y" r="7" fill="currentColor" />
              </template>
              <path
                v-else-if="eyeShape(e.side) === 'sleep'"
                :d="`M${e.cx - 32} ${K.eyeY + 2} Q${e.cx} ${K.eyeY + 16} ${e.cx + 32} ${K.eyeY + 2}`"
                fill="none"
                stroke="currentColor"
                stroke-width="8"
                stroke-linecap="round"
              />
              <path v-else :d="`M${e.cx - 28} ${K.eyeY + 4} L${e.cx + 28} ${K.eyeY + 4}`" stroke="currentColor" stroke-width="5" stroke-linecap="round" />
            </g>
          </g>

          <!-- Nose, mouth, whiskers -->
          <ellipse cx="160" :cy="K.noseY" :rx="K.noseRx" :ry="K.noseRy" fill="currentColor" />
          <template v-if="pose.mouth === 'w' || pose.mouth === 'm'">
            <path :d="mouthW" fill="none" stroke="currentColor" :stroke-width="K.mouthT" stroke-linecap="round" stroke-linejoin="round" />
          </template>
          <circle v-else-if="pose.mouth === 'o'" cx="160" :cy="K.mouthY + 10" r="8" fill="none" stroke="currentColor" stroke-width="5" />
          <path v-else :d="`M148 ${K.mouthY + 6} L172 ${K.mouthY + 6}`" stroke="currentColor" stroke-width="5" stroke-linecap="round" />

          <g v-for="side in [-1, 1]" :key="`w${side}`">
            <line
              v-for="(wy, i) in K.whiskerY"
              :key="i"
              :x1="(side < 0 ? K.whiskerX : 320 - K.whiskerX) - K.whiskerLen / 2"
              :x2="(side < 0 ? K.whiskerX : 320 - K.whiskerX) + K.whiskerLen / 2"
              :y1="wy"
              :y2="wy"
              stroke="currentColor"
              :stroke-width="K.whiskerT"
              stroke-linecap="round"
              :transform="`rotate(${(i === 0 ? 1 : -1) * -side * K.whiskerTilt} ${side < 0 ? K.whiskerX : 320 - K.whiskerX} ${wy})`"
            />
          </g>

          <g v-if="pose.blush" :stroke="KERFUS_BLUSH" stroke-width="3.5" stroke-linecap="round">
            <template v-for="e in eyes" :key="`bl${e.side}`">
              <line v-for="k in 3" :key="k" :x1="e.cx - 17 + (k - 1) * 12" :y1="K.eyeY + 54" :x2="e.cx - 11 + (k - 1) * 12" :y2="K.eyeY + 44" />
            </template>
          </g>

          <text v-if="pose.eyes === 'sleep'" x="286" y="52" class="zz" fill="currentColor">z</text>
        </g>
      </g>
    </svg>
    <!-- One grid line a dot: at the normal size every 2 units, 160 columns and 70 rows over the 320x140 box -->
    <div v-if="led" class="led" :style="{ '--led-cols': grid.cols, '--led-rows': grid.rows }" />
  </div>
</template>

<style scoped>
.kerfus {
  position: relative;
  aspect-ratio: 320 / 140;
  container-type: inline-size;
}
.kerfus > svg {
  display: block;
  width: 100%;
  height: 100%;
  overflow: visible;
}
.kerfus.glow > svg {
  filter: drop-shadow(0 0 0.9cqw currentColor);
  will-change: filter;
}
.led {
  position: absolute;
  inset: 0;
  pointer-events: none;
  background-image:
    linear-gradient(to right, transparent 77%, #000 77%), linear-gradient(to bottom, transparent 77%, #000 77%);
  background-size: calc(100% / var(--led-cols, 160)) calc(100% / var(--led-rows, 70));
}
.body {
  transition: opacity 0.3s ease;
}
.brow {
  transition:
    cy 0.25s ease,
    transform 0.25s ease;
}
.zz {
  font:
    700 16px ui-sans-serif,
    system-ui,
    sans-serif;
  animation: zz 3s ease-in-out infinite;
}
@keyframes zz {
  0%,
  100% {
    opacity: 0.25;
    transform: translateY(4px);
  }
  50% {
    opacity: 1;
    transform: translateY(-4px);
  }
}
</style>
