<script setup>
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue';
import PinButton from './PinButton.vue';
import PinnedMark from './PinnedMark.vue';
import ProjectCard from './ProjectCard.vue';
import { daysUntil } from '../data/workbenchData.js';

const props = defineProps({ items: Array, today: Date, canEdit: Boolean, highlighted: String });
const emit = defineEmits(['delete', 'edit', 'pin']);
const maxVisible = 7;
const deck = ref(null), stage = ref(null);
const selected = ref(null), detail = ref(null), showAll = ref(false);
const motion = shallowRef(null), changedLayer = ref(false);
const count = computed(() => props.items.length);
const index = computed(() => Math.max(0, props.items.findIndex(item => item.id === selected.value)));
const current = computed(() => props.items[index.value]);
const stacked = computed(() => count.value >= 3);
const hasOverflow = computed(() => count.value > maxVisible);
const visibleCount = computed(() => Math.min(count.value, maxVisible));
const peekHeight = computed(() => count.value === 3 ? 96 : Math.min(44 * (visibleCount.value - 1), 146));
const row = computed(() => stacked.value ? peekHeight.value / (visibleCount.value - 1) : 0);
const stackSize = computed(() => stacked.value ? { '--peek-height': peekHeight.value + 'px', '--peek-row': row.value + 'px' } : undefined);
const relative = delta => props.items[(index.value + delta + count.value) % count.value];

function orderAt(position) {
  return Array.from({ length: visibleCount.value }, (_, slot) =>
    props.items[(position + visibleCount.value - 1 - slot) % count.value]);
}
const resting = computed(() => stacked.value ? orderAt(index.value) : props.items);
const visible = computed(() => motion.value
  ? [...new Map([...motion.value.before, ...motion.value.after].map(item => [item.id, item])).values()]
  : resting.value);
const faceId = computed(() => {
  if (!motion.value) return current.value?.id;
  return (changedLayer.value ? motion.value.after : motion.value.before).at(-1).id;
});
const slotOf = (order, id) => order.findIndex(item => item.id === id);
const inset = slot => (visibleCount.value - 1 - Math.max(0, slot)) * .018;
const pose = (x, y, scale = 1, angle = 0) => `translate3d(${x}px,${y}px,0) rotate(${angle}deg) scaleX(${scale})`;
const slotPose = slot => pose(0, Math.max(slot, 0) * row.value, 1 - inset(slot));
const remaining = item => daysUntil(item.targetDate, props.today);

function cardStyle(item) {
  if (!stacked.value) return;
  const before = motion.value?.before ?? resting.value;
  const slot = slotOf(before, item.id);
  const after = motion.value?.after;
  const nextSlot = after ? slotOf(after, item.id) : slot;
  return {
    '--tile-top': Math.max(slot < 0 ? nextSlot : slot, 0) * row.value + 'px',
    '--tile-scale': 1 - inset(slot < 0 ? nextSlot : slot),
    '--tile-layer': Math.max(0, (changedLayer.value ? nextSlot : slot) + 1),
    '--tile-opacity': slot < 0 ? 0 : 1,
  };
}

function setSelected(item) {
  selected.value = item.id;
  detail.value = null;
}
function select(item) {
  resetDrag();
  stopMotion();
  setSelected(item);
}
function selectPeek(item, event) {
  select(item);
  detail.value = item.id;
  if (event.detail === 0) nextTick(() => stage.value?.querySelector('.day-face .day-name')?.focus({ preventScroll: true }));
}
function closeAll() { showAll.value = false; }
function selectFromList(item) {
  select(item);
  detail.value = item.id;
  closeAll();
}
defineExpose({
  locate(id) {
    const item = props.items.find(value => value.id === id);
    if (item && stacked.value) select(item);
  }
});

