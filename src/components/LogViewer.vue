<script setup lang="ts">
import { ref } from 'vue';
import type { LogEntry } from '../core/types';

defineProps<{
  logs: LogEntry[];
  canExport?: boolean;
}>();

const emit = defineEmits<{
  clear: [];
  exportReport: [];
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
      <span style="display: flex; align-items: center; gap: 8px">
        <button
          v-if="canExport"
          type="button"
          class="text-action-btn"
          title="导出当前 Goal 的 Markdown 执行报告（含时间线、待办与日志）"
          @click.stop="emit('exportReport')"
        >
          导出报告
        </button>
        <button
          v-if="logs.length > 0"
          type="button"
          class="text-action-btn"
          @click.stop="emit('clear')"
        >
          清空
        </button>
      </span>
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
