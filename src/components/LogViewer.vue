<script setup lang="ts">
import { ref } from 'vue';
import type { LogEntry } from '../core/types';

defineProps<{
  logs: LogEntry[];
}>();

const emit = defineEmits<{
  clear: [];
}>();

const expanded = ref(false);

function levelColor(level: LogEntry['level']): string {
  if (level === 'ok') return 'var(--ok)';
  if (level === 'warn') return 'var(--warn)';
  if (level === 'error') return 'var(--danger)';
  return 'var(--muted)';
}
</script>

<template>
  <div class="card" style="margin-bottom: 0">
    <div
      class="section-title collapse-head"
      :style="{ marginBottom: expanded ? '8px' : '0' }"
      @click="expanded = !expanded"
    >
      <span>运行日志 ({{ logs.length }}) {{ expanded ? '▴' : '▾' }}</span>
      <button
        v-if="logs.length > 0"
        type="button"
        class="btn btn-ghost"
        style="padding: 2px 7px; font-size: 11px"
        @click.stop="emit('clear')"
      >
        清空
      </button>
    </div>

    <div
      v-if="expanded"
      style="
        max-height: 160px;
        overflow-y: auto;
        font-family: ui-monospace, Consolas, monospace;
        font-size: 11px;
        line-height: 1.5;
      "
    >
      <div v-if="logs.length === 0" style="color: var(--muted)">暂无运行日志</div>
      <div
        v-for="(entry, idx) in logs"
        :key="idx"
        style="margin-bottom: 3px; word-break: break-word"
        :style="{ color: levelColor(entry.level) }"
      >
        [{{ entry.ts }}] {{ entry.msg }}
      </div>
    </div>
  </div>
</template>
