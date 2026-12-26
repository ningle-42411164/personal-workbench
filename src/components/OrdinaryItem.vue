<script setup>
import { nextTick, ref, onBeforeUnmount } from 'vue';
import ReminderEditor from './ReminderEditor.vue';
import {activeReminder,canEditReminder} from '../data/reminders.js';
import PinButton from './PinButton.vue';
import ItemDate from './ItemDate.vue';
import PinnedMark from './PinnedMark.vue';
import FavoriteStar from './FavoriteStar.vue';
import { renameItem } from '../data/workbenchData.js';
import { normalizeUserTags } from '../data/userTags.js';
import QuickTagPicker from './QuickTagPicker.vue';

const props = defineProps({
  item: { type: Object, required: true },
  expanded: { type: Boolean, default: false },
  canEdit: { type: Boolean, required: true },
  ellipsis: { type: Boolean, default: false },
  saveItem: { type: Function, required: true },
  availableTags: { type: Array, default: () => [] },
  saveFavorite: Function,
  today: Date,
});
const emit = defineEmits(['expand', 'complete', 'delete', 'editing', 'return-note', 'pin']);
const editing = ref(false);
const draft = ref('');
const draftTags = ref([]), pickerOpen = ref(false), picker = ref(null);
async function togglePicker() {
  pickerOpen.value = !pickerOpen.value;
  await nextTick();
  picker.value?.$el.querySelector('input')?.focus();
}
const inputControl = ref(null);
const error = ref('');
const saving = ref(false);
let editingBase;
const reminderEditor=ref(null),dateEditing=ref(false);
function protectDate(id,base){dateEditing.value=Boolean(base);emit('editing',id,base);}

