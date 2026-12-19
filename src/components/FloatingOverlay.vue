<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import ApprovalPanel from './ApprovalPanel.vue';
import ReviewPanel from './ReviewPanel.vue';
import TabOverview from './TabOverview.vue';
import ConfigForm from './ConfigForm.vue';
import ModePanel from './ModePanel.vue';
import WorkflowBar from './WorkflowBar.vue';
import LogViewer from './LogViewer.vue';
import TodoChecklist from './TodoChecklist.vue';
import HealthCheckCard from './HealthCheckCard.vue';
import UpdateNotice from './UpdateNotice.vue';
import PanelFooter from './PanelFooter.vue';
import ModelLockRows from './ModelLockRows.vue';
import GoalQueueCard from './GoalQueueCard.vue';
import {
  INTERVAL_OPTIONS,
  THINKING_OPTIONS,
  formatClock,
  formatCredits,
  formatPct,
  formatResetTime,
  formatTokens,
  levelColor,
  usePanelController,
} from '../composables/usePanelController';
import { IS_STORE_BUILD } from '../core/build-flags';

const PREFS_KEY = 'gwa_pill_prefs_v1';

const {
  snapshot,
  manualTabId,
  selectTab,
  discoveringMcps,
  discoverMcpError,
  discoveringModels,
  sessionList,
  selectedTabId,
  currentSession,
  isActiveSession,
  showGoalQueue,
  anyApprovalCount,
  anyReviewCount,
  showUpdateBanner,
  onCheckUpdate,
  onDismissUpdate,
  tierLabel,
  effectiveConfig,
  tabOverrideCount,
  maxRoundsText,
  statusSummary,
  sendBg,
  onStartGoal,
  onUpdateConfig,
  onUpdateTabOverrides,
  onResetTabOverrides,
  onApplyWorkflowPreset,
  onSetThinking,
  onSetModelLock,
  onDiscoverModels,
  onDiscoverMcps,
  healthReport,
  healthRunning,
  healthError,
  onRunHealthCheck,
  onExportReport,
} = usePanelController({
  autoReconnect: true,
  emptySessionHint: '等待页面连接…',
  portName: 'gwa-overlay',
});

const expanded = ref(false);
const activeView = ref<'usage' | 'goal' | 'modes' | 'tools' | 'tabs' | 'todo'>('usage');
const lightTheme = ref(false);
const rootRef = ref<HTMLElement | null>(null);
const customPos = ref<{ left: number; top: number } | null>(null);
const isDragging = ref(false);

let themeObserver: MutationObserver | null = null;
let colorSchemeMql: MediaQueryList | null = null;
let dragging = false;
let moved = false;
let startX = 0;
let startY = 0;
let originLeft = 0;
let originTop = 0;

function detectLightTheme(): boolean {
  const htmlCls = document.documentElement?.className || '';
  const bodyCls = document.body?.className || '';
  const combinedCls = `${htmlCls} ${bodyCls}`;
  if (combinedCls.includes('dark-theme')) return false;
  if (combinedCls.includes('light-theme')) return true;
  const scheme =
    document.documentElement?.getAttribute('data-theme') ||
    document.body?.getAttribute('data-theme') ||
    '';
  if (/dark/i.test(scheme)) return false;
  if (/light/i.test(scheme)) return true;
  const bg =
    (document.body && getComputedStyle(document.body).backgroundColor) ||
    (document.documentElement && getComputedStyle(document.documentElement).backgroundColor) ||
    '';
  const m = bg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([0-9.]+))?/);
  if (m && (m[4] === undefined || Number(m[4]) > 0.1)) {
    return (Number(m[1]) + Number(m[2]) + Number(m[3])) / 3 > 128;
  }
  return Boolean(window.matchMedia?.('(prefers-color-scheme: light)').matches);
}

function clampPosition(left: number, top: number) {
  const w = rootRef.value?.getBoundingClientRect().width || 220;
  const maxL = Math.max(8, window.innerWidth - Math.max(w, 160) - 8);
  const maxT = Math.max(8, window.innerHeight - 46);
  return {
    left: Math.min(Math.max(8, left), maxL),
    top: Math.min(Math.max(8, top), maxT),
  };
}

function savePrefs() {
  try {
    localStorage.setItem(
      PREFS_KEY,
      JSON.stringify({ expanded: expanded.value, pos: customPos.value })
    );
  } catch {}
}

function loadPrefs() {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (typeof parsed?.expanded === 'boolean') expanded.value = parsed.expanded;
    if (typeof parsed?.pos?.left === 'number' && typeof parsed?.pos?.top === 'number') {
      customPos.value = clampPosition(parsed.pos.left, parsed.pos.top);
    }
  } catch {}
}

function onPointerDown(e: PointerEvent) {
  if (e.button !== 0) return;
  if ((e.target as Element)?.closest?.('button, select, a')) return;
  dragging = true;
  moved = false;
  startX = e.clientX;
  startY = e.clientY;
  const rect = rootRef.value?.getBoundingClientRect();
  originLeft = rect ? rect.left : window.innerWidth - 380;
  originTop = rect ? rect.top : 12;
  (e.currentTarget as HTMLElement)?.setPointerCapture?.(e.pointerId);
}

function onPointerMove(e: PointerEvent) {
  if (!dragging) return;
  const dx = e.clientX - startX;
  const dy = e.clientY - startY;
  if (!moved && Math.hypot(dx, dy) > 4) {
    moved = true;
    isDragging.value = true;
  }
  if (moved) {
    customPos.value = clampPosition(originLeft + dx, originTop + dy);
  }
}

