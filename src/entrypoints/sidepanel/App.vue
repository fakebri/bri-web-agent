<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import QuotaBar from '../../components/QuotaBar.vue';
import ApprovalPanel from '../../components/ApprovalPanel.vue';
import ReviewPanel from '../../components/ReviewPanel.vue';
import TabOverview from '../../components/TabOverview.vue';
import ConfigForm from '../../components/ConfigForm.vue';
import LogViewer from '../../components/LogViewer.vue';
import {
  DEFAULT_CONFIG,
  type AgentConfig,
  type FullSnapshot,
  type PanelToBgMessage,
  type TabSessionState,
} from '../../core/types';

const snapshot = ref<FullSnapshot>({
  activeTabId: null,
  config: { ...DEFAULT_CONFIG },
  usage: { loading: false, error: null, data: null, intervalMs: 180_000 },
  thinking: null,
  availableMcps: [],
  sessions: {},
});

const manualTabId = ref<number | null>(null);
const discoveringMcps = ref(false);
const discoverMcpError = ref<string | null>(null);
let port: chrome.runtime.Port | null = null;

function sendBg(msg: PanelToBgMessage) {
  return chrome.runtime.sendMessage(msg).catch(() => {});
}

onMounted(() => {
  port = chrome.runtime.connect({ name: 'gwa-sidepanel' });
  port.onMessage.addListener((msg) => {
    if (msg && msg.type === 'SNAPSHOT' && msg.snapshot) {
      snapshot.value = msg.snapshot;
    }
  });
  sendBg({ type: 'PANEL_GET_SNAPSHOT' }).then((res: any) => {
    if (res && res.config) snapshot.value = res;
  });
});

onUnmounted(() => {
  try {
    port?.disconnect();
  } catch {}
});

const selectedTabId = computed<number | null>(() => {
  const sessions = snapshot.value.sessions;
  if (manualTabId.value !== null && sessions[manualTabId.value]) {
    return manualTabId.value;
  }
  if (snapshot.value.activeTabId !== null && sessions[snapshot.value.activeTabId]) {
    return snapshot.value.activeTabId;
  }
  const ids = Object.keys(sessions).map(Number);
  return ids.length > 0 ? ids[0] : null;
});

const currentSession = computed<TabSessionState | null>(() => {
  if (selectedTabId.value === null) return null;
  return snapshot.value.sessions[selectedTabId.value] || null;
});

const isActiveSession = computed(() => {
  const st = currentSession.value?.status;
  return (
    st === 'waiting_gen' ||
    st === 'cooldown' ||
    st === 'waiting_approval' ||
    st === 'waiting_quota'
  );
});

const maxRoundsText = computed(() =>
  snapshot.value.config.maxRounds > 0 ? String(snapshot.value.config.maxRounds) : '∞'
);

const statusSummary = computed(() => {
  const s = currentSession.value;
  if (!s) return '请先打开任意 https://gemini.google.com/ 页面';
  if (s.status === 'waiting_gen') {
    return `正在等待第 ${s.currentRound}/${maxRoundsText.value} 轮生成完成…`;
  }
  if (s.status === 'cooldown') {
    return `第 ${s.currentRound}/${maxRoundsText.value} 轮完成，${s.cooldownLeft} 秒后进入下一轮`;
  }
  if (s.status === 'waiting_quota' && s.quotaWakeAt) {
    const t = new Date(s.quotaWakeAt).toLocaleTimeString('zh-CN', {
      hour: '2-digit',
      minute: '2-digit',
    });
    return `额度休眠中：预计 ${t} 重置后自动唤醒续跑`;
  }
  return s.stopReason || `当前：${s.isTaskMode ? '任务模式' : '对话模式'} · 待机中`;
});

function onUpdateConfig(patch: Partial<AgentConfig>) {
  snapshot.value.config = { ...snapshot.value.config, ...patch };
  sendBg({ type: 'PANEL_UPDATE_CONFIG', patch });
}

const THINKING_OPTIONS = [
  { level: 3, label: '极低' },
  { level: 1, label: '低' },
  { level: 4, label: '中' },
  { level: 2, label: '高' },
];

function onSetThinking(level: number | null) {
  const opt = THINKING_OPTIONS.find((o) => o.level === level);
  const pref = opt ? { level: opt.level, label: opt.label, updatedAt: Date.now() } : null;
  snapshot.value.thinking = pref;
  sendBg({ type: 'PANEL_SET_THINKING', pref });
}

