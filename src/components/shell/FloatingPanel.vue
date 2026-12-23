<script setup lang="ts">
import type { Corner } from '~/lib/emuPlacement'
import type { FloatingPlace, FloatingSpec } from '~/lib/floatingPlace'
import type { FloatingId } from '~/lib/views'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import UiIconButton from '~/components/ui/UiIconButton.vue'
import UiPopover from '~/components/ui/UiPopover.vue'
import UiSlider from '~/components/ui/UiSlider.vue'
import { useCompactLayout } from '~/composables/useCompactLayout'
import { cornerPosition, nearestCorner } from '~/lib/emuPlacement'
import {
  clampDesktop,
  clearOf,
  contentRatio,
  firstPlace,
  FLOATING_BAR,
  FLOATING_BAR_PHONE,
  FLOATING_OPACITY_MIN,
  floatingOpacity,
  floatingPlaces,
  frontWindow,
  opacityPeek,
  phoneSize,
  resizeBy,
  specSize,
} from '~/lib/floatingPlace'
import { useOccluder } from '~/lib/occluders'
import { useUiStore } from '~/stores/uiStore'

/**
 * A floating window over every view, as the emulator is one: Kerfus, a
 * plugin's own window (ctx.ui.floating). The shell mounts it while the window
 * is open (ui.floating); everything about the window itself is here, and is
 * remembered by its id (lib/floatingPlace.ts), so it comes back where it was
 * left, at the size it was left.
 *
 * On a desktop the title bar drags it, the corner resizes it (keeping
 * `aspect` if there is one), a double-click on the bar puts the size back,
 * and it stays on the screen when the window shrinks. On a phone it floats in
 * a corner of the stage like the emulator floating there: the bar drags it, it
 * snaps to the nearest corner when let go, and a big corner handle or a pinch
 * resizes it.
 *
 * The title bar can be hidden for the streamer-cam look: then it shows over
 * the top of the window while the pointer is over it (on a phone, for a few
 * seconds after a tap), and the window is all picture.
 *
 * It can be made see-through (its place's `opacity`, 40% at the faintest),
 * for something to glance at over a video. It is solid again whenever it is
 * being used: pointed at, focused, dragged, resized, or just tapped on a
 * phone. A desktop's bar has the slider; a window with a better place for it
 * (Kerfus, in his popover) turns that off and sets it itself
 * (setFloatingOpacity).
 *
 * Closing from the bar plays the exit animation first and only then closes it
 * in the shell, which unmounts it.
 *
 * Slots: the default one fills the window; `controls` adds buttons to the
 * bar, before the bar's own (it gets `{ phone, bare }`); `icon` replaces the
 * icon class with something of its own (a plugin's SVG).
 */
const props = withDefaults(defineProps<{
  /** Which window: closing goes through the shell (ui.floating), and its place is kept under this. */
  id: FloatingId
  title: string
  /** UnoCSS icon class for the bar. */
  icon?: string
  /** What it shows when first opened, CSS px, under the bar. */
  size?: { w: number, h: number }
  /** Width ÷ height of what it shows, kept while resizing. Free without. */
  aspect?: number
  /** Opens without its title bar until the user shows it. */
  bare?: boolean
  /** Where it first opens: a corner of the stage. */
  corner?: Corner
  /** On a phone: the corner it first sits in, and its width there. */
  phoneCorner?: Corner
  phoneWidth?: number
  /** The bar's own opacity slider (desktop). Off for a window that offers it elsewhere. */
  opacityControl?: boolean
}>(), {
  icon: 'i-carbon-application',
  size: () => ({ w: 280, h: 200 }),
  bare: false,
  corner: 'tr',
  phoneCorner: 'tl',
  phoneWidth: 180,
  opacityControl: true,
})

defineSlots<{
  default?: () => unknown
  controls?: (p: { phone: boolean, bare: boolean }) => unknown
  icon?: () => unknown
}>()

const ui = useUiStore()
const phone = useCompactLayout()
const spec = computed<FloatingSpec>(() => ({ size: props.size, aspect: props.aspect && props.aspect > 0 ? props.aspect : undefined }))

/** Up until closing from the bar starts its exit animation. */
const shown = ref(true)
const windowEl = ref<HTMLElement | null>(null)

// ─── Place and size ───────────────────────────────────────────────────────────
const places = floatingPlaces()
const place = computed<FloatingPlace>(() => {
  const s = specSize(spec.value)
  return {
    x: -1,
    y: -1,
    w: s.w,
    h: s.h,
    bare: props.bare,
    corner: props.phoneCorner,
    pw: props.phoneWidth,
    ...places.value[props.id],
  }
})
function save(patch: Partial<FloatingPlace>) {
  places.value = { ...places.value, [props.id]: { ...place.value, ...patch } }
}