function onPointerUp(e: PointerEvent, targetView: 'usage' | 'goal' | 'tools' | 'tabs' | 'todo') {
  if (!dragging) return;
  dragging = false;
  isDragging.value = false;
  try {
    (e.currentTarget as HTMLElement)?.releasePointerCapture?.(e.pointerId);
  } catch {}
  if (moved) {
    savePrefs();
  } else {
    if (expanded.value && activeView.value === targetView) {
      expanded.value = false;
    } else {
      activeView.value = targetView;
      expanded.value = true;
    }
    savePrefs();
  }
}

function onKeyDown(e: KeyboardEvent) {
  if (!e.isTrusted || e.isComposing) return;
  if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.key.toLowerCase() === 'g') {
    e.preventDefault();
    expanded.value = !expanded.value;
    savePrefs();
    return;
  }
  if (e.key === 'Escape' && expanded.value) {
    expanded.value = false;
    savePrefs();
  }
}

function onResize() {
  if (customPos.value) {
    customPos.value = clampPosition(customPos.value.left, customPos.value.top);
  }
}

function syncTheme() {
  lightTheme.value = detectLightTheme();
}

onMounted(() => {
  syncTheme();
  loadPrefs();
  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('resize', onResize);
  themeObserver = new MutationObserver(syncTheme);
  if (document.documentElement) {
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'data-theme', 'style'],
    });
  }
  if (document.body) {
    themeObserver.observe(document.body, {
      attributes: true,
      attributeFilter: ['class', 'data-theme', 'style'],
    });
  }
  if (window.matchMedia) {
    colorSchemeMql = window.matchMedia('(prefers-color-scheme: light)');
    colorSchemeMql.addEventListener?.('change', syncTheme);
  }
});

onUnmounted(() => {
  window.removeEventListener('keydown', onKeyDown, true);
  window.removeEventListener('resize', onResize);
  themeObserver?.disconnect();
  colorSchemeMql?.removeEventListener?.('change', syncTheme);
});

const rootStyle = computed(() => {
  if (!customPos.value) return {};
  const cardW = !expanded.value
    ? 220
    : activeView.value === 'goal'
      ? 440
      : activeView.value === 'tools'
        ? 380
        : activeView.value === 'tabs'
          ? 360
          : 344;
  const safeLeft = Math.min(customPos.value.left, Math.max(12, window.innerWidth - cardW - 12));
  return {
    left: `${safeLeft}px`,
    top: `${customPos.value.top}px`,
    right: 'auto',
    alignItems: 'flex-start',
  };
});

const fiveHourly = computed(() => snapshot.value.usage.data?.fiveHourly || null);
const weekly = computed(() => snapshot.value.usage.data?.weekly || null);
const modelBadges = computed(() => {
  const lock = snapshot.value.modelLock;
  if (!lock) return [];
  const labelOf = (id: string | null, fallback?: string) => {
    if (!id) return '';
    return snapshot.value.availableModels.find((m) => m.id === id)?.label || fallback || id;
  };
  const chatLabel = labelOf(lock.chatModelId, lock.chatModelLabel);
  const taskLabel = labelOf(lock.taskModelId, lock.taskModelLabel);
  if (lock.chatModelId && lock.chatModelId === lock.taskModelId && chatLabel) {
    return [{ text: chatLabel, title: `对话与任务模式均锁定 ${chatLabel}` }];
  }
  const out: { text: string; title: string }[] = [];
  if (chatLabel) out.push({ text: `对 ${chatLabel}`, title: `对话模式锁定 ${chatLabel}` });
  if (taskLabel) out.push({ text: `任 ${taskLabel}`, title: `任务模式锁定 ${taskLabel}` });
  return out;
});

const r5 = computed(() =>
  typeof fiveHourly.value?.percentageUsed === 'number' ? fiveHourly.value.percentageUsed : null
);
const rw = computed(() =>
  typeof weekly.value?.percentageUsed === 'number' ? weekly.value.percentageUsed : null
);

const tpsData = computed(() => currentSession.value?.tps || null);

const tpsChart = computed(() => {
  const samples = tpsData.value?.samples || [];
  if (samples.length === 0) return null;

  const W = 280;
  const H = 52;
  const padX = 3;
  const padY = 6;
  const usableW = W - padX * 2;
  const usableH = H - padY * 2;

  const maxV = Math.max(...samples);
  const minV = Math.min(...samples);
  const lo = Math.max(0, minV - (maxV - minV) * 0.15);
  const hi = Math.max(lo + 6, maxV + (maxV - minV) * 0.12);
  const span = hi - lo;

  const toY = (v: number) => padY + usableH - ((v - lo) / span) * usableH;

  const pts =
    samples.length === 1
      ? [
          { x: padX, y: toY(samples[0]) },
          { x: W - padX, y: toY(samples[0]) },
        ]
      : samples.map((v, i) => ({
          x: padX + (i / (samples.length - 1)) * usableW,
          y: toY(v),
        }));

  let line = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  for (let i = 1; i < pts.length; i++) {
    const prev = pts[i - 1];
    const cur = pts[i];
    const midX = ((prev.x + cur.x) / 2).toFixed(1);
    line += ` Q ${prev.x.toFixed(1)} ${prev.y.toFixed(1)}, ${midX} ${((prev.y + cur.y) / 2).toFixed(1)}`;
  }
  const last = pts[pts.length - 1];
  line += ` L ${last.x.toFixed(1)} ${last.y.toFixed(1)}`;

  const area = `${line} L ${last.x.toFixed(1)} ${H} L ${pts[0].x.toFixed(1)} ${H} Z`;
  const avgY = tpsData.value?.avg ? toY(tpsData.value.avg) : null;

  return { line, area, last, avgY };
});

