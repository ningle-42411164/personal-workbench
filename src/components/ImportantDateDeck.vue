<script setup>
import { computed, nextTick, ref, watch } from 'vue';
import PinnedMark from './PinnedMark.vue';
import ProjectCard from './ProjectCard.vue';
import { daysUntil } from '../data/workbenchData.js';

const props = defineProps({ items: Array, today: Date, canEdit: Boolean, highlighted: String });
const emit = defineEmits(['delete', 'edit']);
const maxVisible = 7;
const deck = ref(null);
const selected = ref(null);
const detail = ref(null);
const showAll = ref(false);
const windowStart = ref(0);

const count = computed(() => props.items.length);
const index = computed(() => Math.max(0, props.items.findIndex(item => item.id === selected.value)));
const stacked = computed(() => count.value >= 3);
const hasOverflow = computed(() => count.value > maxVisible);
const current = computed(() => props.items[index.value]);
const visible = computed(() => stacked.value ? [current.value] : props.items);
const relative = delta => props.items[(index.value + delta + count.value) % count.value];

watch([index, count], ([position, length]) => {
  const start = Math.min(windowStart.value, position, Math.max(0, length - maxVisible));
  windowStart.value = Math.max(start, position - maxVisible + 1);
});
watch(hasOverflow, overflow => { if (!overflow) showAll.value = false; });

const previews = computed(() => {
  if (!stacked.value) return [];
  if (count.value === 3) return [relative(1), relative(2)];
  return props.items.slice(windowStart.value, windowStart.value + maxVisible)
    .filter(item => item.id !== current.value.id);
});
const stackSize = computed(() => {
  if (!stacked.value) return;
  const rows = Math.min(count.value, maxVisible) - 1;
  const height = count.value === 3 ? 96 : Math.min(44 * rows, 146);
  return { '--peek-height': height + 'px', '--peek-row': height / rows + 'px' };
});

function select(item) {
  selected.value = item.id;
  detail.value = null;
}
function closeAll() { showAll.value = false; }
function selectFromList(item) {
  select(item);
  closeAll();
}
function selectPeek(item, event) {
  select(item);
  if (event.detail === 0) nextTick(() => deck.value?.querySelector('.day-name')?.focus({ preventScroll: true }));
}
// 搜索只切换前卡，不保存或调整顺序。
defineExpose({
  locate(id) {
    const item = props.items.find(value => value.id === id);
    if (item && stacked.value) select(item);
  }
});
const remaining = item => daysUntil(item.targetDate, props.today);

let animation;
async function step(delta) {
  select(relative(delta));
  await nextTick();
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  animation?.cancel();
  animation = deck.value?.querySelector('.day-summary')?.animate?.(
    [{ transform: `translateX(${delta * 17}px)`, opacity: .55 }, { transform: 'translateX(0)', opacity: 1 }],
    { duration: 160, easing: 'ease-out' }
  );
  // 连续切换时会取消上一段动画，浏览状态已经更新。
  animation?.finished.catch(() => {});
}

