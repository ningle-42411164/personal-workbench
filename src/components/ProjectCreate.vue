<script setup>
import { computed, nextTick, ref } from 'vue';
import ProjectCard from './ProjectCard.vue';
import { createProject } from '../data/workbenchData.js';

const props = defineProps({
  canEdit: { type: Boolean, required: true },
  availableTags: { type: Array, default: () => [] },
  seed: { type: Object, default: null },
  saveProject: { type: Function, required: true },
});
const emit = defineEmits(['close']);
// 整份创建草稿是独立对象；有输入时关闭先确认放弃，保存成功才成为正式项目。
const initial = { title: props.seed?.title ?? '', tags: [...(props.seed?.tags ?? [])], status: '', startDate: '', dueDate: '', currentSituation: '', nextStep: '' };
const draft = ref(structuredClone(initial));
const tagChoices = computed(() => [...new Set([...props.availableTags, ...initial.tags])]);
const expanded = ref(false);
const error = ref('');
const errorMessage = ref(null);
async function showError(message) {
  error.value = message;
  await nextTick();
  errorMessage.value?.scrollIntoView({ block: 'nearest' });
}
const saving = ref(false);
function requestClose() {
  if (saving.value) return false;
  const changed = JSON.stringify(draft.value) !== JSON.stringify(initial);
  if (changed && !window.confirm('放弃尚未保存的新项目内容？')) return false;
  emit('close');
  return true;
}
defineExpose({ requestClose });
async function save() {
  if (saving.value || !props.canEdit) return;
  if (!draft.value.title.trim()) {
    await showError('请填写项目名称。');
    return;
  }
  saving.value = true;
  try {
    // 两个入口都使用同一个工厂和本机保存事务。
    const { title, ...fields } = draft.value;
    // 事务保存是异步的；收到成功结果后才关闭，不能把 Promise 当作 true。
    if (await props.saveProject(createProject(title, fields, undefined, props.seed?.priority ?? false))) emit('close');
    else await showError('创建未成功，输入已保留，请重试。');
  } catch (cause) {
    await showError(cause.message);
  } finally { saving.value = false; }
}
</script>

<template>
  <ProjectCard title="新增项目" sheet focus-input :request-close="requestClose">
  <form class="category-add-form project-edit" @submit.prevent="save">
    <label>项目名称<input v-model="draft.title" required maxlength="150" :disabled="!canEdit || saving"></label>
    <button type="button" class="project-disclosure" :aria-expanded="expanded" :aria-label="expanded ? '收起详情' : '展开详情、标签和日期'" @click="expanded = !expanded">
      {{ expanded ? '收起详情' : '展开详情、标签和日期' }}<span aria-hidden="true">{{ expanded ? '−' : '＋' }}</span>
    </button>
    <div v-if="expanded" class="project-options">
      <label>当前情况<textarea v-model="draft.currentSituation" rows="3" :disabled="!canEdit || saving"></textarea></label>
      <label>下一步<textarea v-model="draft.nextStep" rows="3" :disabled="!canEdit || saving"></textarea></label>
      <label>状态<select v-model="draft.status" :disabled="!canEdit || saving"><option value="" disabled hidden>选择状态（可留空）</option><option value="active">进行中</option><option value="paused">暂停中</option><option value="done">已完成</option></select></label>
      <fieldset class="project-tag-picker"><legend>用户标签</legend><p v-if="!tagChoices.length" class="empty">当前没有已保存的用户标签。</p><div class="project-choice-list"><label v-for="tag in tagChoices" :key="tag"><input v-model="draft.tags" type="checkbox" :value="tag" :disabled="!canEdit || saving">#{{ tag.replace(/^#+/, '') }}</label></div></fieldset>
      <div class="project-date-fields"><label>开始日期<input v-model="draft.startDate" type="date" :disabled="!canEdit || saving"></label><label>预计截止日期<input v-model="draft.dueDate" type="date" :disabled="!canEdit || saving"></label></div>
    </div>
    <p v-if="error" ref="errorMessage" class="error" role="alert">{{ error }}</p>
    <div class="form-buttons"><button type="button" class="secondary" :disabled="saving" @click="requestClose">取消</button><button :disabled="!canEdit || saving">保存</button></div>
  </form>
  </ProjectCard>
</template>
