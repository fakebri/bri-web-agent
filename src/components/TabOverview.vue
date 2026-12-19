<script setup lang="ts">
import { computed } from 'vue';
import { isEmergencyStoppable } from '../core/state-machine';
import type { AgentStatus, TabSessionState } from '../core/types';

const props = defineProps<{
  sessions: Record<number, TabSessionState>;
  selectedTabId: number | null;
}>();

const emit = defineEmits<{
  selectTab: [tabId: number];
  focusTab: [tabId: number];
  stopAll: [];
}>();

const list = computed(() =>
  Object.values(props.sessions).sort((a, b) => b.lastUpdatedAt - a.lastUpdatedAt)
);

const activeCount = computed(
  () => list.value.filter((s) => s.startPending || isEmergencyStoppable(s.status)).length
);

const STATUS_META: Record<AgentStatus, { text: string; cls: string }> = {
  idle: { text: '待机', cls: 'badge-muted' },
  waiting_gen: { text: '生成中', cls: 'badge-ok' },
  cooldown: { text: '冷却中', cls: 'badge-warn' },
  waiting_approval: { text: '待审批', cls: 'badge-danger' },
  waiting_quota: { text: '等额度', cls: 'badge-warn' },
  pending_plan: { text: '待确认方案', cls: 'badge-warn' },
  pending_review: { text: '待验收', cls: 'badge-accent' },
  paused: { text: '已暂停', cls: 'badge-warn' },
  completed: { text: '已完成', cls: 'badge-accent' },
  stopped: { text: '已停止', cls: 'badge-danger' },
};
</script>

<template>
  <div class="card" v-if="list.length > 0">
    <div class="section-title">
      <span>Gemini 标签页 ({{ list.length }})</span>
      <button
        v-if="activeCount > 0"
        class="btn btn-danger"
        style="padding: 2px 7px; font-size: 11px"
        @click="emit('stopAll')"
      >
        全局急停 ({{ activeCount }})
      </button>
    </div>

    <div style="display: flex; flex-direction: column; gap: 6px">
      <div
        v-for="s in list"
        :key="s.tabId"
        style="
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          padding: 7px 9px;
          border-radius: 8px;
          cursor: pointer;
          border: 1px solid var(--border);
        "
        :style="{
          background: s.tabId === selectedTabId ? 'var(--accent-bg)' : 'var(--surface-2)',
          borderColor: s.tabId === selectedTabId ? 'rgba(138, 180, 248, 0.45)' : 'var(--border)',
        }"
        @click="emit('selectTab', s.tabId)"
      >
        <div style="min-width: 0; flex: 1">
          <div
            style="
              font-size: 12px;
              font-weight: 600;
              white-space: nowrap;
              overflow: hidden;
              text-overflow: ellipsis;
            "
          >
            {{ s.title || `Tab #${s.tabId}` }}
          </div>
          <div style="font-size: 10.5px; color: var(--muted)">
            {{ s.isTaskMode ? '任务模式' : '对话模式' }} · 第 {{ s.currentRound }} 轮
          </div>
        </div>

        <div style="display: flex; align-items: center; gap: 5px; flex-shrink: 0">
          <span class="badge" :class="STATUS_META[s.status].cls">
            {{ s.startPending ? '准备启动' : STATUS_META[s.status].text }}
          </span>
          <button
            class="btn btn-ghost"
            style="padding: 2px 6px; font-size: 10.5px"
            title="跳转到该标签页"
            @click.stop="emit('focusTab', s.tabId)"
          >
            切去
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