const goalPillText = computed(() => {
  const s = currentSession.value;
  const todoSuffix =
    s?.todoProgress && !showTodoPill.value
      ? ` · ${s.todoProgress.done}/${s.todoProgress.total}`
      : '';
  if (!s || s.status === 'idle' || s.status === 'stopped') {
    return s?.todoProgress ? `进度 ${s.todoProgress.done}/${s.todoProgress.total}` : 'Goal';
  }
  if (s.status === 'waiting_gen') {
    if (snapshot.value.config.waitForSubagents !== false && s.runningSubagentsCount > 0) {
      return `等子任务 (${s.runningSubagentsCount})`;
    }
    return `Goal ${s.currentRound}/${maxRoundsText.value}${todoSuffix}`;
  }
  if (s.status === 'cooldown') return `Goal ${s.currentRound} (${s.cooldownLeft}s)${todoSuffix}`;
  if (s.status === 'waiting_approval') return '待审批';
  if (s.status === 'waiting_quota') return '等额度';
  if (s.status === 'pending_plan') return '待确认方案';
  if (s.status === 'pending_review') return `待验收${todoSuffix}`;
  if (s.status === 'paused') return `暂停 ${s.currentRound}${todoSuffix}`;
  if (s.status === 'completed') return `已完成${todoSuffix}`;
  return 'Goal';
});

const goalPillColor = computed(() => {
  const s = currentSession.value;
  if (!s || s.status === 'idle' || s.status === 'stopped') return 'var(--muted)';
  if (s.status === 'waiting_gen' || s.status === 'cooldown') return 'var(--ok)';
  if (s.status === 'waiting_approval') return 'var(--danger)';
  if (s.status === 'pending_review' || s.status === 'completed') return 'var(--accent)';
  return 'var(--warn)';
});

const showGoalPill = computed(() => {
  const s = currentSession.value;
  return Boolean(s?.status && s.status !== 'idle');
});

const showTodoPill = computed(() => {
  const s = currentSession.value;
  return Boolean(snapshot.value.config.floatingTodoPill !== false && s?.todoProgress);
});

const todoAllDone = computed(() => {
  const tp = currentSession.value?.todoProgress;
  return Boolean(tp && tp.total > 0 && tp.done === tp.total);
});

const todoPillCirc = 2 * Math.PI * 5.2;
const todoPillOffset = computed(() => {
  const tp = currentSession.value?.todoProgress;
  if (!tp || !tp.total) return todoPillCirc;
  return todoPillCirc * (1 - tp.done / tp.total);
});

const currentTodoActiveText = computed(() => {
  const tp = currentSession.value?.todoProgress;
  if (!tp || todoAllDone.value) return '';
  const target = tp.items.find((i) => !i.done && i.inProgress) || tp.items.find((i) => !i.done);
  if (!target) return '';
  const m = target.text.match(/^\[([^\]]{1,20})\]\s*(.+)$/);
  return m ? `${m[1].trim()}: ${m[2].trim()}` : target.text;
});

const isGoalEnded = computed(() => {
  const st = currentSession.value?.status;
  return st === 'completed' || st === 'stopped';
});

const goalDotColor = computed(() => {
  const st = currentSession.value?.status;
  if (st === 'completed' || st === 'stopped' || st === 'waiting_approval') return 'var(--danger)';
  if (st === 'waiting_gen' || st === 'cooldown') return 'var(--ok)';
  if (st === 'pending_review') return 'var(--accent)';
  return 'var(--warn)';
});

const tabsDotColor = computed(() => {
  if (anyApprovalCount.value > 0) return 'var(--danger)';
  if (anyReviewCount.value > 0) return 'var(--accent)';
  if (
    sessionList.value.some((s) => ['waiting_gen', 'cooldown', 'waiting_quota'].includes(s.status))
  ) {
    return 'var(--ok)';
  }
  return 'var(--muted)';
});

const usageDotColor = computed(() => {
  if (snapshot.value.usage.error) return 'var(--danger)';
  const maxRatio =
    r5.value !== null && rw.value !== null ? Math.max(r5.value, rw.value) : (r5.value ?? rw.value);
  return levelColor(maxRatio);
});

function onSelectInterval(e: Event) {
  const val = Number((e.target as HTMLSelectElement).value) || 60_000;
  sendBg({ type: 'PANEL_SET_USAGE_INTERVAL', intervalMs: val });
}

function closeCard() {
  expanded.value = false;
  savePrefs();
}
</script>

