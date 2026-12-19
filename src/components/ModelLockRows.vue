<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { ModelLockPref, ModelOption } from '../core/types';

const props = defineProps<{
  modelLock: ModelLockPref | null;
  availableModels: ModelOption[];
  discovering?: boolean;
}>();

const emit = defineEmits<{
  setLock: [mode: 'chat' | 'task' | 'both', modelId: string | null];
  discover: [];
}>();

const lockScope = ref<'both' | 'split'>(
  props.modelLock &&
    props.modelLock.chatModelId &&
    props.modelLock.chatModelId === props.modelLock.taskModelId
    ? 'both'
    : 'split'
);

watch(
  () => [props.modelLock?.chatModelId, props.modelLock?.taskModelId],
  ([chatId, taskId]) => {
    if (chatId && taskId && chatId !== taskId) {
      lockScope.value = 'split';
    }
  }
);

function optionsFor(mode: 'chat' | 'task' | 'both'): ModelOption[] {
  const list = [...props.availableModels];
  const entries: Array<[string | null | undefined, string | undefined]> =
    mode === 'chat'
      ? [[props.modelLock?.chatModelId, props.modelLock?.chatModelLabel]]
      : mode === 'task'
        ? [[props.modelLock?.taskModelId, props.modelLock?.taskModelLabel]]
        : [
            [props.modelLock?.chatModelId, props.modelLock?.chatModelLabel],
            [props.modelLock?.taskModelId, props.modelLock?.taskModelLabel],
          ];
  for (const [id, label] of entries) {
    if (id && !list.some((m) => m.id === id)) {
      list.unshift({ id, label: label || id });
    }
  }
  return list;
}

const bothOptions = computed(() => optionsFor('both'));
const chatOptions = computed(() => optionsFor('chat'));
const taskOptions = computed(() => optionsFor('task'));
const bothActiveId = computed(() => {
  const lock = props.modelLock;
  if (lock?.chatModelId && lock.chatModelId === lock.taskModelId) return lock.chatModelId;
  return null;
});
const bothUnlocked = computed(() => !props.modelLock?.chatModelId && !props.modelLock?.taskModelId);
</script>

<template>
  <div class="setting-row-divider">
    <div
      style="
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        margin-bottom: 6px;
      "
    >
      <span class="setting-label" style="font-size: 12px; font-weight: 600">模型锁定</span>
      <div style="display: flex; align-items: center; gap: 6px">
        <div
          class="segmented"
          role="radiogroup"
          aria-label="模型锁定范围"
          style="padding: 2px; border-radius: 7px"
        >
          <button
            type="button"
            class="seg-item"
            :class="{ active: lockScope === 'both' }"
            style="flex: none; padding: 2px 7px; font-size: 10.5px; border-radius: 5px"
            @click="lockScope = 'both'"
          >
            同时
          </button>
          <button
            type="button"
            class="seg-item"
            :class="{ active: lockScope === 'split' }"
            style="flex: none; padding: 2px 7px; font-size: 10.5px; border-radius: 5px"
            @click="lockScope = 'split'"
          >
            分别
          </button>
        </div>
        <button
          type="button"
          class="text-action-btn"
          :disabled="discovering"
          title="从当前 Gemini 页面读取可用模型"
          @click="emit('discover')"
        >
          {{ discovering ? '读取中…' : '↻' }}
        </button>
      </div>
    </div>

    <div v-if="lockScope === 'both'">
      <div class="segmented" role="radiogroup" aria-label="同时锁定对话与任务模型">
        <button
          v-for="m in bothOptions"
          :key="m.id"
          type="button"
          class="seg-item"
          :class="{ active: bothActiveId === m.id }"
          :title="m.desc || m.label"
          @click="emit('setLock', 'both', m.id)"
        >
          {{ m.label }}
        </button>
        <button
          type="button"
          class="seg-item"
          :class="{ active: bothUnlocked }"
          @click="emit('setLock', 'both', null)"
        >
          不锁
        </button>
      </div>
    </div>

    <template v-else>
      <div style="margin-bottom: 8px">
        <label class="label">对话模式</label>
        <div class="segmented" role="radiogroup" aria-label="对话模式锁定模型">
          <button
            v-for="m in chatOptions"
            :key="m.id"
            type="button"
            class="seg-item"
            :class="{ active: modelLock?.chatModelId === m.id }"
            :title="m.desc || m.label"
            @click="emit('setLock', 'chat', m.id)"
          >
            {{ m.label }}
          </button>
          <button
            type="button"
            class="seg-item"
            :class="{ active: !modelLock?.chatModelId }"
            @click="emit('setLock', 'chat', null)"
          >
            不锁
          </button>
        </div>
      </div>

      <div>
        <label class="label">任务模式</label>
        <div class="segmented" role="radiogroup" aria-label="任务模式锁定模型">
          <button
            v-for="m in taskOptions"
            :key="m.id"
            type="button"
            class="seg-item"
            :class="{ active: modelLock?.taskModelId === m.id }"
            :title="m.desc || m.label"
            @click="emit('setLock', 'task', m.id)"
          >
            {{ m.label }}
          </button>
          <button
            type="button"
            class="seg-item"
            :class="{ active: !modelLock?.taskModelId }"
            @click="emit('setLock', 'task', null)"
          >
            不锁
          </button>
        </div>
      </div>
    </template>

    <div
      v-if="availableModels.length === 0"
      style="font-size: 10.5px; color: var(--muted); margin-top: 5px"
    >
      打开 Gemini 页面后自动识别，或点右上角「↻」读取
    </div>
  </div>
</template>
