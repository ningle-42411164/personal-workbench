<script setup>
import { ref, watch } from 'vue';
import { reminderText } from '../data/reminders.js';
import { scheduleLabel } from '../data/routineSchedule.js';
defineProps({ item:Object, today:Date, remaining:Number, canEdit:Boolean });
defineEmits(['acknowledge','complete']);
const card = ref(null);
watch(card, (node, previous, cleanup) => {
  if (!node) return;
  const measure = () => document.documentElement.style.setProperty('--reminder-space', (node.getBoundingClientRect().height + 10) + 'px');
  const observer = new ResizeObserver(measure);
  observer.observe(node);
  measure();
  cleanup(() => {
    observer.disconnect();
    document.documentElement.style.removeProperty('--reminder-space');
  });
}, {flush:'post'});
</script>
<template>
  <Teleport to="body">
    <aside v-if="item" ref="card" class="reminder-banner" :aria-label="item.schedule ? '定时提醒' : '日期提醒'" role="status">
      <div class="heading"><strong>{{ item.title }}</strong><span v-if="remaining">还有 {{ remaining }} 条</span></div>
      <div v-if="item.schedule" class="subtitle">定时 · 今天 · {{ scheduleLabel(item.schedule) }}</div>
      <div v-else class="subtitle">日期 · {{ item.reminder.date }} · {{ reminderText(item,today) }}</div>
      <div class="actions">
        <button v-if="item.schedule" type="button" :disabled="!canEdit" @click="$emit('complete',item)">本次完成</button>
        <button type="button" :class="item.schedule ? 'acknowledge' : 'secondary'" @click="$emit('acknowledge')">知道了</button>
      </div>
    </aside>
  </Teleport>
</template>
<style scoped>
.reminder-banner {
  position:fixed; right:16px; bottom:calc(14px + env(safe-area-inset-bottom)); z-index:11;
  width:min(360px, calc(100vw - 32px)); box-sizing:border-box; display:grid; gap:10px;
  padding:13px 13px 11px; border:1px solid var(--reminder-border); border-radius:12px;
  background:var(--warning-bg); box-shadow:0 5px 24px #30281026;
}
.heading { display:flex; justify-content:space-between; gap:10px; align-items:baseline; }
.heading strong { font-size:16px; font-weight:600; overflow-wrap:anywhere; display:-webkit-box; -webkit-line-clamp:3; -webkit-box-orient:vertical; overflow:hidden; }
.heading span { font-size:12px; opacity:.7; white-space:nowrap; }
.subtitle { font-size:12px; color:var(--warning); opacity:.78; }
.actions { display:grid; grid-template-columns:1fr 1fr; gap:8px; }
.actions button { min-height:44px; padding:8px; }
.acknowledge { background:transparent; border:1px solid var(--reminder-border); color:var(--warning); }
.secondary { grid-column:1/-1; }
@media (max-width:480px) {
  .reminder-banner { left:12px; right:12px; width:auto; border-radius:16px; }
}
</style>