<template>
  <div ref="rootRef" class="gum-root" :class="{ 'gum-light': lightTheme }" :style="rootStyle">
    <!-- Dynamic Split Pills Row -->
    <div class="gum-island-row">
      <!-- Pill 0: Global Pending Approval Pill (Appears whenever ANY tool needs approval, even outside Goal mode) -->
      <div
        v-if="anyApprovalCount > 0"
        class="gum-pill gum-pill-dot-only"
        :class="{
          'gum-dragging': isDragging,
          'gum-pill-active': expanded && activeView === 'tools',
        }"
        style="border-color: var(--danger)"
        title="有 MCP 工具待审批，点击立即处理"
        @pointerdown="onPointerDown"
        @pointermove="onPointerMove"
        @pointerup="(e) => onPointerUp(e, 'tools')"
      >
        <span class="gum-dot gum-dot-pulse" style="background-color: var(--danger)" />
        <span class="gum-pill-val" style="color: var(--danger)">
          待审批{{ anyApprovalCount > 1 ? ` ${anyApprovalCount}` : '' }}
        </span>
      </div>

      <!-- Pill A: Dynamic Goal Pill (Hidden when idle; red dot when ended; live progress when active) -->
      <div
        v-if="showGoalPill"
        class="gum-pill"
        :class="{
          'gum-dragging': isDragging,
          'gum-pill-active': expanded && activeView === 'goal',
          'gum-pill-dot-only': isGoalEnded,
        }"
        :title="isGoalEnded ? 'Goal 已结束，点击查看结果' : '点击展开 Goal 面板，按住可拖动'"
        @pointerdown="onPointerDown"
        @pointermove="onPointerMove"
        @pointerup="(e) => onPointerUp(e, 'goal')"
      >
        <span
          class="gum-dot"
          :class="{
            'gum-dot-pulse': isActiveSession || currentSession?.status === 'waiting_approval',
          }"
          :style="{ backgroundColor: goalDotColor }"
        />
        <span v-if="!isGoalEnded" class="gum-pill-val" :style="{ color: goalPillColor }">
          {{ goalPillText }}
        </span>
        <span v-else class="gum-pill-label" style="color: var(--danger); font-weight: 600">
          Goal
        </span>
        <button
          v-if="isActiveSession && currentSession"
          type="button"
          class="gum-quick-stop"
          title="立即停止当前 Goal"
          @click.stop="sendBg({ type: 'PANEL_STOP_GOAL', tabId: currentSession.tabId })"
        >
          停
        </button>
      </div>

      <!-- Pill T: Independent Floating Todo Pill (Visible when checklist detected & enabled) -->
      <div
        v-if="showTodoPill && currentSession?.todoProgress"
        class="gum-pill gum-pill-dot-only"
        :class="{
          'gum-dragging': isDragging,
          'gum-pill-active': expanded && activeView === 'todo',
        }"
        :title="
          currentTodoActiveText
            ? `当前进行：${currentTodoActiveText}（点击展开清单）`
            : '点击展开独立任务清单，按住可拖动'
        "
        @pointerdown="onPointerDown"
        @pointermove="onPointerMove"
        @pointerup="(e) => onPointerUp(e, 'todo')"
      >
        <svg viewBox="0 0 14 14" width="14" height="14" style="flex-shrink: 0" aria-hidden="true">
          <circle cx="7" cy="7" r="5.2" fill="none" stroke="var(--track)" stroke-width="1.9" />
          <circle
            cx="7"
            cy="7"
            r="5.2"
            fill="none"
            :stroke="todoAllDone ? 'var(--ok)' : 'var(--accent)'"
            stroke-width="1.9"
            stroke-linecap="round"
            :stroke-dasharray="todoPillCirc"
            :stroke-dashoffset="todoPillOffset"
            transform="rotate(-90 7 7)"
            style="transition: stroke-dashoffset 0.28s ease"
          />
          <path
            v-if="todoAllDone"
            d="M4.6 7.2 6.3 8.8 9.6 5.4"
            fill="none"
            stroke="var(--ok)"
            stroke-width="1.6"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
        <span v-if="!currentTodoActiveText" class="gum-pill-label">Todo</span>
        <span class="gum-pill-val" :style="{ color: todoAllDone ? 'var(--ok)' : 'var(--accent)' }">
          {{ currentSession.todoProgress.done }}/{{ currentSession.todoProgress.total }}
        </span>
        <template v-if="currentTodoActiveText">
          <span class="gum-sep" />
          <span class="gum-todo-active-text">{{ currentTodoActiveText }}</span>
        </template>
      </div>

      <!-- Pill B: Dynamic Multi-Tab Pill (Only visible when >1 Gemini tabs open) -->
      <div
        v-if="sessionList.length > 1"
        class="gum-pill gum-pill-dot-only"
        :class="{
          'gum-dragging': isDragging,
          'gum-pill-active': expanded && activeView === 'tabs',
        }"
        title="点击切换 Gemini 标签页，按住可拖动"
        @pointerdown="onPointerDown"
        @pointermove="onPointerMove"
        @pointerup="(e) => onPointerUp(e, 'tabs')"
      >
        <span class="gum-dot" :style="{ backgroundColor: tabsDotColor }" />
        <span class="gum-pill-val">{{ sessionList.length }}</span>
        <span class="gum-pill-label">Tabs</span>
      </div>

      <!-- Pill C: Primary Usage Pill (Always visible, ultra-clean) -->
      <div
        class="gum-pill"
        :class="{
          'gum-dragging': isDragging,
          'gum-pill-active': expanded && activeView === 'usage',
        }"
        title="点击展开/收起用量详情，按住可拖动（快捷键 Alt+G）"
        @pointerdown="onPointerDown"
        @pointermove="onPointerMove"
        @pointerup="(e) => onPointerUp(e, 'usage')"
      >
        <span class="gum-dot" :style="{ backgroundColor: usageDotColor }" />

        <span class="gum-pill-item">
          <span class="gum-pill-label">5h</span>
          <span class="gum-pill-val" :style="{ color: levelColor(r5) }">{{
            formatPct(r5, true)
          }}</span>
        </span>

        <span class="gum-sep" />

        <span class="gum-pill-item">
          <span class="gum-pill-label">周</span>
          <span class="gum-pill-val" :style="{ color: levelColor(rw) }">{{
            formatPct(rw, true)
          }}</span>
        </span>

        <button
          type="button"
          class="gum-icon-btn"
          :class="{ 'gum-spin': snapshot.usage.loading }"
          title="立即刷新额度"
          @click.stop="sendBg({ type: 'PANEL_REFRESH_USAGE' })"
        >
          <svg
            viewBox="0 0 24 24"
            width="14"
            height="14"
            fill="none"
            stroke="currentColor"
            stroke-width="2.1"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <path d="M21 12a9 9 0 1 1-2.64-6.36" />
            <polyline points="21 3 21 9 15 9" />
          </svg>
        </button>
      </div>
    </div>

    <!-- Standalone Floating Todo Card (Lightweight, focused checklist popover) -->
    <div v-if="expanded && activeView === 'todo'" class="gum-card" style="width: 356px">
      <div class="gum-card-head" style="margin-bottom: 10px">
        <div class="gum-card-title-wrap">
          <span class="gum-card-title">任务进度</span>
          <span v-if="currentSession?.isTaskMode" class="gum-tier-badge">任务模式</span>
        </div>
        <div class="gum-footer-group">
          <button
            type="button"
            class="text-action-btn"
            style="font-size: 11px"
            title="前往 Goal 控制台"
            @click="activeView = 'goal'"
          >
            Goal ↗
          </button>
          <button
            type="button"
            class="gum-icon-btn"
            style="font-size: 16px"
            title="收起 (Esc)"
            @click="closeCard"
          >
            ×
          </button>
        </div>
      </div>

      <TodoChecklist
        v-if="currentSession?.todoProgress"
        :progress="currentSession.todoProgress"
        :active="isActiveSession"
        :frameless="true"
        max-list-height="380px"
      />
      <div v-else class="orch-hint" style="padding: 12px 0; text-align: center">
        当前对话暂无可识别的任务清单
      </div>
    </div>

    <!-- Compact Dropdown Card (No Fullscreen Dimming, Dynamic Width by Tab) -->
    <div
      v-else-if="expanded"
      class="gum-card"
      :class="{
        'gum-card-approval': activeView === 'tools',
        'gum-card-goal': activeView === 'goal',
        'gum-card-tabs': activeView === 'tabs',
      }"
    >
      <div class="gum-card-head">
        <div class="gum-card-title-wrap">
          <span class="gum-card-title">Bri Web Agent</span>
        </div>
        <div class="gum-footer-group">
          <button
            type="button"
            class="gum-icon-btn"
            :class="{ 'gum-spin': snapshot.usage.loading }"
            title="立即刷新"
            @click="sendBg({ type: 'PANEL_REFRESH_USAGE' })"
          >
            <svg
              viewBox="0 0 24 24"
              width="14"
              height="14"
              fill="none"
              stroke="currentColor"
              stroke-width="2.1"
              stroke-linecap="round"
              stroke-linejoin="round"
            >
              <path d="M21 12a9 9 0 1 1-2.64-6.36" />
              <polyline points="21 3 21 9 15 9" />
            </svg>
          </button>
          <button
            type="button"
            class="gum-icon-btn"
            style="font-size: 16px"
            title="收起 (Esc)"
            @click="closeCard"
          >
            ×
          </button>
        </div>
      </div>

      <!-- 4 Flat Independent Tabs -->
      <div class="gum-tabs">
        <button
          type="button"
          class="gum-tab"
          :class="{ active: activeView === 'usage' }"
          @click="activeView = 'usage'"
        >
          用量
        </button>
        <button
          type="button"
          class="gum-tab"
          :class="{ active: activeView === 'goal' }"
          @click="activeView = 'goal'"
        >
          Goal{{ anyReviewCount > 0 ? ' !' : '' }}
        </button>
        <button
          type="button"
          class="gum-tab"
          :class="{ active: activeView === 'modes' }"
          @click="activeView = 'modes'"
        >
          模式<span
            v-if="tabOverrideCount > 0"
            style="color: var(--accent); margin-left: 2px; font-size: 10px"
            >●</span
          >
        </button>
        <button
          type="button"
          class="gum-tab"
          :class="{ active: activeView === 'tools' }"
          @click="activeView = 'tools'"
        >
          工具<span v-if="anyApprovalCount > 0" style="color: var(--danger); margin-left: 3px"
            >●</span
          ><span
            v-else-if="showUpdateBanner"
            style="color: var(--accent); margin-left: 2px; font-size: 10px"
            >●</span
          >
        </button>
        <button
          type="button"
          class="gum-tab"
          :class="{ active: activeView === 'tabs' }"
          @click="activeView = 'tabs'"
        >
          标签 ({{ sessionList.length }})
        </button>
      </div>

      <UpdateNotice
        v-if="showUpdateBanner"
        :update="snapshot.update"
        variant="banner"
        @check="onCheckUpdate"
        @dismiss="onDismissUpdate"
      />

      <!-- Tab 1: Pure Usage Monitor -->
      <template v-if="activeView === 'usage'">
        <div v-if="snapshot.usage.error" class="gum-error">
          刷新失败：{{ snapshot.usage.error }}
        </div>

        <template v-if="snapshot.usage.data">
          <div class="gum-pool">
            <div class="gum-pool-top">
              <span class="gum-pool-name">当前用量（5 小时窗口）</span>
              <span class="gum-pool-pct" :style="{ color: levelColor(r5) }">
                {{ r5 !== null ? `已用 ${formatPct(r5, false)}` : '--' }}
              </span>
            </div>
            <div class="gum-bar-track">
              <div
                class="gum-bar-fill"
                :style="{
                  width: `${r5 !== null ? Math.min(100, Math.max(r5 > 0 ? 1.5 : 0, r5 * 100)) : 0}%`,
                  backgroundColor: levelColor(r5),
                }"
              />
            </div>
            <div class="gum-pool-meta">
              <span>{{ formatResetTime(fiveHourly?.windowRefreshesAt) }}</span>
              <span>{{ formatCredits(fiveHourly?.remainingCredits) }}</span>
            </div>
          </div>

          <div class="gum-pool">
            <div class="gum-pool-top">
              <span class="gum-pool-name">每周限额（7 天窗口）</span>
              <span class="gum-pool-pct" :style="{ color: levelColor(rw) }">
                {{ rw !== null ? `已用 ${formatPct(rw, false)}` : '--' }}
              </span>
            </div>
            <div class="gum-bar-track">
              <div
                class="gum-bar-fill"
                :style="{
                  width: `${rw !== null ? Math.min(100, Math.max(rw > 0 ? 1.5 : 0, rw * 100)) : 0}%`,
                  backgroundColor: levelColor(rw),
                }"
              />
            </div>
            <div class="gum-pool-meta">
              <span>{{ formatResetTime(weekly?.windowRefreshesAt) }}</span>
              <span>{{ formatCredits(weekly?.remainingCredits) }}</span>
            </div>
          </div>

          <div
            v-if="currentSession && currentSession.contextTokens > 0"
            class="gum-pool"
            style="margin-bottom: 6px"
          >
            <div class="gum-pool-top">
              <span class="gum-pool-name">当前对话上下文（本地估算）</span>
              <span class="gum-pool-pct" style="color: var(--accent)">
                ~{{ formatTokens(currentSession.contextTokens) }} / 1M
              </span>
            </div>
            <div class="gum-bar-track">
              <div
                class="gum-bar-fill"
                :style="{
                  width: `${Math.min(100, Math.max(1.5, (currentSession.contextTokens / 1_000_000) * 100))}%`,
                  backgroundColor:
                    currentSession.contextTokens / 1_000_000 >= 0.6
                      ? levelColor(currentSession.contextTokens / 1_000_000)
                      : 'var(--accent)',
                }"
              />
            </div>
            <div class="gum-pool-meta">
              <span>
                {{
                  currentSession.contextSource === 'network'
                    ? `含思考与工具 · ${currentSession.contextTurns} 轮`
                    : `仅可见 DOM · ${currentSession.contextTurns} 轮（刷新页更准）`
                }}
              </span>
              <span>{{ ((currentSession.contextTokens / 1_000_000) * 100).toFixed(1) }}%</span>
            </div>
          </div>
        </template>
        <div v-else-if="!snapshot.usage.error" class="gum-pool-meta" style="margin-bottom: 10px">
          正在加载用量数据…
        </div>

        <!-- Live Output TPS Sparkline -->
        <div class="gum-tps-box">
          <div class="gum-tps-head">
            <span class="gum-tps-title">
              <span
                class="gum-dot"
                :class="{ 'gum-dot-pulse': tpsData?.active }"
                :style="{ backgroundColor: tpsData?.active ? 'var(--ok)' : 'var(--muted)' }"
              />
              <span>输出速度 (TPS)</span>
            </span>
            <span
              class="gum-pool-pct"
              :style="{ color: tpsData?.active ? 'var(--ok)' : 'var(--accent)' }"
            >
              {{
                tpsData && tpsData.current > 0 ? `${tpsData.current.toFixed(1)} tok/s` : '-- tok/s'
              }}
            </span>
          </div>

          <div class="gum-tps-svg-wrap">
            <svg
              v-if="tpsChart"
              viewBox="0 0 280 52"
              preserveAspectRatio="none"
              style="width: 100%; height: 100%; display: block"
            >
              <defs>
                <linearGradient id="gwaTpsGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop
                    offset="0%"
                    :stop-color="tpsData?.active ? 'var(--ok)' : 'var(--accent)'"
                    stop-opacity="0.32"
                  />
                  <stop
                    offset="100%"
                    :stop-color="tpsData?.active ? 'var(--ok)' : 'var(--accent)'"
                    stop-opacity="0.02"
                  />
                </linearGradient>
              </defs>
              <line
                v-if="tpsChart.avgY !== null"
                x1="0"
                :y1="tpsChart.avgY"
                x2="280"
                :y2="tpsChart.avgY"
                stroke="var(--hairline)"
                stroke-width="1"
                stroke-dasharray="3 3"
              />
              <path :d="tpsChart.area" fill="url(#gwaTpsGrad)" />
              <path
                :d="tpsChart.line"
                fill="none"
                :stroke="tpsData?.active ? 'var(--ok)' : 'var(--accent)'"
                stroke-width="1.75"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
              <circle
                :cx="tpsChart.last.x"
                :cy="tpsChart.last.y"
                r="2.8"
                :fill="tpsData?.active ? 'var(--ok)' : 'var(--accent)'"
              />
            </svg>
            <span v-else class="gum-tps-empty">等待模型输出时自动采集速度曲线…</span>
          </div>

          <div class="gum-tps-stats">
            <span
              >最高
              <strong>{{
                tpsData && tpsData.max > 0 ? tpsData.max.toFixed(1) : '--'
              }}</strong></span
            >
            <span
              >最低
              <strong>{{
                tpsData && tpsData.min > 0 ? tpsData.min.toFixed(1) : '--'
              }}</strong></span
            >
            <span
              >均值
              <strong>{{ tpsData && tpsData.avg > 0 ? tpsData.avg.toFixed(1) : '--' }}</strong>
              tok/s</span
            >
          </div>
        </div>

        <div class="gum-divider" />

        <div class="gum-footer">
          <div class="gum-footer-group">
            <span>刷新</span>
            <select
              class="gum-select"
              :value="snapshot.usage.intervalMs"
              @change="onSelectInterval"
            >
              <option v-for="opt in INTERVAL_OPTIONS" :key="opt.ms" :value="opt.ms">
                {{ opt.label }}
              </option>
            </select>
          </div>
          <div class="gum-footer-group">
            <span>{{ formatClock(snapshot.usage.data?.fetchedAt) }}</span>
            <a
              class="gum-link"
              href="https://gemini.google.com/usage"
              target="_blank"
              rel="noopener noreferrer"
            >
              详情
            </a>
          </div>
        </div>
      </template>

      <!-- Tab 2: Goal Controls, Review, Config & Logs -->
      <template v-else-if="activeView === 'goal'">
        <!-- Real-Time Todo Progress Bar (Auto-extracted from model checklist) -->
        <TodoChecklist
          v-if="currentSession?.todoProgress"
          :progress="currentSession.todoProgress"
          :active="isActiveSession"
          :collapsible="true"
          :default-expanded="true"
          max-list-height="220px"
        />

        <div
          style="
            background: var(--surface-2);
            border-radius: 8px;
            padding: 8px 10px;
            font-size: 11.5px;
            margin-bottom: 8px;
          "
        >
          <span v-if="manualTabId !== null" @click="manualTabId = null"
            >固定 #{{ manualTabId }} · 取消固定 · </span
          >{{ statusSummary }}
        </div>

        <div v-if="currentSession" style="display: flex; gap: 6px; margin-bottom: 10px">
          <template v-if="isActiveSession">
            <button
              type="button"
              class="btn btn-warn"
              style="flex: 1"
              @click="sendBg({ type: 'PANEL_PAUSE_GOAL', tabId: currentSession.tabId })"
            >
              暂停
            </button>
            <button
              type="button"
              class="btn btn-danger"
              style="flex: 1"
              @click="sendBg({ type: 'PANEL_STOP_GOAL', tabId: currentSession.tabId })"
            >
              停止 Goal
            </button>
          </template>
          <template v-else-if="currentSession.status === 'paused'">
            <button
              type="button"
              class="btn btn-primary"
              style="flex: 1"
              @click="onStartGoal(currentSession.tabId, 'resume')"
            >
              继续 Goal
            </button>
            <button
              type="button"
              class="btn btn-danger"
              style="flex: 1"
              @click="sendBg({ type: 'PANEL_STOP_GOAL', tabId: currentSession.tabId })"
            >
              结束
            </button>
          </template>
          <template
            v-else-if="
              currentSession.status === 'pending_plan' || currentSession.status === 'pending_review'
            "
          >
            <button
              type="button"
              class="btn btn-danger"
              style="flex: 1"
              @click="sendBg({ type: 'PANEL_STOP_GOAL', tabId: currentSession.tabId })"
            >
              放弃并结束 Goal
            </button>
          </template>
          <button
            v-else-if="currentSession.startPending"
            type="button"
            class="btn btn-danger"
            style="flex: 1"
            @click="sendBg({ type: 'PANEL_STOP_GOAL', tabId: currentSession.tabId })"
          >
            取消启动
          </button>
          <template v-else>
            <button
              type="button"
              class="btn btn-primary"
              style="flex: 1"
              @click="onStartGoal(currentSession.tabId)"
            >
              {{ currentSession.status === 'idle' ? '开始 Goal' : '重新开始 Goal' }}
            </button>
          </template>
        </div>

        <ReviewPanel
          v-if="currentSession"
          :session="currentSession"
          @set-steering="
            (text) => sendBg({ type: 'PANEL_SET_STEERING', tabId: currentSession!.tabId, text })
          "
          @plan-decision="
            (decision, feedback) =>
              sendBg({
                type: 'PANEL_PLAN_DECISION',
                decisionId: currentSession!.decisionId || '',
                tabId: currentSession!.tabId,
                decision,
                feedback,
              })
          "
          @review-decision="
            (decision, feedback) =>
              sendBg({
                type: 'PANEL_REVIEW_DECISION',
                decisionId: currentSession!.decisionId || '',
                tabId: currentSession!.tabId,
                decision,
                feedback,
              })
          "
        />

        <GoalQueueCard
          v-show="showGoalQueue"
          :queue="snapshot.goalQueue"
          :auto-run="snapshot.queueAutoRun"
          :can-start="
            !!currentSession &&
            !currentSession.startPending &&
            ['idle', 'completed', 'stopped'].includes(currentSession.status)
          "
          @add="(text) => sendBg({ type: 'PANEL_QUEUE_ADD', text })"
          @remove="(id) => sendBg({ type: 'PANEL_QUEUE_REMOVE', id })"
          @move="(id, dir) => sendBg({ type: 'PANEL_QUEUE_MOVE', id, dir })"
          @set-auto-run="(enabled) => sendBg({ type: 'PANEL_QUEUE_SET_AUTORUN', enabled })"
          @start-next="() => currentSession && onStartGoal(currentSession.tabId, 'queue')"
        />

        <WorkflowBar
          :config="effectiveConfig"
          :session="currentSession"
          :is-active="isActiveSession"
          :tab-override-count="tabOverrideCount"
          @apply-preset="onApplyWorkflowPreset"
          @toggle-stage="onUpdateTabOverrides"
          @reset-tab="onResetTabOverrides"
          @open-modes="activeView = 'modes'"
        />

        <ConfigForm :config="effectiveConfig" @update="onUpdateConfig" />

        <LogViewer
          v-if="currentSession"
          :logs="currentSession.logs"
          :can-export="true"
          @clear="sendBg({ type: 'PANEL_CLEAR_LOGS', tabId: currentSession!.tabId })"
          @export-report="onExportReport"
        />
      </template>

      <!-- Tab 2.5: Independent Mode Settings (Plan / Multi-Agent / Evaluator) -->
      <template v-else-if="activeView === 'modes'">
        <ModePanel
          :global-config="snapshot.config"
          :effective-config="effectiveConfig"
          :tab-overrides="currentSession?.tabOverrides"
          :has-tab="Boolean(currentSession)"
          :tab-title="currentSession?.title"
          @update-global="onUpdateConfig"
          @update-tab="onUpdateTabOverrides"
          @reset-tab="onResetTabOverrides"
        />
      </template>

      <!-- Tab 3: Unified MCP Tools, Project Docs, Auto-Approval & Unlocks -->
      <template v-else-if="activeView === 'tools'">
        <ApprovalPanel
          :config="snapshot.config"
          :session="currentSession"
          :available-mcps="snapshot.availableMcps"
          :discovering-mcps="discoveringMcps"
          :discover-mcp-error="discoverMcpError"
          @update-config="onUpdateConfig"
          @discover-mcps="onDiscoverMcps"
          @approval-decision="
            (decision, denyFeedback) =>
              currentSession &&
              sendBg({
                type: 'PANEL_APPROVAL_DECISION',
                promptId: currentSession.pendingApproval?.id || '',
                tabId: currentSession.tabId,
                decision,
                denyFeedback,
              })
          "
          @revoke-session-allow="
            (rule) =>
              currentSession &&
              sendBg({ type: 'PANEL_REVOKE_SESSION_ALLOW', tabId: currentSession.tabId, rule })
          "
        />

        <HealthCheckCard
          :report="healthReport"
          :running="healthRunning"
          :error="healthError"
          @run="onRunHealthCheck"
        />

        <div class="card">
          <div class="section-title">
            <span>任务模式思考强度</span>
            <span class="status-inline">
              <span class="gum-dot" style="width: 6px; height: 6px; background: var(--ok)" />
              补丁运行中
            </span>
          </div>
          <div class="segmented" role="radiogroup" aria-label="任务模式思考强度">
            <button
              v-for="opt in THINKING_OPTIONS"
              :key="opt.level"
              type="button"
              class="seg-item"
              :class="{ active: snapshot.thinking?.level === opt.level }"
              @click="onSetThinking(opt.level)"
            >
              {{ opt.label }}
            </button>
            <button
              type="button"
              class="seg-item"
              :class="{ active: !snapshot.thinking }"
              @click="onSetThinking(null)"
            >
              不锁
            </button>
          </div>
          <ModelLockRows
            :model-lock="snapshot.modelLock"
            :available-models="snapshot.availableModels"
            :discovering="discoveringModels"
            @set-lock="onSetModelLock"
            @discover="onDiscoverModels"
          />
        </div>

        <div class="group-label">页面增强</div>
        <div class="card card-list">
          <div class="inset-row">
            <div class="setting-info">
              <span class="setting-label">长对话防卡顿</span>
              <span class="setting-desc">屏外消息按需渲染，降低超长对话内存占用</span>
            </div>
            <button
              type="button"
              role="switch"
              class="ios-switch"
              :aria-checked="snapshot.config.longChatPerfOpt"
              aria-label="长对话防卡顿"
              @click="onUpdateConfig({ longChatPerfOpt: !snapshot.config.longChatPerfOpt })"
            >
              <span class="ios-switch-thumb" />
            </button>
          </div>
          <div v-if="!IS_STORE_BUILD" class="inset-row">
            <div class="setting-info">
              <span class="setting-label">开发者模式</span>
              <span class="setting-desc">快捷键 Ctrl+Alt+D</span>
            </div>
            <a
              class="gum-link"
              href="https://gemini.google.com/devmode?hl=en"
              target="_blank"
              rel="noopener noreferrer"
            >
              打开 /devmode ↗
            </a>
          </div>
        </div>

        <UpdateNotice
          v-if="!IS_STORE_BUILD"
          :update="snapshot.update"
          variant="card"
          style="margin-bottom: 0"
          @check="onCheckUpdate"
          @dismiss="onDismissUpdate"
        />
      </template>

      <!-- Tab 5: Multi-Tab Overview & Switcher -->
      <template v-else>
        <TabOverview
          :sessions="snapshot.sessions"
          :selected-tab-id="selectedTabId"
          @select-tab="selectTab"
          @focus-tab="(id) => sendBg({ type: 'PANEL_FOCUS_TAB', tabId: id })"
          @stop-all="sendBg({ type: 'PANEL_STOP_ALL' })"
        />
        <div v-if="sessionList.length === 0" class="gum-pool-meta">
          当前没有已连接的 Gemini 标签页
        </div>
      </template>

      <PanelFooter
        :tier-label="tierLabel"
        :model-badges="modelBadges"
        :thinking-label="snapshot.thinking?.label"
      />
    </div>
  </div>
</template>
