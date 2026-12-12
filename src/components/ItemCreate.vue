<script setup>
import { ref } from 'vue';
import ProjectCard from './ProjectCard.vue';
import ImportantDateForm from './ImportantDateForm.vue';
import { typeLabels } from '../data/searchItems.js';
import { createImportantDate, createNote, createRoutine, createSimpleItem, createTodo, isCalendarDate } from '../data/workbenchData.js';

const props = defineProps({ type: String, inline: Boolean, canEdit: Boolean, saveItem: Function });
const emit = defineEmits(['close']);
const label = typeLabels[props.type];
const title = ref('');
const targetDate = ref('');
const error = ref('');
const saving = ref(false);

function onKey(event) {
  if (event.isComposing || event.keyCode === 229) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    if (!saving.value) emit('close');
  } else if (event.key === 'Enter' && event.target.tagName === 'INPUT') {
    event.preventDefault();
    save();
  }
}

function requestClose() {
  if (saving.value) return;
  if ((title.value || targetDate.value) && !window.confirm(`放弃尚未保存的${label}？`)) return;
  emit('close');
}

function buildItem() {
  const name = title.value.trim();
  if (!name) throw new Error(`请填写${label}内容。`);
  switch (props.type) {
    case 'importantDate':
      if (!isCalendarDate(targetDate.value)) throw new Error('请选择有效的目标日期。');
      return createImportantDate(name, targetDate.value);
    case 'routine': return createRoutine(name);
    case 'todo': return createTodo(name, false);
    case 'note': return createNote(name);
    default: return createSimpleItem(props.type, name);
  }
}

async function save() {
  if (saving.value || !props.canEdit) return;
  saving.value = true;
  try {
    const item = buildItem();
    if (await props.saveItem(item)) emit('close');
    else error.value = '保存失败，输入已保留，请重试。';
  } catch (cause) {
    error.value = cause.message;
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <form v-if="inline" class="inline-create" @submit.prevent="save" @keydown="onKey">
    <input :id="'add-' + type" v-model="title" maxlength="150" :disabled="!canEdit || saving"
      :aria-label="label + '内容'" :placeholder="'添加' + label" enterkeyhint="done">
    <button :disabled="!canEdit || saving">保存</button>
    <button type="button" class="secondary" :disabled="saving" @click="emit('close')">取消</button>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
  </form>
  <ProjectCard v-else :sheet="type === 'importantDate'" :title="'新增' + label" focus-input :request-close="requestClose">
    <ImportantDateForm v-if="type === 'importantDate'" prefix="important"
      v-model:title="title" v-model:target-date="targetDate" :can-edit="canEdit && !saving"
      :error="error" @save="save" @cancel="requestClose" />
    <form v-else class="item-create" @submit.prevent="save">
      <label :for="'add-' + type">{{ label }}内容</label>
      <input :id="'add-' + type" v-model="title" maxlength="150" :disabled="!canEdit || saving"
        :placeholder="type === 'routine' ? '添加一条日常提醒' : '写点什么…'">
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <div class="form-buttons">
        <button type="button" class="secondary" :disabled="saving" @click="requestClose">取消</button>
        <button :disabled="!canEdit || saving">保存</button>
      </div>
    </form>
  </ProjectCard>
</template>
