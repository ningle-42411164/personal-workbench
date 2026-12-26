<script setup>
import { ref, watch, onMounted, onBeforeUnmount } from 'vue';
const props = defineProps({ tags: Array, suggested: Array, manual: Array, disabled: Boolean });
defineEmits(['remove']);
const row = ref(null);
let observer;
function edges() {
  const el = row.value;
  if (!el) return;
  el.classList.toggle('more-left', el.scrollLeft > 1);
  el.classList.toggle('more-right', el.scrollWidth - el.scrollLeft - el.clientWidth > 1);
}
onMounted(() => {
  observer = new ResizeObserver(edges);
  observer.observe(row.value);
  edges();
});
onBeforeUnmount(() => observer.disconnect());
watch(() => props.tags, (tags, previous) => {
  const added = tags.filter(tag => !previous.includes(tag));
  if (added.length) row.value.scrollLeft = added.some(tag => props.manual.includes(tag)) ? row.value.scrollWidth : 0;
  edges();
}, { flush:'post' });
function wheel(event) {
  const el = row.value;
  if (event.deltaX || event.ctrlKey || el.scrollWidth <= el.clientWidth) return;
  const before = el.scrollLeft;
  el.scrollLeft += event.deltaY;
  if (before !== el.scrollLeft) event.preventDefault();
}
</script>
<template>
  <div ref="row" class="quick-tag-selection" role="group" aria-label="本次记录标签" @scroll="edges" @wheel="wheel">
    <TransitionGroup name="bubble" @after-leave="edges">
      <span v-for="tag in tags" :key="tag" class="tag-bubble" :class="{suggested:suggested.includes(tag)}">
        <span class="bubble-name" :title="tag">#{{ tag }}</span>
        <button type="button" class="bubble-remove" :disabled="disabled" :aria-label="'移除标签 ' + tag" @click="$emit('remove',tag)">×</button>
      </span>
    </TransitionGroup>
  </div>
</template>
<style scoped>
.quick-tag-selection {
  display:flex; flex:1 1 0; min-width:0; align-items:center; gap:5px; height:44px;
  overflow-x:auto; overflow-y:hidden; overscroll-behavior-x:contain;
  scroll-snap-type:x proximity; scrollbar-width:none;
  mask-image:linear-gradient(to right,transparent,black var(--left,0px),black calc(100% - var(--right,0px)),transparent);
}
.quick-tag-selection::-webkit-scrollbar { display:none; }
.more-right { --right:14px; }
.more-left { --left:14px; }
.tag-bubble {
  display:inline-flex; flex:none; align-items:center; scroll-snap-align:start;
  height:28px; max-width:min(96px,100%); border-radius:14px; white-space:nowrap;
  background:var(--secondary); color:var(--primary); font-size:13px;
}
.suggested { outline:1px dashed #244d4366; outline-offset:-1px; }
:root[data-theme="dark"] .suggested { outline-color:var(--primary); }
.bubble-name { overflow:hidden; text-overflow:ellipsis; padding-left:7px; min-width:0; line-height:28px; }
.bubble-remove {
  flex:0 0 21px; height:44px; min-height:44px; padding:0 4px 0 0; position:relative;
  background:transparent; color:var(--muted-2); font:inherit; font-size:14px;
}
.bubble-remove::before { position:absolute; content:""; inset:0 0 0 -4px; }
.bubble-remove:focus-visible { outline:2px solid var(--primary); outline-offset:-4px; }
.bubble-remove:active { color:var(--danger); }
@media (prefers-reduced-motion:no-preference) {
  .bubble-enter-active { transition:opacity .16s, transform .16s; }
  .bubble-leave-active { transition:opacity .12s, transform .12s; pointer-events:none; }
  .bubble-enter-from,.bubble-leave-to { opacity:0; transform:scale(.92); }
}
</style>
