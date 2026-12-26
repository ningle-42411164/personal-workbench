<script setup>
import { computed, ref } from 'vue';
import CategoryChevron from './CategoryChevron.vue';
import ProjectCard from './ProjectCard.vue';
import { itemStateLabel, typeLabels as labels } from '../data/searchItems.js';

const props = defineProps({ items: Array, canEdit: Boolean, error: String });
const emit = defineEmits(['restore']);
const open = ref(false);
const selected = ref(null);
const detail = computed(() => props.items.find(item => item.id === selected.value));
const name = item => item.title || '未命名项目';
const time = stamp => new Date(stamp).toLocaleString();
</script>

<template>
  <section class="panel trash-section">
    <button type="button" class="category-expand" :aria-expanded="open"
      :aria-label="open ? '收起已删除' : '展开已删除'" @click="open = !open; selected = null">
      <CategoryChevron :expanded="open" /><span>已删除</span><small v-if="!open">{{ items.length }}</small>
    </button>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <div v-if="open">
      <p v-if="!items.length" class="empty">还没有已删除的事项。</p>
      <article v-for="item in items" :key="item.id" class="category-row trash-row">
        <button type="button" class="trash-title" aria-haspopup="dialog" @click="selected = item.id">
          <strong>{{ name(item) }}</strong>
          <span>{{ labels[item.type] }} · {{ time(item.trashedAt) }}</span>
        </button>
        <button v-if="item.type === 'project'" type="button" class="secondary compact-action"
          aria-haspopup="dialog" @click="selected = item.id">查看</button>
        <button type="button" class="secondary compact-action" :disabled="!canEdit"
          @click="emit('restore', item.id, item.trashedAt)">恢复</button>
      </article>
    </div>
    <ProjectCard v-if="detail" title="已删除事项" collapsible :request-close="() => selected = null">
      <h3><button type="button" class="collapse-title" :aria-label="'收起已删除事项 '+name(detail)" @click="selected=null">{{ name(detail) }}</button></h3>
      <p>{{ labels[detail.type] }}<template v-if="itemStateLabel(detail)"> · {{ itemStateLabel(detail) }}</template></p>
      <p>创建于 {{ time(detail.createdAt) }} · 删除于 {{ time(detail.trashedAt) }}</p>
      <p v-if="detail.tags.length">{{ detail.tags.join('、') }}</p>
      <p v-if="detail.convertedToId">已录入{{ labels[detail.convertedToType] }}</p>
      <p v-if="detail.targetDate">目标日期 {{ detail.targetDate }}</p>
      <p v-if="detail.reminder?.date">提醒日期 {{ detail.reminder.date }}</p>
      <template v-if="detail.type === 'project'">
        <p v-if="detail.startDate">开始日期 {{ detail.startDate }}</p>
        <p v-if="detail.dueDate">预计截止日期 {{ detail.dueDate }}</p>
        <p v-if="detail.currentSituation">当前情况<br>{{ detail.currentSituation }}</p>
        <p v-if="detail.nextStep">下一步<br>{{ detail.nextStep }}</p>
        <details v-if="detail.updates?.length">
          <summary>更新记录（{{ detail.updates.length }}）</summary>
          <p v-for="update in detail.updates" :key="update.id"><time :datetime="update.createdAt">{{ time(update.createdAt) }}</time><br>{{ update.content }}</p>
        </details>
      </template>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <div class="form-buttons"><button type="button" :disabled="!canEdit" @click="emit('restore', detail.id, detail.trashedAt)">恢复</button></div>
    </ProjectCard>
  </section>
</template>

<style scoped>
.trash-row { display:flex; align-items:center; gap:6px; padding:5px 0; }
.trash-title { flex:1; min-width:0; padding:2px 0; text-align:left; color:inherit; background:transparent; overflow-wrap:anywhere; }
.trash-title span { display:block; font-size:12px; margin-top:2px; color:var(--muted); }
.trash-title:hover strong { text-decoration:underline; }
.trash-section p { white-space:pre-wrap; }
</style>