async function onDiscoverMcps() {
  discoveringMcps.value = true;
  discoverMcpError.value = null;
  try {
    const res: any = await sendBg({
      type: 'PANEL_DISCOVER_MCPS',
      tabId: selectedTabId.value ?? undefined,
    });
    if (res?.ok && Array.isArray(res.tools)) {
      snapshot.value.availableMcps = res.tools;
    } else {
      discoverMcpError.value = res?.error || '未获取到可用工具列表';
    }
  } catch {
    discoverMcpError.value = '获取工具列表失败';
  } finally {
    discoveringMcps.value = false;
  }
}
</script>

<template>
  <div style="padding: 12px; max-width: 520px; margin: 0 auto">
    <!-- Top Header -->
    <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 10px">
      <div style="display: flex; align-items: center; gap: 8px">
        <span
          class="dot"
          :class="{ 'dot-pulse': isActiveSession }"
          :style="{
            background: isActiveSession
              ? 'var(--ok)'
              : currentSession?.status === 'pending_review'
                ? 'var(--accent)'
                : currentSession?.status === 'paused'
                  ? 'var(--warn)'
                  : 'var(--muted)',
          }"
        />
        <span style="font-size: 14px; font-weight: 700">Gemini Web Agent</span>
        <span class="badge badge-muted">MV3</span>
      </div>
      <a
        href="https://gemini.google.com/devmode?hl=en"
        target="_blank"
        style="color: var(--accent); font-size: 11px; text-decoration: none"
      >
        /devmode ↗
      </a>
    </div>

    <!-- Quota & Thinking Telemetry -->
    <QuotaBar
      :usage="snapshot.usage"
      :thinking="snapshot.thinking"
      @refresh="sendBg({ type: 'PANEL_REFRESH_USAGE' })"
      @change-interval="(ms) => sendBg({ type: 'PANEL_SET_USAGE_INTERVAL', intervalMs: ms })"
    />

    <!-- Thinking Level Lock & Unlocks -->
    <div class="card">
      <div class="section-title">
        <span>任务模式思考强度</span>
        <span class="badge badge-muted">
          {{ snapshot.thinking ? `锁定：${snapshot.thinking.label}` : '跟随默认' }}
        </span>
      </div>
      <div style="display: flex; gap: 5px">
        <button
          v-for="opt in THINKING_OPTIONS"
          :key="opt.level"
          type="button"
          class="btn"
          :class="snapshot.thinking?.level === opt.level ? 'btn-primary' : 'btn-ghost'"
          style="flex: 1; padding: 5px 4px; font-size: 11.5px"
          @click="onSetThinking(opt.level)"
        >
          {{ opt.label }}
        </button>
        <button
          type="button"
          class="btn"
          :class="!snapshot.thinking ? 'btn-primary' : 'btn-ghost'"
          style="padding: 5px 8px; font-size: 11.5px"
          @click="onSetThinking(null)"
        >
          不锁
        </button>
      </div>
      <div
        style="
          display: flex;
          align-items: center;
          justify-content: space-between;
          margin-top: 10px;
          padding-top: 8px;
          border-top: 1px solid var(--border);
          font-size: 11.5px;
        "
      >
        <span style="color: var(--muted)">长对话渲染优化（防卡顿）</span>
        <button
          type="button"
          class="btn"
          :class="snapshot.config.longChatPerfOpt ? 'btn-ok' : 'btn-ghost'"
          style="padding: 2px 8px; font-size: 11px"
          @click="onUpdateConfig({ longChatPerfOpt: !snapshot.config.longChatPerfOpt })"
        >
          {{ snapshot.config.longChatPerfOpt ? '已开启' : '已关闭' }}
        </button>
      </div>
    </div>

    <!-- Multi-Tab Overview -->
    <TabOverview
      :sessions="snapshot.sessions"
      :selected-tab-id="selectedTabId"
      @select-tab="(id) => (manualTabId = id)"
      @focus-tab="(id) => sendBg({ type: 'PANEL_FOCUS_TAB', tabId: id })"
      @stop-all="sendBg({ type: 'PANEL_STOP_ALL' })"
    />

    <!-- Global MCP Tools & Auto-Approval -->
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
            tabId: currentSession.tabId,
            decision,
            denyFeedback,
          })
      "
    />

    <!-- Primary Controls for Selected Tab -->
    <div class="card">
      <div class="section-title">
        <span>当前会话控制</span>
        <div style="display: flex; align-items: center; gap: 5px">
          <span v-if="currentSession && currentSession.contextTokens > 0" class="badge badge-muted">
            ~{{
              currentSession.contextTokens >= 1000
                ? `${(currentSession.contextTokens / 1000).toFixed(1)}k`
                : currentSession.contextTokens
            }}
            tok
          </span>
          <span v-if="currentSession" class="badge badge-accent">
            轮次 {{ currentSession.currentRound }} / {{ maxRoundsText }}
          </span>
        </div>
      </div>

      <!-- Real-Time Todo Progress Bar (Auto-extracted from model checklist) -->
      <div
        v-if="currentSession?.todoProgress"
        style="
          background: var(--surface-2);
          border-radius: 8px;
          padding: 8px 10px;
          margin-bottom: 10px;
        "
      >
        <div
          style="
            display: flex;
            align-items: center;
            justify-content: space-between;
            font-size: 11.5px;
            font-weight: 600;
            margin-bottom: 5px;
          "
        >
          <span>任务进度</span>
          <span
            :style="{
              color:
                currentSession.todoProgress.done === currentSession.todoProgress.total
                  ? 'var(--ok)'
                  : 'var(--accent)',
            }"
          >
            {{ currentSession.todoProgress.done }}/{{ currentSession.todoProgress.total }}
            ({{
              Math.round(
                (currentSession.todoProgress.done / currentSession.todoProgress.total) * 100
              )
            }}%)
          </span>
        </div>
        <div
          style="
            height: 5px;
            border-radius: 99px;
            background: var(--border);
            overflow: hidden;
            margin-bottom: 6px;
          "
        >
          <div
            :style="{
              width: `${Math.round((currentSession.todoProgress.done / currentSession.todoProgress.total) * 100)}%`,
              height: '100%',
              borderRadius: '99px',
              background:
                currentSession.todoProgress.done === currentSession.todoProgress.total
                  ? 'var(--ok)'
                  : 'var(--accent)',
              transition: 'width 0.25s ease',
            }"
          />
        </div>
        <div style="display: flex; flex-direction: column; gap: 3px; max-height: 120px; overflow-y: auto">
          <div
            v-for="(item, idx) in currentSession.todoProgress.items"
            :key="idx"
            style="font-size: 11px; display: flex; gap: 5px; line-height: 1.35"
            :style="{
              color: item.done ? 'var(--muted)' : 'var(--text)',
              textDecoration: item.done ? 'line-through' : 'none',
            }"
          >
            <span :style="{ color: item.done ? 'var(--ok)' : item.inProgress ? 'var(--warn)' : 'var(--muted)' }">
              {{ item.done ? '✓' : item.inProgress ? '◐' : '○' }}
            </span>
            <span>{{ item.text }}</span>
          </div>
        </div>
      </div>

      <div
        style="
          background: var(--surface-2);
          border-radius: 8px;
          padding: 8px 10px;
          font-size: 12px;
          margin-bottom: 10px;
        "
      >
        {{ statusSummary }}
      </div>

      <div v-if="currentSession" style="display: flex; gap: 8px">
        <template v-if="isActiveSession">
          <button
            class="btn btn-warn"
            style="flex: 1"
            @click="sendBg({ type: 'PANEL_PAUSE_GOAL', tabId: currentSession.tabId })"
          >
            暂停
          </button>
          <button
            class="btn btn-danger"
            style="flex: 1"
            @click="sendBg({ type: 'PANEL_STOP_GOAL', tabId: currentSession.tabId })"
          >
            停止 Goal
          </button>
        </template>

        <template v-else-if="currentSession.status === 'paused'">
          <button
            class="btn btn-primary"
            style="flex: 1"
            @click="sendBg({ type: 'PANEL_RESUME_GOAL', tabId: currentSession.tabId })"
          >
            继续 Goal
          </button>
          <button
            class="btn btn-danger"
            style="flex: 1"
            @click="sendBg({ type: 'PANEL_STOP_GOAL', tabId: currentSession.tabId })"
          >
            结束
          </button>
        </template>

        <template v-else>
          <button
            class="btn btn-primary"
            style="flex: 1"
            @click="sendBg({ type: 'PANEL_START_GOAL', tabId: currentSession.tabId })"
          >
            {{ currentSession.status === 'idle' ? '开始 Goal' : '重新开始 Goal' }}
          </button>
        </template>
      </div>
    </div>

    <!-- Human-in-the-Loop Review / Steering -->
    <ReviewPanel
      v-if="currentSession"
      :session="currentSession"
      @set-steering="(text) => sendBg({ type: 'PANEL_SET_STEERING', tabId: currentSession!.tabId, text })"
      @review-decision="
        (decision, feedback) =>
          sendBg({
            type: 'PANEL_REVIEW_DECISION',
            tabId: currentSession!.tabId,
            decision,
            feedback,
          })
      "
    />

    <!-- Config Tabs -->
    <ConfigForm :config="snapshot.config" @update="onUpdateConfig" />

    <!-- Logs -->
    <LogViewer
      v-if="currentSession"
      :logs="currentSession.logs"
      @clear="sendBg({ type: 'PANEL_CLEAR_LOGS', tabId: currentSession!.tabId })"
    />
  </div>
</template>