let snap;
let swipe = null;
let suppressClick = false;
function resetDrag() {
  swipe?.element.style.removeProperty('transform');
  swipe = null;
  snap?.cancel();
  snap = undefined;
}
function stopMotion() {
  const active = motion.value;
  if (!active) return;
  motion.value = null;
  changedLayer.value = false;
  clearTimeout(active.timer);
  active.animations.forEach(animation => animation.cancel());
}
watch(() => props.items.map(item => item.id), (ids, previous) => {
  if (ids.length === previous.length && ids.every((id, at) => id === previous[at])) return;
  resetDrag();
  stopMotion();
});
watch(hasOverflow, overflow => { if (!overflow) closeAll(); });
onBeforeUnmount(() => {
  resetDrag();
  stopMotion();
});

function movingFrames(id, before, after, delta, side, start) {
  const from = slotOf(before, id);
  const to = slotOf(after, id);
  const edge = Math.min(185, stage.value.clientWidth * .56) * side;
  const edgeY = Math.max(0, from) * row.value - 8;
  const upper = visibleCount.value + 2;
  const initialLayer = delta > 0 ? upper : 0;
  const finalLayer = delta > 0 ? 0 : upper;
  return [
    { transform: start || (from < 0 ? pose(edge, -8, .9, side * 8) : slotPose(from)), opacity: from < 0 ? 0 : 1, zIndex: initialLayer, offset: 0 },
    { transform: pose(edge, edgeY, .96, side * 8), opacity: 1, zIndex: initialLayer, offset: .39 },
    { transform: pose(edge, (Math.max(0, to) * row.value + edgeY) / 2, .96, side * 8), opacity: 1, zIndex: finalLayer, offset: .4 },
    { transform: to < 0 ? pose(edge, -15, .9, side * 8) : slotPose(to), opacity: to < 0 ? 0 : 1, zIndex: finalLayer, offset: 1 },
  ];
}

async function step(delta, side = -delta, dragged = null) {
  if (motion.value || !stacked.value) return;
  const to = relative(delta);
  const start = dragged?.style.transform;
  snap?.cancel();
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches || !stage.value?.querySelector('.date-tile')?.animate) {
    dragged?.style.removeProperty('transform');
    setSelected(to);
    return;
  }
  const before = resting.value;
  const after = orderAt((index.value + delta + count.value) % count.value);
  const active = { before, after, animations: [], timer: undefined };
  motion.value = active;
  setSelected(to);
  await nextTick();
  if (motion.value !== active) {
    dragged?.style.removeProperty('transform');
    return;
  }

  const moverId = (delta > 0 ? before : after).at(-1).id;
  const duration = 310;
  const done = [];
  for (const tile of stage.value.querySelectorAll('.date-tile')) {
    const id = tile.dataset.dateId;
    const from = slotOf(before, id), next = slotOf(after, id);
    const isMover = id === moverId;
    const frames = isMover
      ? movingFrames(id, before, after, delta, side, start)
      : [{ transform: slotPose(from < 0 ? next : from), opacity: from < 0 ? 0 : 1 },
         { transform: slotPose(next < 0 ? from : next), opacity: next < 0 ? 0 : 1 }];
    const animation = tile.animate(frames, { duration, easing: isMover ? 'cubic-bezier(.22,.67,.33,1)' : 'cubic-bezier(.19,.8,.3,1)', fill: 'forwards' });
    active.animations.push(animation);
    done.push(animation.finished.catch(() => {}));
  }
  dragged?.style.removeProperty('transform');
  active.timer = setTimeout(() => {
    if (motion.value === active) changedLayer.value = true;
  }, 125);
  await Promise.all(done);
  if (motion.value !== active) return;
  clearTimeout(active.timer);
  motion.value = null;
  changedLayer.value = false;
  await nextTick();
  active.animations.forEach(animation => animation.cancel());
}

