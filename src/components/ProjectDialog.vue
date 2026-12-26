<script setup>
import { ref } from 'vue';
import ProjectDetail from './ProjectDetail.vue';
import QuickHelp from './QuickHelp.vue';
import ProjectCard from './ProjectCard.vue';
const props = defineProps({ project: { type: Object, required: true }, canEdit: { type: Boolean, required: true }, saveProject: { type: Function, required: true }, saveFavorite: { type: Function, required: true }, deleteProject: { type: Function, required: true }, availableTags: { type: Array, default: () => [] } });
const emit = defineEmits(['close', 'pin']);
const detail = ref(null);
const closing = ref(false);
async function saveBeforeLeave() { return !closing.value && await detail.value?.saveBeforeLeave() !== false; }
async function requestClose() {
  if (closing.value) return;
  if (!await saveBeforeLeave()) return;
  closing.value = true;
  emit('close');
}
defineExpose({ saveBeforeLeave });
</script>

<template>
  <ProjectCard title="项目详情" collapsible :request-close="requestClose">
    <template #hint><QuickHelp label="项目编辑提示" below>修改后切换字段或关闭会先保存<br>保存失败时保留输入<br>点“取消”只放弃当前未提交修改</QuickHelp></template>
      <ProjectDetail ref="detail" :project="props.project" :can-edit="canEdit" :available-tags="availableTags" :save-project="saveProject" :save-favorite="saveFavorite" :delete-project="deleteProject" @pin="emit('pin', $event)" @close="requestClose" />

  </ProjectCard>
</template>