function navigate(event) {
  if (!stacked.value || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  event.preventDefault();
  if (event.target.closest('.peek')) deck.value?.focus({ preventScroll: true });
  step(event.key === 'ArrowLeft' ? -1 : 1);
}

let swipe = null;
let suppressClick = false;
function pointerStart(event) {
  if (!stacked.value || !event.isPrimary || event.button !== 0) return;
  suppressClick = false;
  if (event.target.closest('.prev, .next, .day-actions')) return;
  swipe = { id: event.pointerId, x: event.clientX, y: event.clientY, captured: false };
}
function horizontalDistance(event) {
  const dx = event.clientX - swipe.x;
  const dy = event.clientY - swipe.y;
  return Math.abs(dx) > Math.abs(dy) * 1.25 ? dx : 0;
}
function pointerMove(event) {
  if (swipe?.id !== event.pointerId || swipe.captured || Math.abs(horizontalDistance(event)) < 10) return;
  swipe.captured = true;
  event.currentTarget.setPointerCapture(event.pointerId);
}
function pointerEnd(event) {
  if (swipe?.id !== event.pointerId) return;
  const distance = horizontalDistance(event);
  const switched = Math.abs(distance) >= 36;
  suppressClick = swipe.captured || switched;
  swipe = null;
  if (switched) step(distance < 0 ? 1 : -1);
}
function pointerCancel(event) {
  if (swipe?.id === event.pointerId) swipe = null;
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
    <div v-if="stacked" class="peek-stack">
      <div v-for="(item, position) in previews" :key="item.id" class="peek"
        :style="{ '--peek-inset': (previews.length - position) * (count === 3 ? 7 : 3) + 'px' }">
        <button type="button" class="peek-select" :title="item.title" @click="selectPeek(item, $event)">
          <span>{{ item.title }}</span><time v-if="count === 3" :datetime="item.targetDate">{{ item.targetDate }}</time>
        </button>
        <PinnedMark :item="item" />
      </div>
    </div>

    <article v-for="item in visible" :key="stacked ? 'active' : item.id" :id="'item-' + item.id"
      :class="{ located: highlighted === item.id }" class="day-face"
      @pointerdown="pointerStart" @pointermove="pointerMove" @pointerup="pointerEnd"
      @pointercancel="pointerCancel" @lostpointercapture.self="pointerCancel" @pointerleave="pointerLeave" @click.capture="guardClick">
      <div class="day-content" :class="{ expanded: detail === item.id }">
        <div class="day-summary">
          <button type="button" class="day-name" :aria-expanded="detail === item.id"
            @click="detail = detail === item.id ? null : item.id"><span>{{ item.title }}</span></button>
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
          <button type="button" class="text-button danger" :disabled="!canEdit" @click="emit('delete', item.id)">删除</button>
        </div>
      </div>
      <PinnedMark :item="item" />
      <template v-if="stacked">
        <button type="button" class="prev" aria-label="上一个重要日" @click="step(-1)">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 5-7 7 7 7"/></svg>
        </button>
        <button type="button" class="next" aria-label="下一个重要日" @click="step(1)">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 5 7 7-7 7"/></svg>
        </button>
      </template>
    </article>

    <div v-if="stacked" class="day-navigation">
      <small class="page" role="status">{{ index + 1 }} / {{ count }}</small>
      <button v-if="hasOverflow" type="button" class="all-dates text-button" aria-haspopup="dialog"
        @click="showAll = true">全部 {{ count }} 个</button>
    </div>
    <ProjectCard v-if="showAll" :title="`全部重要日 · ${count} 个`" :request-close="closeAll">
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
.day-face,.peek { box-sizing:border-box; min-width:0; border:1px solid transparent; color:var(--date-ink); overflow-wrap:anywhere; }
.day-face { position:relative; min-height:164px; padding:16px; border-radius:14px; text-align:left; background:var(--date-fill); }
.day-actions { display:flex; flex-wrap:wrap; gap:8px; }
.day-name { display:block; max-width:100%; padding:0; color:inherit; background:transparent; font-size:1.0625rem; line-height:1.35; text-align:inherit; overflow-wrap:anywhere; }
.day-face time,.day-face small { display:block; margin:0; color:var(--date-muted); font-size:.75rem; }
.day-face time { margin-top:5px; }
.day-count { margin-top:16px; }
.days { display:flex; align-items:baseline; gap:5px; color:var(--date-accent); font-size:.875rem; }
.days b { font-size:2.125rem; line-height:1.2; }
.day-face .project-user-tag { max-width:100%; white-space:normal; overflow-wrap:anywhere; }
.day-face > .item-pin-slot { position:absolute; top:0; right:0; }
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

.stack { display:grid; height:354px; grid-template-columns:minmax(0,1fr); grid-template-rows:var(--peek-height) minmax(0,1fr) 28px; }
.peek-stack { display:flex; flex-direction:column; }
.peek {
  display:flex; align-items:center; gap:4px; flex:0 0 var(--peek-row); min-height:0;
  margin:0 var(--peek-inset); padding:0; border-color:var(--line); border-radius:13px 13px 0 0;
  border-bottom:0; text-align:left; background:var(--date-fill); font-size:.8125rem;
}
.peek-select {
  display:flex; align-items:center; justify-content:space-between; gap:8px; flex:1; min-width:0;
  align-self:stretch; padding:0 9px 0 12px; color:inherit; font:inherit; text-align:left; background:transparent;
}
.peek-select span { min-width:0; overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
.peek-select:hover span,.stack .day-name:hover { text-decoration:underline; text-underline-offset:2px; }
.peek-select:focus-visible { outline-offset:-2px; }
.peek time { flex:none; color:var(--date-muted); font-size:.6875rem; }
.peek > .item-pin-slot { width:24px; min-height:0; flex:none; margin-right:3px; }
.peek > .item-pin-slot:empty { display:none; }

.stack .day-face {
  display:flex; min-height:0; padding:0 50px; border-color:var(--line);
  text-align:center; touch-action:pan-y pinch-zoom; user-select:none;
}
.stack .day-content { display:flex; flex:1; flex-direction:column; justify-content:center; min-width:0; padding:8px 0; }
.stack .day-name { margin:0 auto; font-size:1.125rem; }
.stack .day-content:not(.expanded) .day-name span { display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:2; overflow:hidden; }
.stack .day-content:not(.expanded) .day-labels { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.stack .day-content:not(.expanded) .day-labels .project-user-tag { display:inline; white-space:nowrap; }
.stack .expanded .day-summary { min-height:0; overflow:auto; overscroll-behavior:contain; }
.stack .day-count { margin-top:7px; }
.stack .days { justify-content:center; }
.stack .days b { font-size:2.375rem; line-height:1.08; }
.stack .day-actions { justify-content:center; flex:none; }
.stack .day-actions button { min-height:34px; }

.prev,.next {
  position:absolute; top:50%; transform:translateY(-50%); display:grid; place-items:center;
  width:44px; height:44px; min-height:0; padding:0; border-radius:50%;
  background:var(--panel-1); color:var(--date-accent); box-shadow:0 2px 9px #243d3610;
}
.prev { left:5px; }
.next { right:5px; }
.prev svg,.next svg { width:19px; height:19px; fill:none; stroke:currentColor; stroke-width:2; stroke-linecap:round; stroke-linejoin:round; }
.day-navigation { position:relative; display:grid; place-items:center; }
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
