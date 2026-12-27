<script setup>
import { computed } from 'vue';
import { orderDate } from '../data/itemOrder.js';
import { daysUntil } from '../data/workbenchData.js';

const props = defineProps({ item: Object, today: Date });
const date = computed(() => orderDate(props.item));
const label = computed(() => {
  if (props.item.dueDate === date.value) return '截止';
  return props.item.startDate === date.value ? '开始' : '提醒';
});
const overdue = computed(() => label.value !== '开始' && daysUntil(date.value, props.today) < 0);
</script>

<template>
  <time v-if="date && label !== '开始'" class="item-date" :class="{ overdue }" :datetime="date">
    {{ overdue ? '已过期 · ' : '' }}{{ label }} {{ date }}
  </time>
</template>

<style scoped>
.item-date { display:block; font-size:12px; color:var(--muted); overflow-wrap:anywhere; }
.item-date.overdue { color:var(--danger); }
</style>
