<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { TabSessionState } from '../core/types';

const props = defineProps<{
  session: TabSessionState;
}>();

const emit = defineEmits<{
  setSteering: [text: string];
  reviewDecision: [decision: 'accept' | 'reject', feedback?: string];
}>();

const steeringDraft = ref(props.session.steeringQueue || '');
const rejectFeedback = ref('');

const showSteering = computed(() => {
  const st = props.session.status;
  return (
    st === 'waiting_gen' ||
    st === 'cooldown' ||
    st === 'waiting_approval' ||
    st === 'waiting_quota' ||
    st === 'paused' ||
    Boolean(props.session.steeringQueue)
  );
});

watch(
  () => props.session.steeringQueue,
  (val) => {
    steeringDraft.value = val || '';
  }
);

function submitSteering() {
  emit('setSteering', steeringDraft.value.trim());
}

function clearSteering() {
  steeringDraft.value = '';
  emit('setSteering', '');
}
</script>

<template>
  <!-- 1. Pending Human Review Gate (Done Confirmation) -->
  <div
    v-if="session.status === 'pending_review'"
    class="card"
    style="border-color: rgba(138, 180, 248, 0.55)"
  >
    <div class="section-title">
      <span style="color: var(--accent)">人工验收闸门（Pending Review）</span>
      <span class="badge badge-accent">第 {{ session.currentRound }} 轮</span>
    </div>

    <div style="font-size: 12px; color: var(--text); margin-bottom: 8px">
      {{ session.stopReason }}
    </div>

    <div
      v-if="session.lastModelText"
      style="
        background: var(--surface-2);
        border-radius: 8px;
        padding: 8px;
        font-size: 11.5px;
        color: var(--muted);
        max-height: 120px;
        overflow-y: auto;
        margin-bottom: 8px;
        white-space: pre-wrap;
      "
    >
      {{ session.lastModelText.slice(-500) }}
    </div>

    <div class="row">
      <textarea
        v-model="rejectFeedback"
        class="textarea"
        style="min-height: 48px"
        placeholder="若不满意，输入打回意见（例如：单测没覆盖边界情况，请补测后再验证）"
      />
    </div>

    <div style="display: flex; gap: 8px">
      <button class="btn btn-ok" style="flex: 1" @click="emit('reviewDecision', 'accept')">
        确认收工
      </button>
      <button
        class="btn btn-warn"
        style="flex: 1"
        @click="emit('reviewDecision', 'reject', rejectFeedback)"
      >
        打回继续跑
      </button>
    </div>
  </div>

  <!-- 3. Mid-Flight Steering (Only shown while running or paused) -->
  <div v-if="showSteering" class="card">
    <div class="section-title">
      <span>中途插话 / 下轮纠偏（Steering）</span>
      <span v-if="session.steeringQueue" class="badge badge-warn">已排队 · 下轮优先发出</span>
    </div>
    <div style="font-size: 11px; color: var(--muted); margin-bottom: 6px">
      不中断当前生成，写好纠偏指令后，本轮结束将优先发送此指令替代默认续跑词。
    </div>
    <textarea
      v-model="steeringDraft"
      class="textarea"
      style="min-height: 52px; margin-bottom: 7px"
      placeholder="例如：别改 A 文件，先跑一遍 vitest 确认报错栈再动手"
    />
    <div style="display: flex; gap: 6px">
      <button class="btn btn-primary" style="flex: 1" @click="submitSteering">
        {{ session.steeringQueue ? '更新排队指令' : '排入下一轮' }}
      </button>
      <button
        v-if="session.steeringQueue || steeringDraft"
        class="btn btn-ghost"
        @click="clearSteering"
      >
        清空
      </button>
    </div>
  </div>
</template>