function formatTime(value) {
  const date = new Date(value);
  const clock = [date.getHours(), date.getMinutes(), date.getSeconds()].map(part => String(part).padStart(2, '0')).join(':');
  return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()} ${clock}`;
}
async function beginEdit() {
  if(reminderEditor.value && !await reminderEditor.value.finishEditing())return;
  draft.value = props.item.title;
  draftTags.value = normalizeUserTags(props.item.tags);
  pickerOpen.value = false;
  editingBase = JSON.parse(JSON.stringify(props.item));
  emit('editing', props.item.id, editingBase);
  error.value = '';
  editing.value = true;
  await nextTick();
  inputControl.value?.focus();
}
async function saveName() {
  if (saving.value) return;
  const name = draft.value.trim();
  if (!name) { error.value = '请填写事项名称。'; return; }
  const tagsChanged = JSON.stringify(draftTags.value) !== JSON.stringify(normalizeUserTags(editingBase.tags));
  const next = renameItem(editingBase, name);
  if (tagsChanged) next.tags = [...draftTags.value];
  // 等本机事务提交再退出编辑；编辑期间外部变化由父组件比较原版本，不能悄悄覆盖。
  saving.value = true;
  try {
    if ((!tagsChanged && name === editingBase.title) || await props.saveItem(next, editingBase)) { editing.value = false; emit('editing', props.item.id, null); }
    else error.value = '保存未完成，输入保留；请核对是否有其他窗口或云端修改。';
  } finally { saving.value = false; }
}
async function toggleDetail(){if(reminderEditor.value && !await reminderEditor.value.finishEditing())return;if(editing.value){await saveName();if(editing.value)return;}emit('expand');}
async function finishEditing(){if(editing.value)await saveName();return !editing.value && (!reminderEditor.value || await reminderEditor.value.finishEditing());}
defineExpose({finishEditing});
function cancelName() { if (!saving.value) { editing.value = false; emit('editing', props.item.id, null); } }
onBeforeUnmount(() => emit('editing', props.item.id, null));
</script>

<template>
  <div class="todo-row ordinary-item" :class="{ 'reminder-active':activeReminder(item), completed: item.done, 'converted-note': item.convertedToId }">
    <!-- 行本身不绑定完成或展开；各控件独立响应，也保留页面原有的卡片外关闭行为。 -->
    <label class="todo-check">
      <input type="checkbox" :checked="Boolean(item.done)" :disabled="!canEdit || editing || dateEditing" :aria-label="`${item.done ? '恢复' : '完成'} ${item.title}`" @click.prevent.stop="emit('complete')">
    </label>
    <div class="todo-summary">
      <button type="button" class="todo-title" :disabled="saving" :aria-expanded="expanded" @click="toggleDetail">
        <span :class="{ 'note-struck': item.convertedToId }">{{ item.title }}</span><span v-if="item.urgent" class="urgent-mark inline-urgent">急需处理</span><span v-for="tag in item.tags" :key="tag" class="project-user-tag">#{{ tag.replace(/^#+/, '') }}</span><span v-if="item.convertedToId" class="recorded-mark">已录入</span><span v-if="ellipsis" class="more-ellipsis" aria-hidden="true">……</span><time v-if="expanded" class="todo-created" :datetime="item.createdAt">（创建于 {{ formatTime(item.createdAt) }}）</time><time v-if="item.done" class="todo-created" :datetime="item.completedAt">（完成于 {{ formatTime(item.completedAt) }}）</time>
      </button>
      <ItemDate v-if="!item.done" :item="item" :today="today" />
      <div v-if="item.priority === true" class="todo-status"><span v-if="item.priority === true" class="urgent-mark">优先处理</span></div>
    </div>
    <FavoriteStar v-if="item.done" :item="item" :disabled="!canEdit || editing || dateEditing || saving" :save-favorite="saveFavorite" />
    <PinButton v-else-if="!item.done && expanded" :item="item"
      :disabled="!canEdit || editing || dateEditing || saving" @pin="emit('pin', $event)" />
    <PinnedMark v-else-if="!item.done" :item="item" />
    <button v-if="item.done" type="button" class="danger delete-button compact-action"
      :disabled="!canEdit || saving" @click="emit('delete')">删除</button>
    <div v-if="expanded && !item.done" class="todo-detail">
      <form v-if="editing" class="ordinary-name-editor" @submit.prevent="saveName">
        <input ref="inputControl" v-model="draft" aria-label="事项名称" maxlength="150" :disabled="!canEdit">
        <div class="light-tags">
          <button v-for="tag in draftTags" :key="tag" type="button" class="secondary" :disabled="saving || !canEdit"
            :aria-label="'移除标签 '+tag" @click="draftTags=draftTags.filter(value => value !== tag)">#{{ tag }} ×</button>
          <button type="button" class="text-button" :aria-expanded="pickerOpen" :disabled="saving || !canEdit"
            @click="togglePicker">{{ pickerOpen ? '收起' : '＋ 标签' }}</button>
        </div>
        <QuickTagPicker v-if="pickerOpen" ref="picker" :available="availableTags" :selected="draftTags"
          :disabled="saving || !canEdit" @select="draftTags.push($event)" />
        <p v-if="error" class="error" role="alert">{{ error }}</p>
        <div class="form-buttons"><button type="button" class="secondary edit-button" :disabled="saving" @click="saveName">编辑</button><button type="button" class="secondary" :disabled="saving" @click="cancelName">取消</button><button :disabled="!canEdit || saving">保存</button></div>
      </form>
      <template v-else>
        <div class="detail-actions"><button v-if="item.type === 'todo' && !item.done" type="button" class="secondary" :disabled="!canEdit || dateEditing" @click="emit('return-note')">退回随笔</button><button type="button" class="text-button danger delete-button" :disabled="!canEdit || dateEditing" @click="emit('delete')">删除</button><button type="button" class="secondary edit-button" :disabled="!canEdit" @click="beginEdit">编辑</button></div>
        <ReminderEditor v-if="canEditReminder(item)" ref="reminderEditor" :item="item" :can-edit="canEdit" :save-item="saveItem" @editing="protectDate" />
        <slot />
      </template>
    </div>
  </div>
</template>
<style scoped>
.light-tags { display:flex; flex-wrap:wrap; gap:4px; align-items:center; }
.light-tags button { max-width:100%; min-height:36px; font-size:13px; padding:4px 6px; overflow-wrap:anywhere; }
</style>
