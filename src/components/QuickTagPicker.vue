<script setup>
import { computed, ref } from 'vue';
import { normalizeUserTags } from '../data/userTags.js';
import { tagError } from '../data/quickTags.js';

const props = defineProps({ available: Array, selected: Array, manage: Boolean, disabled: Boolean });
const emit = defineEmits(['select','manage']);
const query = ref('');
const fullTag = computed(() => normalizeUserTags([query.value])[0] ?? '');
const results = computed(() => {
  const matches = props.available.filter(tag => !props.selected.includes(tag) && tag.toLowerCase().includes(fullTag.value.toLowerCase()));
  return fullTag.value ? matches : matches.slice(0,3);
});
const error = computed(() => props.selected.length >= 30 ? '最多选择 30 个标签。' : fullTag.value && tagError(fullTag.value));
const canCreate = computed(() => fullTag.value && !props.available.includes(fullTag.value) && !props.selected.includes(fullTag.value));
function select(tag) {
  if (!tag || error.value || tagError(tag) || props.disabled) return;
  emit('select', tag);
  query.value = '';
}
function enter(event) {
  if (event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  if (fullTag.value && !props.selected.includes(fullTag.value)) select(fullTag.value);
}
</script>
<template>
  <div class="quick-tag-picker">
    <div class="pick-top">
      <input v-model="query" type="search" aria-label="输入或查找标签" placeholder="输入或查找标签" maxlength="60" autocomplete="off" @keydown.enter.stop="enter">
      <button v-if="manage" type="button" class="text-button" :disabled="disabled" @click="$emit('manage')">管理标签</button>
    </div>
    <p v-if="error" role="alert" class="error">{{ error }}</p>
    <div v-else class="tag-results">
      <button v-if="canCreate" type="button" class="secondary" :disabled="disabled"
        :aria-label="'将「'+fullTag+'」加入本次草稿'" @click="select(fullTag)">新建 #{{ fullTag }}</button>
      <span v-if="selected.includes(fullTag)">已选 #{{ fullTag }}</span>
      <button v-for="tag in results" :key="tag" type="button" class="secondary" :disabled="disabled || !!tagError(tag)" @click="select(tag)">#{{ tag }}</button>
    </div>
  </div>
</template>
<style scoped>
.pick-top { display:flex; gap:8px; align-items:center; }
.pick-top input { min-width:0; flex:1; margin:0; padding:10px; font-size:16px; }
.pick-top button { flex:none; }
.tag-results { display:flex; flex-wrap:wrap; align-items:center; gap:5px; margin:4px 0; font-size:13px; color:var(--muted); overflow-wrap:anywhere; }
button { font-size:14px; min-height:40px; padding:5px 8px; max-width:100%; overflow-wrap:anywhere; }
</style>
