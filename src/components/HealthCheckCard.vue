<script setup lang="ts">
import { computed } from 'vue';
import type { HealthLevel, HealthReport } from '../core/types';

const props = defineProps<{
  report: HealthReport | null;
  running: boolean;
  error?: string | null;
}>();

const emit = defineEmits<{ run: [] }>();

const ICON: Record<HealthLevel, string> = { ok: '✓', warn: '!', fail: '✕' };
const COLOR: Record<HealthLevel, string> = {
  ok: 'var(--ok)',
  warn: 'var(--warn)',
  fail: 'var(--danger)',
};

const summary = computed(() => {
  if (!props.report) return '';
  const fail = props.report.items.filter((i) => i.level === 'fail').length;
  const warn = props.report.items.filter((i) => i.level === 'warn').length;
  if (fail > 0) return `${fail} 项异常`;
  if (warn > 0) return `${warn} 项提示`;
  return '全部正常';
});

const summaryClass = computed(() => {
  if (!props.report) return 'badge-muted';
  if (props.report.items.some((i) => i.level === 'fail')) return 'badge-danger';
  if (props.report.items.some((i) => i.level === 'warn')) return 'badge-warn';
  return 'badge-ok';
});
</script>

<template>
  <div class="card">
    <div class="section-title">
      <span>页面健康自检</span>
      <span style="display: flex; align-items: center; gap: 6px">
        <span v-if="report" class="badge" :class="summaryClass">{{ summary }}</span>
        <button type="button" class="text-action-btn" :disabled="running" @click="emit('run')">
          {{ running ? '检测中…' : report ? '↻ 重新检测' : '运行自检' }}
        </button>
      </span>
    </div>

    <div v-if="error" style="font-size: 11px; color: var(--danger)">{{ error }}</div>

    <div v-if="report" style="display: flex; flex-direction: column; gap: 5px">
      <div
        v-for="item in report.items"
        :key="item.id"
        style="display: flex; gap: 8px; align-items: flex-start; font-size: 11.5px"
      >
        <span
          :style="{
            color: COLOR[item.level],
            fontWeight: 700,
            width: '12px',
            textAlign: 'center',
            flexShrink: 0,
          }"
          >{{ ICON[item.level] }}</span
        >
        <span style="min-width: 0">
          <span style="font-weight: 600">{{ item.label }}</span>
          <span style="color: var(--muted)"> · {{ item.detail }}</span>
        </span>
      </div>
      <div style="font-size: 10.5px; color: var(--muted); margin-top: 2px">
        检测于 {{ new Date(report.checkedAt).toLocaleTimeString('zh-CN') }}；Gemini 改版后若出现 ✕，
        优先更新 src/adapters/selectors.ts。
      </div>
    </div>
    <div v-else-if="!error" style="font-size: 11px; color: var(--muted)">
      检查输入框、发送键、任务模式切换、审批卡片、主世界脚本、网络遥测与额度接口是否正常。
    </div>
  </div>
</template>