const bare = computed(() => place.value.bare)
/** The bar's height where it takes room: none while hidden (it shows over the picture). */
const barRoom = computed(() => (bare.value ? 0 : phone.value ? FLOATING_BAR_PHONE : FLOATING_BAR))

// ─── See-through ──────────────────────────────────────────────────────────────
/** 1 is solid. Only ever applied while the window is left alone (the styles below). */
const opacity = computed(() => floatingOpacity(place.value.opacity))
const opacityOpen = ref(false)
function setOpacity(percent: number) {
  const o = floatingOpacity(percent / 100)
  const { opacity: _was, ...rest } = place.value
  places.value = { ...places.value, [props.id]: o < 1 ? { ...rest, opacity: o } : rest }
}
// While its slider is open the window shows the opacity being set, focus or not.
watch(opacityOpen, (open) => {
  if (open)
    opacityPeek.value = props.id
  else if (opacityPeek.value === props.id)
    opacityPeek.value = null
})

/** Bumped on rotation and resizes, so the stage is measured again. */
const areaTick = ref(0)
function stageArea() {
  void areaTick.value
  const r = document.querySelector('main')?.getBoundingClientRect()
  return r && r.width > 0
    ? { left: r.left, top: r.top, width: r.width, height: r.height }
    : { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight }
}

/** Desktop: kept on the screen, and put in its corner of the stage the first time. */
function clamp() {
  if (phone.value)
    return
  const p = place.value
  let { x, y } = p
  if (x < 0 || y < 0) {
    const s = clampDesktop({ x: 0, y: 0, w: p.w, h: p.h }, spec.value, window.innerWidth, window.innerHeight, barRoom.value)
    const at = firstPlace(props.corner, s.w, s.h + barRoom.value, stageArea())
    const others = [...document.querySelectorAll<HTMLElement>('[data-floating]')]
      .filter(el => el !== windowEl.value)
      .map((el) => {
        const b = el.getBoundingClientRect()
        return { x: b.left, y: b.top, w: b.width, h: b.height }
      })
    ;({ x, y } = clearOf({ ...at, w: s.w, h: s.h + barRoom.value }, others, window.innerHeight))
  }
  const c = clampDesktop({ x, y, w: p.w, h: p.h }, spec.value, window.innerWidth, window.innerHeight, barRoom.value)
  if (c.x !== p.x || c.y !== p.y || c.w !== p.w || c.h !== p.h)
    save(c)
}

type Gesture = 'move' | 'resize' | null
const gesture = ref<Gesture>(null)

// ─── On a phone ──────────────────────────────────────────────────────────────
/** Where it is while a finger drags it; it snaps to a corner on release. */
const dragAt = ref<{ x: number, y: number } | null>(null)

const phoneBox = computed(() => {
  const area = stageArea()
  const { w, h } = phoneSize(place.value.pw, area, contentRatio(spec.value), barRoom.value)
  const at = dragAt.value ?? cornerPosition(place.value.corner, w, h, area)
  return { x: at.x, y: at.y, w, h }
})

/** Too narrow on a phone for a title beside the bar's buttons. */
const narrow = computed(() => phone.value && phoneBox.value.w < 220)

/** The resize handle goes on the corner facing into the stage. */
const gripCorner = computed<Corner>(() => {
  const c = place.value.corner
  return `${c[0] === 't' ? 'b' : 't'}${c[1] === 'l' ? 'r' : 'l'}` as Corner
})

function setPhoneWidth(w: number) {
  save({ pw: phoneSize(w, stageArea(), contentRatio(spec.value), barRoom.value).w })
}

// Two fingers anywhere on the window resize it.
const fingers = new Map<number, { x: number, y: number }>()
let pinch: { dist: number, w: number } | null = null

