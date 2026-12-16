<script setup lang="ts">
import { computed, ref } from 'vue';
import type { TodoItem, TodoProgress } from '../core/types';

const props = withDefaults(
  defineProps<{
    progress: TodoProgress;
    active?: boolean;
    collapsible?: boolean;
    defaultExpanded?: boolean;
    maxListHeight?: string;
    frameless?: boolean;
  }>(),
  {
    active: false,
    collapsible: false,
    defaultExpanded: true,
    maxListHeight: '280px',
    frameless: false,
  }
);

const expanded = ref(props.defaultExpanded);

const pct = computed(() => {
  if (!props.progress.total) return 0;
  return Math.round((props.progress.done / props.progress.total) * 100);
});

const allDone = computed(
  () => props.progress.total > 0 && props.progress.done === props.progress.total
);

const ringCircumference = 2 * Math.PI * 7;
const ringDashOffset = computed(() => ringCircumference * (1 - pct.value / 100));

interface DisplayItem {
  role: string | null;
  body: string;
  done: boolean;
  inProgress: boolean;
}

const displayItems = computed<DisplayItem[]>(() => {
  const hasExplicitDoing = props.progress.items.some((i) => !i.done && i.inProgress);
  const firstPendingIdx =
    !hasExplicitDoing && props.active
      ? props.progress.items.findIndex((i) => !i.done)
      : -1;

  return props.progress.items.map((item: TodoItem, idx: number) => {
    const m = item.text.match(/^\[([^\]]{1,20})\]\s*(.+)$/);
    return {
      role: m ? m[1].trim() : null,
      body: m ? m[2].trim() : item.text,
      done: item.done,
      inProgress: Boolean(item.inProgress) || idx === firstPendingIdx,
    };
  });
});

function toggleExpand() {
  if (!props.collapsible) return;
  expanded.value = !expanded.value;
}
</script>

<template>
  <div class="todo-box" :class="{ 'todo-frameless': frameless, 'todo-all-done': allDone }">
    <div
      class="todo-head"
      :class="{ clickable: collapsible }"
      @click="toggleExpand"
    >
      <div class="todo-head-left">
        <svg class="todo-ring" viewBox="0 0 18 18" width="18" height="18" aria-hidden="true">
          <circle
            cx="9"
            cy="9"
            r="7"
            fill="none"
            stroke="var(--track, rgba(255,255,255,0.12))"
            stroke-width="2.2"
          />
          <circle
            cx="9"
            cy="9"
            r="7"
            fill="none"
            :stroke="allDone ? 'var(--ok)' : 'var(--accent)'"
            stroke-width="2.2"
            stroke-linecap="round"
            :stroke-dasharray="ringCircumference"
            :stroke-dashoffset="ringDashOffset"
            transform="rotate(-90 9 9)"
            style="transition: stroke-dashoffset 0.3s ease"
          />
          <path
            v-if="allDone"
            d="M5.8 9.2 8 11.3 12.3 6.8"
            fill="none"
            stroke="var(--ok)"
            stroke-width="1.8"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
        <span class="todo-title">任务清单</span>
        <span class="todo-state-pill" :class="allDone ? 'done' : 'active'">
          {{ allDone ? '已完成' : '进行中' }}
        </span>
      </div>

      <div class="todo-head-right">
        <span class="todo-fraction" :style="{ color: allDone ? 'var(--ok)' : 'var(--accent)' }">
          {{ progress.done }}<span class="todo-slash">/</span>{{ progress.total }}
        </span>
        <span class="todo-pct">{{ pct }}%</span>
        <span v-if="collapsible" class="todo-caret">{{ expanded ? '▴' : '▾' }}</span>
      </div>
    </div>

    <div class="todo-bar-track">
      <div
        class="todo-bar-fill"
        :style="{
          width: `${Math.max(pct > 0 ? 4 : 0, pct)}%`,
          backgroundColor: allDone ? 'var(--ok)' : 'var(--accent)',
        }"
      />
    </div>

    <div
      v-if="!collapsible || expanded"
      class="todo-list"
      :style="{ maxHeight: maxListHeight }"
    >
      <div
        v-for="(item, idx) in displayItems"
        :key="idx"
        class="todo-row"
        :class="{
          'is-done': item.done,
          'is-doing': !item.done && item.inProgress,
        }"
      >
        <span class="todo-check" aria-hidden="true">
          <!-- Done: soft green solid check circle -->
          <svg v-if="item.done" viewBox="0 0 16 16" width="15" height="15">
            <circle cx="8" cy="8" r="7.5" fill="var(--ok)" />
            <path
              d="M4.6 8.2 6.9 10.5 11.5 5.7"
              fill="none"
              stroke="var(--on-ok, #0b160e)"
              stroke-width="1.8"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
          <!-- In Progress: accent ring with pulsing dot -->
          <svg v-else-if="item.inProgress" viewBox="0 0 16 16" width="15" height="15">
            <circle
              cx="8"
              cy="8"
              r="6.5"
              fill="var(--accent-bg)"
              stroke="var(--accent)"
              stroke-width="1.6"
            />
            <circle cx="8" cy="8" r="2.6" fill="var(--accent)" class="todo-dot-pulse" />
          </svg>
          <!-- Pending: clean hollow circle -->
          <svg v-else viewBox="0 0 16 16" width="15" height="15">
            <circle
              cx="8"
              cy="8"
              r="6.5"
              fill="none"
              stroke="var(--border)"
              stroke-width="1.5"
            />
          </svg>
        </span>

        <div class="todo-row-content">
          <span v-if="item.role" class="todo-role-badge">{{ item.role }}</span>
          <span class="todo-row-text">{{ item.body }}</span>
        </div>
      </div>
    </div>
  </div>
</template>
