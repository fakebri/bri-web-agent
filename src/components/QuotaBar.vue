<script setup lang="ts">
import { computed } from 'vue';
import type { ThinkingPref, UsageState } from '../core/types';
import {
  INTERVAL_OPTIONS,
  TIER_MAP,
  formatPct,
  formatResetTime,
  levelColor,
} from '../composables/usePanelController';

const props = defineProps<{
  usage: UsageState;
  thinking: ThinkingPref | null;
}>();

const emit = defineEmits<{
  refresh: [];
  changeInterval: [ms: number];
}>();

const tierLabel = computed(() => {
  const t = props.usage.data?.subscriptionTier || '';
  return TIER_MAP[t] || t || '';
});

function onSelectInterval(e: Event) {
  const val = Number((e.target as HTMLSelectElement).value);
  emit('changeInterval', val);
}
</script>

<template>
  <div class="card">
    <div class="section-title">
      <div style="display: flex; align-items: center; gap: 6px">
        <span>额度与思考等级</span>
        <span v-if="tierLabel" class="badge badge-accent">{{ tierLabel }}</span>
        <span v-if="thinking" class="badge badge-ok">思考: {{ thinking.label }}</span>
      </div>
      <div style="display: flex; align-items: center; gap: 6px">
        <select
          class="select"
          style="width: auto; padding: 2px 6px; font-size: 11px"
          :value="usage.intervalMs"
          @change="onSelectInterval"
        >
          <option v-for="opt in INTERVAL_OPTIONS" :key="opt.ms" :value="opt.ms">
            {{ opt.label }}
          </option>
        </select>
        <button
          class="btn btn-ghost"
          style="padding: 3px 7px; font-size: 11px"
          :disabled="usage.loading"
          @click="emit('refresh')"
        >
          {{ usage.loading ? '刷新中…' : '刷新' }}
        </button>
      </div>
    </div>

    <div v-if="usage.error" style="color: var(--danger); font-size: 11px; margin-bottom: 6px">
      刷新失败：{{ usage.error }}
    </div>

    <div class="grid-2" v-if="usage.data">
      <div>
        <div
          style="display: flex; justify-content: space-between; font-size: 11px; margin-bottom: 3px"
        >
          <span style="color: var(--muted)">5 小时窗口</span>
          <strong :style="{ color: levelColor(usage.data.fiveHourly?.percentageUsed) }">
            {{ formatPct(usage.data.fiveHourly?.percentageUsed) }}
          </strong>
        </div>
        <div
          style="
            height: 5px;
            background: var(--track, rgba(255, 255, 255, 0.1));
            border-radius: 99px;
            overflow: hidden;
          "
        >
          <div
            style="height: 100%; border-radius: 99px; transition: width 0.3s ease"
            :style="{
              width: `${Math.min(100, (usage.data.fiveHourly?.percentageUsed || 0) * 100)}%`,
              background: levelColor(usage.data.fiveHourly?.percentageUsed),
            }"
          />
        </div>
        <div style="font-size: 10.5px; color: var(--muted); margin-top: 3px">
          重置 {{ formatResetTime(usage.data.fiveHourly?.windowRefreshesAt, true) }}
        </div>
      </div>

      <div>
        <div
          style="display: flex; justify-content: space-between; font-size: 11px; margin-bottom: 3px"
        >
          <span style="color: var(--muted)">每周限额</span>
          <strong :style="{ color: levelColor(usage.data.weekly?.percentageUsed) }">
            {{ formatPct(usage.data.weekly?.percentageUsed) }}
          </strong>
        </div>
        <div
          style="
            height: 5px;
            background: var(--track, rgba(255, 255, 255, 0.1));
            border-radius: 99px;
            overflow: hidden;
          "
        >
          <div
            style="height: 100%; border-radius: 99px; transition: width 0.3s ease"
            :style="{
              width: `${Math.min(100, (usage.data.weekly?.percentageUsed || 0) * 100)}%`,
              background: levelColor(usage.data.weekly?.percentageUsed),
            }"
          />
        </div>
        <div style="font-size: 10.5px; color: var(--muted); margin-top: 3px">
          剩 {{ usage.data.weekly?.remainingCredits?.toLocaleString('zh-CN') ?? '--' }} 点
        </div>
      </div>
    </div>
    <div v-else style="font-size: 11px; color: var(--muted)">等待首次拉取额度数据…</div>
  </div>
</template>
