<script setup>
import { onMounted,onBeforeUnmount,ref,shallowRef } from 'vue';
import Sortable from 'sortablejs';
import PinButton from './PinButton.vue';
import { dragGroup, orderDate } from '../data/itemOrder.js';
import { activeReminder } from '../data/reminders.js';
const props=defineProps({items:Array, canEdit:Boolean});
const emit=defineEmits(['move','pin','exit']);
const list=ref(null);
const snapshot = shallowRef(null);
let sorter, cancelled=false, dragging=false;
function capture(e) { sorter.option('delay',e.target.closest('.sort-handle') ? 0 : 350); cancelled=false; }
function outside(e) {
  if (e.target.closest('.sync-control, .success-entry')) return; // 查看页头状态时保留当前排序上下文。
  if (dragging || list.value.contains(e.target) || e.target.closest('.sort-toggle') === list.value.closest('section').querySelector('.sort-toggle')) return;
  e.preventDefault(); e.stopImmediatePropagation(); emit('exit');
}
function cancel(){cancelled=true;}
function guardPan(e){if(list.value?.querySelector(".grabbed") && e.cancelable)e.preventDefault();}
onMounted(()=>{
  sorter=Sortable.create(list.value,{supportPointer:false,forceFallback:true,animation:140,delay:350,touchStartThreshold:5,fallbackTolerance:3,
    scroll:true,scrollSensitivity:60,scrollSpeed:12,filter:'button,.locked',preventOnFilter:false,chosenClass:'grabbed',
    // 拖动时冻结已渲染的行，Vue 在 Sortable 归还 DOM 后再接受新的顺序。
    onChoose(){snapshot.value = props.items.slice();},
    onUnchoose(){if (!dragging) snapshot.value = null;},
    onStart(){dragging=true;},onMove(e){return e.dragged.dataset.group===e.related.dataset.group;},
    onEnd(e){dragging=false;
      // 恢复 Vue 管理的 DOM；只有本机事务成功才显示最终顺序。
      e.item.remove(); list.value.insertBefore(e.item,list.value.children[e.oldIndex]??null);
      const rows = snapshot.value;
      snapshot.value = null;
      if (!cancelled && rows?.[e.oldIndex]?.id === e.item.dataset.id && e.oldIndex !== e.newIndex) {
        emit('move', rows, e.item.dataset.id, e.newIndex);
      }
    }});
  list.value.addEventListener('mousedown',capture,true);
  list.value.addEventListener('touchmove',guardPan,{capture:true,passive:false});
  list.value.addEventListener('touchstart',capture,true);

  window.addEventListener('blur',cancel); document.addEventListener('touchcancel',cancel,true);
  document.addEventListener('click',outside,true);
});
onBeforeUnmount(()=>{sorter?.destroy();window.removeEventListener('blur',cancel);document.removeEventListener('touchcancel',cancel,true);document.removeEventListener('click',outside,true);});
</script>
<template>
  <div ref="list" class="sort-list">
    <div v-for="item in snapshot ?? items" :key="item.id" class="sort-row"
      :data-id="item.id" :data-group="dragGroup(item)"
      :class="{ paused:item.status === 'paused', locked:activeReminder(item) || !canEdit }">
      <span v-if="!activeReminder(item)" class="sort-handle" aria-label="拖动排序">⠿</span>
      <span class="sort-title">
        {{ item.title }}
        <small v-if="orderDate(item)">{{ orderDate(item) }}</small>
        <span v-if="item.urgent" class="urgent-mark inline-urgent">急需处理</span>
      </span>
      <PinButton compact :item="item" :disabled="!canEdit || !!snapshot" @pin="emit('pin', item)" />
    </div>
  </div>
</template>
<style scoped>
.sort-row{display:flex;align-items:center;gap:8px;min-height:48px;border-top:1px solid var(--line-5);user-select:none;background:var(--panel)}.sort-title{flex:1;overflow-wrap:anywhere}.sort-handle{display:grid;place-items:center;width:44px;height:44px;touch-action:none;cursor:grab}.grabbed{box-shadow:0 4px 14px #243d3640;background:var(--positive-bg-2)}.paused{color:var(--muted-5)}
</style>