function beginPhone(kind: 'move' | 'resize', e: PointerEvent) {
  if (e.button !== 0 || pinch)
    return
  e.preventDefault()
  const el = e.currentTarget as HTMLElement
  el.setPointerCapture(e.pointerId)
  const start = { mx: e.clientX, my: e.clientY, ...phoneBox.value }
  const c = place.value.corner
  const ratio = (start.h - barRoom.value) / start.w
  gesture.value = kind
  const move = (ev: PointerEvent) => {
    if (pinch)
      return
    const dx = ev.clientX - start.mx
    const dy = ev.clientY - start.my
    if (kind === 'move') {
      dragAt.value = { x: start.x + dx, y: start.y + dy }
    }
    else {
      // Growing away from the corner it is pinned to; the bigger pull wins.
      const byX = start.w + (c[1] === 'r' ? -dx : dx)
      const byY = (start.h - barRoom.value + (c[0] === 'b' ? -dy : dy)) / ratio
      setPhoneWidth(Math.abs(byX - start.w) > Math.abs(byY - start.w) ? byX : byY)
    }
  }
  const up = (ev: PointerEvent) => {
    if (el.hasPointerCapture(ev.pointerId))
      el.releasePointerCapture(ev.pointerId)
    el.removeEventListener('pointermove', move)
    el.removeEventListener('pointerup', up)
    el.removeEventListener('pointercancel', up)
    if (kind === 'move' && dragAt.value) {
      const b = phoneBox.value
      save({ corner: nearestCorner(b.x + b.w / 2, b.y + b.h / 2, stageArea()) })
    }
    dragAt.value = null
    gesture.value = null
  }
  el.addEventListener('pointermove', move)
  el.addEventListener('pointerup', up)
  el.addEventListener('pointercancel', up)
}

function spread() {
  const [a, b] = [...fingers.values()]
  return Math.hypot(a.x - b.x, a.y - b.y)
}

/** Hidden, the bar comes back for a while after a tap (there is no hover on a phone). */
const revealed = ref(false)
let revealTimer: ReturnType<typeof setTimeout> | null = null
function reveal() {
  revealed.value = true
  if (revealTimer)
    clearTimeout(revealTimer)
  revealTimer = setTimeout(() => (revealed.value = false), 3000)
}

function onDown(e: PointerEvent) {
  frontWindow.value = props.id
  // A finger has no hover: a tap makes a see-through window solid for a while.
  if (opacity.value < 1 && (phone.value || e.pointerType === 'touch'))
    reveal()
  if (!phone.value)
    return
  if (bare.value)
    reveal()
  if (e.pointerType !== 'touch')
    return
  fingers.set(e.pointerId, { x: e.clientX, y: e.clientY })
  if (fingers.size === 2) {
    pinch = { dist: Math.max(1, spread()), w: phoneBox.value.w }
    dragAt.value = null
    gesture.value = 'resize'
  }
}
function onPinchMove(e: PointerEvent) {
  if (!fingers.has(e.pointerId))
    return
  fingers.set(e.pointerId, { x: e.clientX, y: e.clientY })
  if (pinch && fingers.size === 2) {
    e.preventDefault()
    setPhoneWidth(pinch.w * spread() / pinch.dist)
  }
}
function onPinchUp(e: PointerEvent) {
  fingers.delete(e.pointerId)
  if (pinch && fingers.size < 2) {
    pinch = null
    gesture.value = null
  }
}

// ─── On a desktop ────────────────────────────────────────────────────────────
function begin(kind: Exclude<Gesture, null>, e: PointerEvent) {
  if (e.button !== 0)
    return
  e.preventDefault()
  const el = e.currentTarget as HTMLElement
  el.setPointerCapture(e.pointerId)
  const start = { mx: e.clientX, my: e.clientY, ...place.value }
  gesture.value = kind

  const move = (ev: PointerEvent) => {
    const dx = ev.clientX - start.mx
    const dy = ev.clientY - start.my
    if (kind === 'move')
      save({ x: start.x + dx, y: start.y + dy })
    else
      save(resizeBy(start, dx, dy, spec.value))
    clamp()
  }
  const up = (ev: PointerEvent) => {
    if (el.hasPointerCapture(ev.pointerId))
      el.releasePointerCapture(ev.pointerId)
    el.removeEventListener('pointermove', move)
    el.removeEventListener('pointerup', up)
    el.removeEventListener('pointercancel', up)
    gesture.value = null
  }
  el.addEventListener('pointermove', move)
  el.addEventListener('pointerup', up)
  el.addEventListener('pointercancel', up)
}

function resetSize() {
  save(specSize(spec.value))
  clamp()
}

function toggleBare() {
  const was = place.value
  save({ bare: !was.bare })
  // Keep the picture where it was: the bar comes or goes above it.
  if (!phone.value)
    save({ y: was.y + (was.bare ? -FLOATING_BAR : FLOATING_BAR) })
  clamp()
}

const box = computed(() => {
  if (phone.value) {
    const b = phoneBox.value
    return { left: `${b.x}px`, top: `${b.y}px`, width: `${b.w}px`, height: `${b.h}px` }
  }
  const p = place.value
  return { left: `${p.x}px`, top: `${p.y}px`, width: `${p.w}px`, height: `${p.h + barRoom.value}px` }
})

