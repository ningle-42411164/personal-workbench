<script setup>
import { ref } from 'vue';
import ProjectCard from './ProjectCard.vue';
const props = defineProps({ rules: Array, available: Array, saveRules: Function, inline: Boolean });
const emit = defineEmits(['close']);
const keyword = ref(''), tag = ref(''), error = ref('');
const saving = ref(false);
async function save(rules) {
  if (saving.value) return false;
  saving.value = true;
  try { await props.saveRules(rules); error.value = ''; return true; }
  catch (failure) { error.value = failure.message || '规则未保存，请检查本机存储。'; return false; }
  finally { saving.value = false; }
}
async function add() {
  const word = keyword.value.trim();
  if (!word || !props.available.includes(tag.value)) return;
  if (props.rules.some(rule => rule.keyword === word && rule.tag === tag.value)) { error.value = '已有相同规则。'; return; }
  if (await save([...props.rules, { keyword: word, tag: tag.value }])) { keyword.value = ''; tag.value = ''; }
}
</script>
<template>
  <component :is="inline ? 'section' : ProjectCard" v-bind="inline ? {} : { title:'标签自动匹配', requestClose:() => !saving && emit('close') }">
    <p v-if="inline">自定义匹配规则</p>
    <ul class="tag-rule-list"><li v-for="(rule,index) in rules" :key="rule.keyword + ':' + rule.tag"><span>标题含「{{ rule.keyword }}」 → #{{ rule.tag }}</span><button type="button" class="text-button" :aria-label="`删除规则 ${rule.keyword} ${rule.tag}`" @click="save(rules.filter((_,i) => i !== index))">删除</button></li></ul>
    <p v-if="!rules.length" class="empty">还没有匹配规则。</p>
    <form class="project-edit" @submit.prevent="add">
      <label>标题含关键词<input v-model="keyword" required maxlength="150"></label>
      <label>预选标签<select v-model="tag" required><option disabled value="">选择已有标签</option><option v-for="option in available" :key="option" :value="option">{{ option }}</option></select></label>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <div class="form-buttons"><button :disabled="saving || !keyword.trim() || !tag">添加规则</button></div>
    </form>
  </component>
</template>
