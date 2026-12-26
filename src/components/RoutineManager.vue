<script setup>
import { computed, nextTick, ref } from 'vue';
import ProjectCard from './ProjectCard.vue';
import RoutineEditor from './RoutineEditor.vue';
import { routineState, scheduleLabel, nextScheduleDate, scheduleDate, pauseRoutine } from '../data/routineSchedule.js';

const props = defineProps({ items:Array, today:Date, canEdit:Boolean, highlighted:String,
  saveItem:Function, deleteItem:Function, complete:Function, undo:Function });
const emit = defineEmits(['close']);
const editing = ref(null), creating = ref(null), error = ref('');
const editors = ref([]);
const fromTitle = ref(false);
const states = ['due','completed','next','paused'];
// 编辑时若云端撤销定时或移入回收，保留原卡和草稿，交由保存时的快照检查拒绝覆盖。
const visibleItems = computed(() => editing.value && !props.items.some(item => item.id === editing.value.id)
  ? [...props.items,editing.value] : props.items);
const rows = computed(() => visibleItems.value.map(item => {
  const state = routineState(item,props.today);
  let label = scheduleLabel(item.schedule);
  if (state === 'next') {
    const next = nextScheduleDate(item.schedule,scheduleDate(item.schedule,props.today));
    label += ' · 下次提醒 ' + Number(next.slice(5,7)) + ' 月 ' + Number(next.slice(-2)) + ' 日';
  } else if (state === 'due') label += ' · 今天提醒';
  else if (state === 'completed') label += ' · 今天已完成';
  return { item, state, label };
}).sort((a,b) => states.indexOf(a.state) - states.indexOf(b.state)));
async function toggleCreate() {
  const resume = creating.value === false;
  creating.value = !creating.value;
  if (resume) {
    await nextTick();
    document.getElementById('create-schedule-title')?.focus({ preventScroll:true });
  }
}
async function toggleEditor(item, viaTitle = false) {
  if (creating.value || !props.canEdit) return;
  const closing = editing.value?.id === item.id;
  // v-for 内同时只挂载一个编辑器。切换前等待原卡保存，失败时保留原输入。
  if (editing.value && !await editors.value[0]?.save()) return;
  if (closing) return;
  await nextTick();
  fromTitle.value = viaTitle;
  editing.value = props.items.find(current => current.id === item.id) ?? null;
}
function requestClose() {
  if (!props.canEdit && (editing.value || creating.value)) return;
  if (editing.value) editing.value = null;
  else if (creating.value) creating.value = null;
  else emit('close');
}
async function act(action) {
  error.value = '';
  if (!await action()) error.value = '操作未完成，请核对最新记录后重试。';
}
</script>
<template>
  <ProjectCard title="定时提醒" sheet :collapsible="!editing && !creating" :request-close="requestClose">
    <section class="schedule-manager">
      <button type="button" class="secondary add-schedule" :disabled="!canEdit || !!editing"
        :aria-expanded="!!creating" @click="toggleCreate">+ 新增定时</button>
      <RoutineEditor v-if="creating!==null" v-show="creating" :can-edit="canEdit" :save-item="saveItem" @close="creating=null"/>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <p v-if="!rows.length && !creating" class="empty">还没有定时提醒</p>
      <article v-for="{item,state,label} in rows" :id="'item-'+item.id" :key="item.id"
        class="schedule-card" :class="[state,{located:highlighted===item.id}]">
        <div class="heading">
          <button type="button" class="schedule-title" :aria-expanded="editing?.id===item.id"
            :disabled="!canEdit || creating" @click="toggleEditor(item,true)">
            <span v-if="state==='completed'">✓ </span>{{ item.title }}
          </button>
          <button v-if="state==='due'" type="button" :disabled="!canEdit || editing?.id===item.id" @click="act(()=>complete(item))">本次完成</button>
          <button v-else-if="state==='completed'" type="button" class="light" :disabled="!canEdit || editing?.id===item.id" @click="act(()=>undo(item))">撤销</button>
          <span v-else-if="state==='paused'" class="paused-label">已暂停</span>
        </div>
        <RoutineEditor v-if="editing?.id===item.id" ref="editors" :item="editing" :can-edit="canEdit" :from-title="fromTitle"
          :save-item="saveItem" :delete-item="deleteItem" @close="editing=null"/>
        <template v-else>
          <div class="state-label">{{ label }}</div>
          <div class="secondary-actions">
            <button type="button" class="light" :disabled="!canEdit" @click="act(()=>saveItem(pauseRoutine(item,!item.schedule.paused,new Date()),item))">{{ item.schedule.paused ? '恢复' : '暂停' }}</button>
            <span aria-hidden="true">·</span>
            <button type="button" class="light" :disabled="!canEdit || creating" @click="toggleEditor(item)">编辑</button>
            <button type="button" class="light danger" :disabled="!canEdit" @click="deleteItem(item)">删除</button>
          </div>
        </template>
      </article>
    </section>
  </ProjectCard>
</template>
<style scoped>
.schedule-manager { padding:14px 0 max(18px,env(safe-area-inset-bottom)); }
.add-schedule { display:block; margin-left:auto; font-size:14px; }
.schedule-card { margin-top:12px; border:1px solid var(--line); border-radius:12px; padding:12px 12px 4px; background:var(--panel); }
.schedule-card .routine-editor { margin:0; padding:0 0 8px; border:none; background:transparent; }
.due { background:var(--warning-bg); border-color:var(--reminder-border); border-left:3px solid var(--warning); }
.heading { display:flex; gap:10px; align-items:center; justify-content:space-between; }
.schedule-title[aria-expanded=true] ~ * { visibility:hidden; }
.schedule-title { flex:1; min-width:0; min-height:36px; margin-block:-6px; padding:6px 0; background:transparent; color:inherit; font-weight:500; font-size:16px; text-align:left; overflow-wrap:anywhere; }
.heading button:not(.schedule-title),.paused-label { flex:none; font-size:13px; }
.heading button:not(.schedule-title) { min-height:36px; padding:6px 12px; }
.paused-label { background:var(--secondary); padding:4px 8px; border-radius:6px; color:var(--muted); }
.paused .schedule-title { color:var(--completed); }
.state-label { color:var(--muted); margin:5px 0; font-size:13px; }
.due .state-label { color:var(--warning); }
.completed .state-label,.completed .schedule-title span { color:var(--positive); }
.secondary-actions { display:flex; align-items:center; gap:8px; color:var(--completed-2); }
.light { background:transparent; color:var(--primary); padding:4px 0; font-size:13px; min-height:36px; }
.light.danger { margin-left:auto; padding-left:16px; color:var(--danger); }
.located { outline:2px solid var(--primary); outline-offset:2px; }
</style>
