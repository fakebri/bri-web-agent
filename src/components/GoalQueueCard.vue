<script setup lang="ts">
import { ref } from 'vue';
import type { QueuedGoal } from '../core/types';

defineProps<{
  queue: QueuedGoal[];
  autoRun: boolean;
  canStart: boolean;
}>();

const emit = defineEmits<{
  add: [text: string];
  remove: [id: string];
  move: [id: string, dir: -1 | 1];
  setAutoRun: [enabled: boolean];
  startNext: [];
}>();

const draft = ref('');

function submitAdd() {
  const clean = draft.value.trim();
  if (!clean) return;
  emit('add', clean);
  draft.value = '';
}
</script>

<template>
  <div class="card">
    <div class="section-title">
      <span>Goal 队列（{{ queue.length }}）</span>
      <span
        style="display: flex; align-items: center; gap: 6px; font-size: 11px; color: var(--muted)"
      >
        <span>完成后自动接续</span>
        <button
          type="button"
          role="switch"
          class="ios-switch"
          :aria-checked="autoRun"
          aria-label="完成后自动接续"
          @click="emit('setAutoRun', !autoRun)"
        >
          <span class="ios-switch-thumb" />
        </button>
      </span>
    </div>

    <div
      v-if="queue.length > 0"
      style="display: flex; flex-direction: column; gap: 6px; margin-bottom: 8px"
    >
      <div
        v-for="(item, idx) in queue"
        :key="item.id"
        style="
          display: flex;
          align-items: center;
          gap: 6px;
          padding: 6px 8px;
          background: var(--surface-2);
          border-radius: 8px;
          font-size: 11.5px;
        "
      >
        <span style="color: var(--muted); font-weight: 600; flex-shrink: 0">{{ idx + 1 }}.</span>
        <span
          :title="item.text"
          style="
            flex: 1;
            min-width: 0;
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
          "
          >{{ item.needsReview ? '[请核对发送结果] ' : '' }}{{ item.text }}</span
        >
        <button
          type="button"
          class="text-action-btn"
          :disabled="idx === 0"
          title="上移"
          @click="emit('move', item.id, -1)"
        >
          ↑
        </button>
        <button
          type="button"
          class="text-action-btn"
          :disabled="idx === queue.length - 1"
          title="下移"
          @click="emit('move', item.id, 1)"
        >
          ↓
        </button>
        <button type="button" class="text-action-btn" title="删除" @click="emit('remove', item.id)">
          ✕
        </button>
      </div>
    </div>
    <div v-else style="font-size: 11px; color: var(--muted); margin-bottom: 8px">
      暂无排队目标。添加后可在当前 Goal 验收完成时自动开始下一个。
    </div>

    <div class="row" style="margin-bottom: 6px">
      <textarea
        v-model="draft"
        class="textarea"
        style="min-height: 54px"
        placeholder="输入待执行的 Goal 目标（Ctrl+Enter 加入队列）…"
        @keydown.ctrl.enter.prevent="submitAdd"
        @keydown.meta.enter.prevent="submitAdd"
      />
    </div>

    <div style="display: flex; gap: 6px">
      <button
        type="button"
        class="btn btn-ghost"
        style="flex: 1"
        :disabled="!draft.trim()"
        @click="submitAdd"
      >
        加入队列
      </button>
      <button
        type="button"
        class="btn btn-primary"
        style="flex: 1"
        :disabled="!canStart || queue.length === 0"
        @click="emit('startNext')"
      >
        立即开始下一个
      </button>
    </div>
  </div>
</template>
