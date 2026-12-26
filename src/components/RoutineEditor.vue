<script setup>
import { ref, computed, onMounted } from 'vue';
import { browserTimeZone, isoDay, scheduleDate, setSchedule, weekdays } from '../data/routineSchedule.js';
import { createRoutine } from '../data/workbenchData.js';

const props = defineProps({ item:Object, canEdit:Boolean, saveItem:Function, deleteItem:Function, fromTitle:Boolean });
const emit = defineEmits(['close']);
const title = ref(props.item?.title ?? ''), field = ref(null), error = ref(''), busy = ref(false);
const rule = props.item?.schedule;
const timeZone = rule?.timeZone ?? browserTimeZone();
const date = scheduleDate({timeZone},new Date());
const choices = { permanent:'常驻', daily:'每天', weekly:'每周', monthly:'每月' };
if (!props.item) delete choices.permanent;
const frequency = ref(rule?.frequency ?? (props.item ? 'permanent' : 'weekly'));
const days = ref(rule?.days?.slice() ?? [isoDay(date)]);
const dayOfMonth = ref(rule?.dayOfMonth ?? Number(date.slice(-2)));
const hint = computed(() => ({29:'平年 2 月不提醒',30:'2 月不提醒',31:'2、4、6、9、11 月不提醒'})[dayOfMonth.value]);
function toggle(day) {
  error.value = '';
  days.value = days.value.includes(day) ? days.value.filter(d => d !== day) : [...days.value,day].sort((a,b)=>a-b);
}
async function save() {
  if (busy.value || !props.canEdit) return false;
  const name = title.value.trim();
  if (!name) { error.value = '请填写名称。'; field.value.focus(); return false; }
  if (frequency.value === 'weekly' && !days.value.length) { error.value = '请至少选择一天。'; return false; }
  const nextRule = frequency.value === 'permanent' ? null : { frequency:frequency.value, timeZone,
    ...(frequency.value === 'weekly' ? {days:days.value.slice()} : {}),
    ...(frequency.value === 'monthly' ? {dayOfMonth:dayOfMonth.value} : {}) };
  const now = new Date();
  const { remark, ...base } = props.item ?? createRoutine(name,now.toISOString());
  const next = setSchedule({...base,title:name},nextRule,now);
  busy.value = true;
  try {
    if (await props.saveItem(next,props.item)) { emit('close'); return true; }
    error.value = '保存未完成，输入已保留，请核对最新记录。';
    return false;
  } finally { busy.value = false; }
}
async function remove() { if (await props.deleteItem(props.item)) emit('close'); }
onMounted(() => {
  // 手机点标题只展开，避免软键盘顶走原触点。点「编辑」或新增仍直接输入。
  if (!props.fromTitle || !window.matchMedia('(pointer: coarse)').matches) field.value.focus();
});
defineExpose({save});
</script>
<template>
  <form class="routine-editor" @input="error=''" @submit.prevent="save" @keydown.esc.prevent.stop="!$event.isComposing && !busy && $emit('close')">
    <label>名称<input ref="field" :id="!item ? 'create-schedule-title' : item.schedule ? 'schedule-title' : 'routine-title'" v-model="title"
      maxlength="150" placeholder="提醒我做什么" :disabled="!canEdit" @keydown.enter="$event.isComposing && $event.preventDefault()"></label>
    <div class="frequencies" :class="{creating:!item}" role="group" aria-label="提醒周期">
      <button v-for="(label,key) in choices" :key="key" type="button" :disabled="busy" :aria-pressed="frequency===key" @click="frequency=key; error=''">{{ label }}</button>
    </div>
    <div v-if="frequency==='weekly'" class="weekdays" role="group" aria-label="星期">
      <button v-for="(day,i) in weekdays" :key="day" type="button" :disabled="busy" :aria-label="'周'+day" :aria-pressed="days.includes(i+1)" @click="toggle(i+1)">{{ day }}</button>
    </div>
    <template v-if="frequency==='monthly'">
      <label class="month">每月<select v-model.number="dayOfMonth" :disabled="busy" aria-label="每月日号"><option v-for="n in 31" :key="n" :value="n">{{ n }} 号</option></select></label>
      <div v-if="hint" class="month-hint">{{ hint }}</div>
    </template>
    <p v-if="error" role="alert" class="error">{{ error }}</p>
    <div class="editor-actions">
      <button v-if="item" type="button" class="text-button danger delete-button" :disabled="!canEdit" @click="remove">删除</button>
      <div><button type="button" class="secondary" :disabled="busy" @click="$emit('close')">取消</button>
        <button :disabled="!canEdit || busy">保存</button></div>
    </div>
  </form>
</template>
<style scoped>
.routine-editor input { font-size:16px; }
.frequencies, .weekdays { display:grid; }
.frequencies { grid-template-columns:repeat(4,1fr); gap:2px; padding:3px; border-radius:10px; background:var(--secondary); }
.creating { grid-template-columns:repeat(3,1fr); }
.frequencies button,.weekdays button { padding:0; background:transparent; color:var(--muted); min-height:40px; font-size:14px; font-weight:400; }
.frequencies [aria-pressed=true] { color:var(--primary); background:var(--panel); box-shadow:0 1px 4px #13291f1c; }
.weekdays { grid-template-columns:repeat(7,1fr); gap:6px; margin-top:12px; }
.weekdays button { border-radius:10px; border:1px solid var(--line); }
.weekdays [aria-pressed=true] { color:var(--primary-ink); background:var(--primary); border-color:var(--primary); }
.month { display:flex; align-items:center; gap:10px; }
.month select { width:auto; min-width:96px; font-size:16px; padding:9px; }
.month-hint { border-left:3px solid var(--warning); background:var(--warning-bg); color:var(--warning); padding:8px 10px; border-radius:0 8px 8px 0; font-size:12.5px; line-height:1.6; }
.editor-actions { display:flex; justify-content:space-between; align-items:center; margin-top:12px; }
.editor-actions div { margin-left:auto; display:flex; gap:8px; }
.editor-actions button { min-height:40px; font-size:14px; }
</style>
