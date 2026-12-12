<script setup>
defineProps({ prefix: { type: String, required: true }, canEdit: Boolean, error: String });
const title = defineModel('title', { type: String, required: true });
const targetDate = defineModel('targetDate', { type: String, required: true });
defineEmits(['save', 'cancel']);
</script>

<template>
  <form class="date-form" @submit.prevent="$emit('save')">
    <label :for="prefix + '-title'">名称</label>
    <input :id="prefix + '-title'" v-model="title" required maxlength="150" placeholder="例如：毕业纪念日" :disabled="!canEdit">
    <label :for="prefix + '-date'">目标日期</label>
    <input :id="prefix + '-date'" v-model="targetDate" required type="date" :disabled="!canEdit">
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <div class="form-buttons">
      <button type="button" class="secondary" :disabled="!canEdit" @click="$emit('cancel')">取消</button>
      <button :disabled="!canEdit">保存</button>
    </div>
  </form>
</template>
