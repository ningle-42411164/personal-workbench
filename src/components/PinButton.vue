<script setup>
import { computed } from 'vue';
import { isPinned } from '../data/itemOrder.js';

const props = defineProps({ item: Object, disabled: Boolean, compact: Boolean });
const emit = defineEmits(['pin']);
const pinned = computed(() => isPinned(props.item));
const label = computed(() => pinned.value ? '取消置顶' : '置顶');
</script>

<template>
  <button type="button" class="pin-control" :disabled="disabled" :title="label"
    :aria-label="label + ' ' + item.title" :aria-pressed="pinned"
    @pointerdown.stop @click.stop="emit('pin', item)">
    <span v-if="compact" aria-hidden="true">
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
        <path d="M2 2h12M8 14V5m-4 4 4-4 4 4"/>
      </svg>
    </span>
    <span v-else>{{ label }}</span>
  </button>
</template>

<style scoped>
.pin-control { flex:none; min-width:44px; min-height:44px; display:grid; place-items:center; padding:0; background:transparent; }
.pin-control span { display:grid; place-items:center; min-width:30px; min-height:30px; padding:0 6px; border-radius:7px; border:1px solid var(--line-6); background:var(--secondary-5); color:var(--button-ink); font-size:12px; white-space:nowrap; }
.pin-control[aria-pressed="true"] span { background:var(--primary); border-color:var(--primary); color:var(--primary-ink); }
.pin-control svg { width:16px; height:16px; }
</style>
