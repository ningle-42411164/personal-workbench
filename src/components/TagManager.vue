<script setup>
import { computed, nextTick, ref } from 'vue';
import { normalizeUserTags } from '../data/userTags.js';
import { tagError } from '../data/quickTags.js';
import TagRuleSettings from './TagRuleSettings.vue';

const props = defineProps({
  catalog: Object, settings: Object, revision: Number, disabled: Boolean,
  changeTag: Function, saveRules: Function,
});
const emit = defineEmits(['back']);
const query = ref(''), source = ref(''), action = ref(''), target = ref(''), error = ref('');
const rulesOpen = ref(false), review = ref(null), cancel = ref(null);
const matches = computed(() => {
  const keyword = normalizeUserTags([query.value])[0]?.toLowerCase() ?? '';
  return props.catalog.sorted.filter(tag => tag.toLowerCase().includes(keyword));
});
function choose(mode = '') {
  action.value = mode;
  target.value = mode === '改名' ? source.value : '';
  error.value = '';
  review.value = null;
  if (mode === '删除') preview();
}
async function preview() {
  const name = normalizeUserTags([target.value])[0] ?? '';
  if (!props.catalog.names.includes(source.value)) { error.value = '标签已变化，请返回全部标签。'; return; }
  if (action.value !== '删除') {
    if (!name || name === source.value) { error.value = action.value === '改名' ? '请填写新的标签名。' : '请选择合并目标。'; return; }
    if (tagError(name)) { error.value = tagError(name); return; }
    if (action.value === '改名' && props.catalog.names.includes(name)) { error.value = '已有同名标签，请使用合并。'; return; }
    if (action.value === '合并' && !props.catalog.names.includes(name)) { error.value = '请选择已有标签。'; return; }
  }
  error.value = '';
  review.value = {
    source: source.value, target: name, revision: props.revision,
    count: props.catalog.counts.get(source.value) ?? 0,
    rules: props.settings.rules.filter(rule => rule.tag === source.value).length,
  };
  await nextTick();
  cancel.value?.focus({preventScroll:true});
}
async function apply() {
  try {
    await props.changeTag(review.value);
    emit('back');
  } catch (failure) { error.value = failure.message; }
}
</script>

<template>
  <section class="tag-manage" aria-label="管理标签">
    <div class="manage-actions">
      <button v-if="source" type="button" class="text-button" :disabled="disabled" @click="source=''; choose()">← 全部标签</button>
      <button v-else type="button" class="text-button" :disabled="disabled" @click="emit('back')">← 返回选择</button>
      <button v-if="!source && !rulesOpen" type="button" class="text-button" @click="rulesOpen=true">自定义匹配规则</button>
    </div>
    <TagRuleSettings v-if="rulesOpen" inline :rules="settings.rules" :available="catalog.names" :save-rules="saveRules" />
    <template v-else-if="!source">
      <input type="search" v-model="query" aria-label="查找要管理的标签" placeholder="查找要管理的标签" maxlength="60">
      <button v-for="tag in matches" :key="tag" class="tag-link" type="button" @click="source=tag">
        #{{ tag }}<span>{{ catalog.counts.get(tag) ?? 0 }} 条　›</span>
      </button>
      <p v-if="!matches.length" class="empty">没有匹配的标签</p>
    </template>
    <template v-else-if="review">
      <p v-if="!review.target">删除标签 #{{ source }}？</p>
      <p v-else>将 #{{ source }} {{ action === '合并' ? '合并到' : '改名为' }} #{{ review.target }}？</p>
      <p class="hint">
        <template v-if="!review.target">从 {{ review.count }} 条记录中移除该标签，保留记录本身。</template>
        <template v-else>将更新 {{ review.count }} 条记录{{ action === '合并' ? '，重复标签只保留一个。' : '。' }}</template>
        <template v-if="review.rules">同时{{ review.target ? '更新' : '删除' }}本机 {{ review.rules }} 条匹配规则。</template>
      </p>
      <div class="manage-actions">
        <button ref="cancel" type="button" class="secondary" :disabled="disabled" @click="choose()">取消</button>
        <button type="button" :class="{'remove-tag':!review.target}" :disabled="disabled" @click="apply">确认{{ action }}</button>
      </div>
    </template>
    <template v-else-if="!action">
      <p>#{{ source }} · {{ catalog.counts.get(source) ?? 0 }} 条记录</p>
      <div class="manage-actions">
        <button v-for="mode in ['改名','合并','删除']" :key="mode" type="button" :class="mode==='删除'?'text-button danger':'secondary'" @click="choose(mode)">{{ mode }}</button>
      </div>
    </template>
    <form v-else @submit.prevent="preview">
      <p>{{ action }} #{{ source }}</p>
      <input v-if="action==='改名'" v-model="target" maxlength="60" aria-label="新标签名" placeholder="新标签名">
      <select v-else v-model="target" aria-label="合并到">
        <option disabled value="">选择要合并到的标签</option>
        <option v-for="tag in catalog.sorted.filter(t => t !== source)" :key="tag" :value="tag">#{{ tag }}</option>
      </select>
      <div class="manage-actions">
        <button type="button" class="secondary" @click="choose()">取消</button>
        <button>下一步</button>
      </div>
    </form>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
  </section>
</template>
<style scoped>
.tag-manage { overflow-wrap:anywhere; }
.manage-actions { display:flex; align-items:center; flex-wrap:wrap; gap:7px; }
.manage-actions button { padding:6px 9px; font-size:14px; min-height:40px; }
.manage-actions .text-button:last-child:not(:first-child) { margin-left:auto; }
.tag-link { background:transparent; color:var(--ink); display:flex; align-items:center; justify-content:space-between; width:100%; gap:10px; text-align:left; padding:6px 0; min-height:44px; border-bottom:1px solid var(--line); border-radius:0; overflow-wrap:anywhere; }
.tag-link span,.hint { font-size:13px; color:var(--muted); flex:none; }
.remove-tag { background:var(--danger); color:var(--panel-1); }
input,select { max-width:100%; font-size:16px; }
</style>