function onResize() {
  clamp()
  areaTick.value++
}
onMounted(() => {
  clamp()
  areaTick.value++
  window.addEventListener('resize', onResize)
})
onBeforeUnmount(() => {
  window.removeEventListener('resize', onResize)
  if (revealTimer)
    clearTimeout(revealTimer)
  if (opacityPeek.value === props.id)
    opacityPeek.value = null
})

// ─── Open / close ─────────────────────────────────────────────────────────────
// It floats over the stage and stays open while you browse: a plugin's web
// page under it moves into the room beside it rather than hiding.
useOccluder(() => shown.value, () => windowEl.value, 'dodge')
function close() {
  shown.value = false
}
function afterLeave() {
  ui.closeFloating(props.id)
}
</script>

<template>
  <Transition name="fw" appear @after-leave="afterLeave">
    <div
      v-if="shown"
      ref="windowEl"
      data-floating
      class="fw-window rounded-[var(--radius-lg)] glass flex flex-col ring-1 ring-edge-strong shadow-[var(--shadow-lg)] fixed overflow-hidden"
      :class="[
        gesture ? 'select-none' : '',
        // As the emulator: on a phone over panels (600) but under sheets
        // (640), the bar (650) and dialogs; the one touched last on top.
        phone ? (frontWindow === id ? 'z-[621]' : 'z-[620]') : (frontWindow === id ? 'z-[701]' : 'z-[700]'),
        bare ? 'is-bare' : '',
        bare && (revealed || gesture) ? 'is-revealed' : '',
        opacity < 1 ? 'is-dim' : '',
        revealed || gesture ? 'is-opaque' : '',
        opacityPeek === id ? 'is-peek' : '',
        phone ? 'is-phone' : '',
        phone && !gesture ? 'is-snapping' : '',
      ]"
      :style="{ ...box, '--fw-opacity': opacity }"
      role="dialog"
      :aria-label="title"
      @pointerdown.capture="onDown"
      @pointermove.capture="onPinchMove"
      @pointerup.capture="onPinchUp"
      @pointercancel.capture="onPinchUp"
    >
      <!-- Title bar: the whole bar drags, the controls on it do not -->
      <header
        class="fw-bar border-edge flex shrink-0 items-center"
        :class="[
          phone ? 'h-11 pl-3 gap-1.5' : 'h-9 pl-3 pr-1.5 gap-2',
          bare ? 'glass inset-x-0 top-0 absolute z-10' : 'border-b',
          gesture === 'move' ? 'cursor-grabbing' : 'cursor-grab',
        ]"
        @pointerdown="phone ? beginPhone('move', $event) : begin('move', $event)"
        @dblclick="!phone && resetSize()"
      >
        <slot name="icon">
          <span :class="icon" class="text-accent-300 shrink-0" :style="{ fontSize: phone ? '15px' : '14px' }" />
        </slot>
        <!-- Small on a phone, the bar is a handle (as the emulator's floating there) -->
        <span v-if="narrow" class="i-carbon-draggable text-[16px] text-fg-faint" aria-hidden="true" />
        <span v-else class="text-fg font-semibold min-w-0 truncate" :class="phone ? 'text-[13px]' : 'text-[12.5px]'">{{ title }}</span>
        <div class="ml-auto flex gap-0.5 cursor-default items-center" @pointerdown.stop @dblclick.stop>
          <slot name="controls" :phone="phone" :bare="bare" />
          <UiPopover v-if="opacityControl && !phone" v-model:open="opacityOpen" placement="bottom" align="end" width="216px">
            <template #trigger="{ toggle, open }">
              <UiIconButton icon="i-carbon-opacity" label="Opacity" size="xs" tip="bottom" :active="open" @click="toggle" />
            </template>
            <div class="p-1">
              <UiSlider
                :model-value="Math.round(opacity * 100)"
                label="Window opacity"
                :min="FLOATING_OPACITY_MIN * 100"
                :max="100"
                :step="5"
                unit="%"
                :reset="100"
                hint="Solid again while you point at it"
                @update:model-value="setOpacity"
              />
            </div>
          </UiPopover>
          <UiIconButton
            :icon="bare ? 'i-carbon-open-panel-filled-top' : 'i-carbon-open-panel-top'"
            :label="bare ? 'Show the title bar' : 'Hide the title bar'"
            :size="phone ? 'lg' : 'xs'"
            tip="bottom"
            @click="toggleBare"
          />
          <UiIconButton icon="i-carbon-close" :label="`Close ${title}`" :size="phone ? 'lg' : 'xs'" tip="bottom" @click="close" />
        </div>
      </header>

      <div class="fw-body flex-1 min-h-0 relative" :class="gesture ? 'pointer-events-none' : ''">
        <slot />
      </div>

      <!-- On a phone: a corner a thumb can find, facing into the stage -->
      <div
        v-if="phone"
        class="fw-phone-grip absolute z-10"
        :class="[`is-${gripCorner}`, gesture === 'resize' ? 'is-active' : '', bare ? '' : 'has-bar']"
        aria-hidden="true"
        @pointerdown="beginPhone('resize', $event)"
      >
        <span class="i-carbon-maximize" />
      </div>
      <!-- Resize grip -->
      <div
        v-else
        class="fw-grip h-4 w-4 cursor-se-resize bottom-0 right-0 absolute z-10"
        :class="gesture === 'resize' ? 'is-active' : ''"
        aria-hidden="true"
        @pointerdown="begin('resize', $event)"
      />
    </div>
  </Transition>
</template>

<style scoped>
.fw-window {
  transform-origin: top left;
  transition: opacity var(--dur) var(--ease-out);
}

/* ── See-through while left alone; solid the moment it is used. Not while it
   opens or closes: those fade it themselves. ── */
.fw-window.is-dim:not(:hover, :focus-within, .is-opaque, .fw-enter-from, .fw-leave-active),
.fw-window.is-dim.is-peek:not(.fw-enter-from, .fw-leave-active) {
  opacity: var(--fw-opacity, 1);
}

/* ── Without its title bar: the bar and the grip show while it's pointed at ── */
.fw-window.is-bare .fw-bar,
.fw-window.is-bare .fw-grip,
.fw-window.is-bare .fw-phone-grip {
  opacity: 0;
  pointer-events: none;
  transition: opacity var(--dur) var(--ease-out);
}
.fw-window.is-bare:hover .fw-bar,
.fw-window.is-bare:focus-within .fw-bar,
.fw-window.is-bare.is-revealed .fw-bar,
.fw-window.is-bare:hover .fw-grip,
.fw-window.is-bare.is-revealed .fw-phone-grip {
  opacity: 1;
  pointer-events: auto;
}
.fw-window.is-bare:hover .fw-grip {
  opacity: 0.5;
}

.fw-grip {
  background: linear-gradient(
    135deg,
    transparent 0 55%,
    var(--text-faint) 55% 62%,
    transparent 62% 72%,
    var(--text-faint) 72% 79%,
    transparent 79%
  );
  opacity: 0.5;
  transition: opacity var(--dur-fast);
}
.fw-grip:hover,
.fw-grip.is-active,
.fw-window.is-bare .fw-grip.is-active {
  opacity: 1;
}

.fw-enter-active {
  transition:
    opacity var(--dur) var(--ease-out),
    transform var(--dur-slow) var(--ease-spring);
}
.fw-leave-active {
  transition:
    opacity var(--dur-fast) ease-in,
    transform var(--dur-fast) ease-in;
}
.fw-enter-from,
.fw-leave-to {
  opacity: 0;
  transform: translateY(8px) scale(0.94);
}

/* ── On a phone ── */
.fw-window.is-phone .fw-bar,
.fw-phone-grip,
.fw-window.is-phone {
  /* A drag or a pinch here moves the window, never the page. */
  touch-action: none;
}
.fw-window.is-snapping {
  transition:
    opacity var(--dur) var(--ease-out),
    left var(--dur) var(--ease-out),
    top var(--dur) var(--ease-out);
}
.fw-phone-grip {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  font-size: 15px;
  color: var(--text-muted);
  background: color-mix(in srgb, var(--bg-900) 75%, transparent);
  border: 1px solid var(--border-strong);
}
.fw-phone-grip.is-active {
  color: var(--accent-light);
}
.fw-phone-grip.is-br {
  right: 0;
  bottom: 0;
  border-radius: 12px 0 0 0;
}
.fw-phone-grip.is-bl {
  left: 0;
  bottom: 0;
  border-radius: 0 12px 0 0;
  transform: scaleX(-1);
}
.fw-phone-grip.is-tr {
  right: 0;
  top: 0;
  border-radius: 0 0 0 12px;
  transform: scaleY(-1);
}
.fw-phone-grip.is-tl {
  left: 0;
  top: 0;
  border-radius: 0 0 12px 0;
  transform: scale(-1);
}
.fw-phone-grip.has-bar.is-tr,
.fw-phone-grip.has-bar.is-tl {
  top: 44px;
}
</style>
