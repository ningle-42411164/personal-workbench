<script setup>
import { computed } from 'vue';
import { listDate } from '../data/itemOrder.js';
import { daysUntil } from '../data/workbenchData.js';

const props = defineProps({ item: Object, today: Date });
const date = computed(() => listDate(props.item));
const label = computed(() => props.item.type === 'project' ? '截止' : '提醒');
const overdue = computed(() => Boolean(date.value) && daysUntil(date.value, props.today) < 0);
</script>

<template>
  <time v-if="date" class="item-date" :class="{ overdue }" :datetime="date">
    {{ overdue ? '已过期 · ' : '' }}{{ label }} {{ date }}
  </time>
</template>

<style scoped>
.item-date { display:block; font-size:12px; color:var(--muted); overflow-wrap:anywhere; }
.item-date.overdue { color:var(--danger); }
</style>