function navigate(event) {
  if (!stacked.value || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  event.preventDefault();
  if (event.target.closest('.date-tile')) deck.value?.focus({ preventScroll: true });
  step(event.key === 'ArrowLeft' ? -1 : 1);
}
function pointerStart(event) {
  if (!stacked.value || !event.isPrimary || event.button !== 0) return;
  suppressClick = false;
  if (motion.value || !event.currentTarget.classList.contains('day-face') || event.target.closest('.day-actions')) return;
  resetDrag();
  swipe = { id: event.pointerId, x: event.clientX, y: event.clientY, captured: false, element: event.currentTarget };
}
function horizontalDistance(event) {
  const dx = event.clientX - swipe.x;
  return Math.abs(dx) > Math.abs(event.clientY - swipe.y) * 1.25 ? dx : 0;
}
function pointerMove(event) {
  if (swipe?.id !== event.pointerId) return;
  const distance = horizontalDistance(event);
  if (!swipe.captured) {
    if (Math.abs(distance) < 10) return;
    swipe.captured = true;
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  const offset = Math.tanh(distance / 118) * 123;
  swipe.element.style.transform = pose(offset, peekHeight.value - Math.min(5, Math.abs(offset) / 25), 1, offset / 19);
}
function pointerEnd(event) {
  if (swipe?.id !== event.pointerId) return;
  const distance = horizontalDistance(event);
  const { element, captured } = swipe;
  swipe = null;
  suppressClick = captured;
  if (captured && Math.abs(distance) >= 46) {
    // 两边都将同一张前卡送回后层，手势方向只决定从哪一侧滑出。
    step(1, Math.sign(distance), element);
    return;
  }
  const start = element.style.transform;
  element.style.removeProperty('transform');
  if (captured && start && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    snap = element.animate?.([{ transform: start }, { transform: slotPose(visibleCount.value - 1) }],
      { duration: 175, easing: 'cubic-bezier(.2,.8,.25,1)' });
    snap?.finished.catch(() => {});
  }
}
function pointerCancel(event) {
  if (swipe?.id === event.pointerId) resetDrag();
}
function pointerLeave(event) {
  if (!swipe?.captured) pointerCancel(event);
}
function guardClick(event) {
  if (!suppressClick || event.detail === 0) return;
  suppressClick = false;
  event.preventDefault();
  event.stopPropagation();
}
</script>

<template>
  <p v-if="!count" class="empty">还没有重要日，选一个值得记住的日期吧。</p>
  <div v-else ref="deck" :class="['day-deck', { pair: count === 2, stack: stacked }]" :style="stackSize"
    :tabindex="stacked ? 0 : undefined" :aria-label="stacked ? '重要日堆叠，使用左右方向键切换' : undefined"
    @keydown.left.right="navigate">
    <div ref="stage" :class="['day-stage', { moving: motion }]">
      <article v-for="item in visible" :key="item.id" :id="'item-' + item.id" :data-date-id="item.id"
        :class="['date-tile', !stacked || item.id === faceId ? 'day-face' : 'peek', { located: highlighted === item.id }]"
        :style="cardStyle(item)"
        @pointerdown="pointerStart" @pointermove="pointerMove" @pointerup="pointerEnd"
        @pointercancel="pointerCancel" @lostpointercapture.self="pointerCancel" @pointerleave="pointerLeave" @click.capture="guardClick">
        <div v-if="!stacked || item.id === faceId" class="day-content" :class="{ expanded: detail === item.id }">
          <div class="day-summary">
            <button type="button" class="day-name" :aria-expanded="detail === item.id"
              @click="selected = item.id; detail = detail === item.id ? null : item.id"><span>{{ item.title }}</span></button>
            <time :datetime="item.targetDate">{{ item.targetDate }}</time>
            <div class="day-count">
              <small>{{ remaining(item) > 0 ? '还有' : remaining(item) < 0 ? '已过' : '今天' }}</small>
              <div class="days"><b>{{ Math.abs(remaining(item)) }}</b><span>天</span></div>
            </div>
            <div class="day-labels" v-if="item.priority || item.tags?.length">
              <span v-if="item.priority" class="urgent-mark">优先处理</span>
              <span v-for="tag in item.tags" :key="tag" class="project-user-tag">#{{ tag.replace(/^#+/, '') }}</span>
            </div>
          </div>
          <div v-if="detail === item.id" class="day-actions">
            <button type="button" class="text-button" :disabled="!canEdit" @click="emit('edit', item)">编辑</button>
            <button type="button" class="text-button danger" :disabled="!canEdit" @click="emit('delete', item)">删除</button>
          </div>
        </div>
        <button v-else type="button" class="peek-select" :title="item.title" @click="selectPeek(item, $event)">
          <span>{{ item.title }}</span><time v-if="count === 3" :datetime="item.targetDate">{{ item.targetDate }}</time>
        </button>
        <PinButton v-if="detail === item.id && (!stacked || item.id === faceId)" compact
          :item="item" :disabled="!canEdit" @pin="emit('pin', item)" />
        <PinnedMark v-else :item="item" />
      </article>
      <template v-if="stacked">
        <button type="button" class="prev" aria-label="上一个重要日" @click="step(-1)">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 5-7 7 7 7"/></svg>
        </button>
        <button type="button" class="next" aria-label="下一个重要日" @click="step(1)">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 5 7 7-7 7"/></svg>
        </button>
      </template>
    </div>
    <div v-if="stacked" class="day-navigation">
      <small class="page" role="status">{{ index + 1 }} / {{ count }}</small>
      <button v-if="hasOverflow" type="button" class="all-dates text-button" aria-haspopup="dialog"
        @click="showAll = true">全部 {{ count }} 个</button>
    </div>
    <ProjectCard v-if="showAll" :title="`全部重要日 · ${count} 个`" collapsible :request-close="closeAll">
      <div class="date-picker">
        <button v-for="item in items" :key="item.id" type="button" class="date-choice"
          :aria-current="item.id === current?.id ? 'date' : undefined" @click="selectFromList(item)">
          <span>{{ item.title }}</span><time :datetime="item.targetDate">{{ item.targetDate }}</time>
        </button>
      </div>
    </ProjectCard>
  </div>
</template>

<style scoped>
.day-deck {
  --date-ink:var(--ink); --date-muted:var(--muted); --date-accent:var(--date-count);
  --date-fill:linear-gradient(135deg,var(--date-from),var(--date-to));
}
.day-stage { display:contents; }
.date-tile { box-sizing:border-box; min-width:0; border:1px solid transparent; color:var(--date-ink); overflow-wrap:anywhere; background:var(--date-fill); }
.day-face { position:relative; min-height:164px; padding:16px; border-radius:14px; text-align:left; }
.day-actions { display:flex; flex-wrap:wrap; gap:8px; }
.day-name { display:block; max-width:100%; padding:0; color:inherit; background:transparent; font-size:1.0625rem; line-height:1.35; text-align:inherit; overflow-wrap:anywhere; }
.day-face time,.day-face small { display:block; margin:0; color:var(--date-muted); font-size:.75rem; }
.day-face time { margin-top:5px; }
.day-count { margin-top:16px; }
.days { display:flex; align-items:baseline; gap:5px; color:var(--date-accent); font-size:.875rem; }
.days b { font-size:2.125rem; line-height:1.2; }
.day-face .project-user-tag { max-width:100%; white-space:normal; overflow-wrap:anywhere; }
.date-tile > .item-pin-slot, .date-tile > .pin-control { position:absolute; top:0; right:0; }
.day-deck:not(.stack) .day-name { max-width:calc(100% - 36px); }

.pair { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:12px; }
.pair .day-face { display:flex; min-height:158px; padding:12px; }
.pair .day-content,.pair .day-summary { display:flex; flex:1; flex-direction:column; align-items:flex-start; min-width:0; }
.pair .day-summary { width:100%; }
/* 方形参照只规定行的最小尺寸，长内容仍可把同一行的两张卡一起撑高。 */
.pair::before { content:""; grid-area:1 / 1; aspect-ratio:1; width:100%; pointer-events:none; }
.pair .day-face:first-child { grid-area:1 / 1; }
.pair .day-name { font-size:.875rem; }
.pair .day-count { margin-top:auto; padding-top:12px; }
.pair .days b { font-size:1.875rem; }
@media(max-width:360px) { .pair { gap:8px; } .pair .day-face { padding:10px; } }

.stack .day-stage {
  --face-height:calc(326px - var(--peek-height));
  position:relative; display:block; height:326px; overflow:hidden; isolation:isolate;
  touch-action:pan-y pinch-zoom; user-select:none;
}
.stack .date-tile {
  position:absolute; inset:0 0 auto; width:100%; height:var(--face-height); min-height:0;
  transform:translate3d(0,var(--tile-top),0) scaleX(var(--tile-scale)); z-index:var(--tile-layer); opacity:var(--tile-opacity);
  overflow:hidden; border-color:var(--line); box-shadow:0 3px 7px #243d361c;
}
.moving .date-tile { pointer-events:none; }
.peek { border-radius:13px; }
.peek-select {
  display:flex; align-items:center; justify-content:space-between; gap:8px;
  width:100%; height:var(--peek-row); min-height:0; padding:0 9px 0 12px;
  color:inherit; font:inherit; font-size:.8125rem; text-align:left; background:transparent;
}
.peek:has(.pinned-mark) .peek-select { padding-right:30px; }
.peek-select span { min-width:0; overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
.peek-select:hover span,.stack .day-name:hover { text-decoration:underline; text-underline-offset:2px; }
.peek-select:focus-visible { outline-offset:-2px; }
.peek time { flex:none; color:var(--date-muted); font-size:.6875rem; }
.peek > .item-pin-slot { width:24px; height:var(--peek-row); min-height:0; margin-right:3px; }

.stack .day-face { display:flex; padding:0 50px; text-align:center; }
.stack .day-content { display:flex; flex:1; flex-direction:column; justify-content:center; min-width:0; padding:8px 0; }
.stack .day-name { margin:0 auto; font-size:1.125rem; }
.stack .day-content:not(.expanded) .day-name span { display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:2; overflow:hidden; }
.stack .day-content:not(.expanded) .day-labels { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.stack .day-content:not(.expanded) .day-labels .project-user-tag { display:inline; white-space:nowrap; }
/* 展开时仅前卡撑高舞台。位移不占文档流，底部补足堆叠露出的高度。 */
.stack .day-stage:has(.expanded) { height:auto; padding-bottom:var(--peek-height); }
.stack .day-face:has(.expanded) { position:relative; height:auto; min-height:var(--face-height); }
.stack .expanded { padding-block:6px; }
.stack .day-count { margin-top:7px; }
.stack .days { justify-content:center; }
.stack .days b { font-size:2.375rem; line-height:1.08; }
.stack .day-actions { justify-content:center; flex:none; }
.stack .day-actions button { min-height:34px; }

.prev,.next {
  position:absolute; z-index:12; top:calc(50% + var(--peek-height) / 2); transform:translateY(-50%);
  display:grid; place-items:center; width:44px; height:44px; min-height:0; padding:0; border-radius:50%;
  background:var(--panel-1); color:var(--date-accent); box-shadow:0 2px 9px #243d3610;
}
.prev { left:5px; }
.next { right:5px; }
.prev svg,.next svg { width:19px; height:19px; fill:none; stroke:currentColor; stroke-width:2; stroke-linecap:round; stroke-linejoin:round; }
.day-navigation { position:relative; display:grid; place-items:center; height:28px; }
.page { margin:0; color:var(--date-muted); font-size:.75rem; }
.all-dates { position:absolute; right:0; padding:5px 3px; font-size:.75rem; }
.date-picker { display:grid; gap:6px; padding:10px 0 0; }
.date-choice {
  display:flex; align-items:center; justify-content:space-between; gap:8px; min-height:44px;
  padding:8px 10px; border:1px solid var(--line); background:var(--panel-1); color:var(--ink); text-align:left;
}
.date-choice[aria-current=date],.date-choice:hover { background:var(--secondary-3); }
.date-choice span { min-width:0; }
.date-choice time { flex:none; color:var(--date-muted); font-size:.75rem; }
</style>
