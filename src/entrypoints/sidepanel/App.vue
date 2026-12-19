<script setup lang="ts">
import { ref } from 'vue';
import QuotaBar from '../../components/QuotaBar.vue';
import ApprovalPanel from '../../components/ApprovalPanel.vue';
import ReviewPanel from '../../components/ReviewPanel.vue';
import TabOverview from '../../components/TabOverview.vue';
import ConfigForm from '../../components/ConfigForm.vue';
import ModePanel from '../../components/ModePanel.vue';
import WorkflowBar from '../../components/WorkflowBar.vue';
import LogViewer from '../../components/LogViewer.vue';
import TodoChecklist from '../../components/TodoChecklist.vue';
import HealthCheckCard from '../../components/HealthCheckCard.vue';
import UpdateNotice from '../../components/UpdateNotice.vue';
import PanelFooter from '../../components/PanelFooter.vue';
import ModelLockRows from '../../components/ModelLockRows.vue';
import GoalQueueCard from '../../components/GoalQueueCard.vue';
import {
  THINKING_OPTIONS,
  formatTokens,
  usePanelController,
} from '../../composables/usePanelController';
import { IS_STORE_BUILD } from '../../core/build-flags';

const {
  snapshot,
  manualTabId,
  selectTab,
  discoveringMcps,
  discoverMcpError,
  discoveringModels,
  selectedTabId,
  currentSession,
  isActiveSession,
  showGoalQueue,
  showUpdateBanner,
  onCheckUpdate,
  onDismissUpdate,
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
  emptySessionHint: '请先打开任意 https://gemini.google.com/ 页面',
});

const sideTab = ref<'main' | 'modes'>('main');
</script>

<template>
  <div style="padding: 12px; max-width: 520px; margin: 0 auto">
    <!-- Top Header -->
    <div
      style="
        display: flex;
        align-items: center;
        justify-content: space-between;
        margin-bottom: 10px;
      "
    >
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
        <span style="font-size: 14px; font-weight: 700">Bri Web Agent</span>
        <span
          v-if="snapshot.update.currentVersion && snapshot.update.currentVersion !== '0.0.0'"
          class="badge badge-muted"
        >
          v{{ snapshot.update.currentVersion }}
        </span>
      </div>
      <a
        v-if="!IS_STORE_BUILD"
        href="https://gemini.google.com/devmode?hl=en"
        target="_blank"
        style="color: var(--accent); font-size: 11px; text-decoration: none"
      >
        /devmode ↗
      </a>
    </div>

    <!-- Side Panel View Switcher -->
    <UpdateNotice
      v-if="showUpdateBanner"
      :update="snapshot.update"
      variant="banner"
      @check="onCheckUpdate"
      @dismiss="onDismissUpdate"
    />

    <div class="segmented" style="margin-bottom: 10px" role="tablist">
      <button
        type="button"
        class="seg-item"
        :class="{ active: sideTab === 'main' }"
        @click="sideTab = 'main'"
      >
        控制台
      </button>
      <button
        type="button"
        class="seg-item"
        :class="{ active: sideTab === 'modes' }"
        @click="sideTab = 'modes'"
      >
        模式（计划 / 多智能体 / 验收）{{ tabOverrideCount > 0 ? ` · ${tabOverrideCount}` : '' }}
      </button>
    </div>

    <template v-if="sideTab === 'modes'">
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

    <template v-else>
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
          <span class="status-inline">
            <span class="dot" style="width: 6px; height: 6px; background: var(--ok)" />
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
        <div class="setting-row setting-row-divider">
          <div class="setting-info">
            <span class="setting-label">长对话防卡顿</span>
            <span class="setting-desc">屏外历史消息按需渲染</span>
          </div>
          <button
            type="button"
            role="switch"
            class="ios-switch"
            :aria-checked="snapshot.config.longChatPerfOpt"
            aria-label="长对话防卡顿"
            @click="onUpdateConfig({ longChatPerfOpt: !snapshot.config.longChatPerfOpt }, true)"
          >
            <span class="ios-switch-thumb" />
          </button>
        </div>
      </div>

      <!-- Multi-Tab Overview -->
      <TabOverview
        :sessions="snapshot.sessions"
        :selected-tab-id="selectedTabId"
        @select-tab="selectTab"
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

      <!-- Primary Controls for Selected Tab -->
      <div class="card">
        <div class="section-title">
          <span>当前会话控制</span>
          <div style="display: flex; align-items: center; gap: 5px">
            <span
              v-if="currentSession && currentSession.contextTokens > 0"
              class="badge badge-muted"
            >
              ~{{ formatTokens(currentSession.contextTokens) }} tok
            </span>
            <span v-if="currentSession" class="badge badge-accent">
              轮次 {{ currentSession.currentRound }} / {{ maxRoundsText }}
            </span>
          </div>
        </div>

        <!-- Real-Time Todo Progress Bar (Auto-extracted from model checklist) -->
        <TodoChecklist
          v-if="currentSession?.todoProgress"
          :progress="currentSession.todoProgress"
          :active="isActiveSession"
          :collapsible="true"
          :default-expanded="true"
          max-list-height="240px"
        />

        <div
          style="
            background: var(--surface-2);
            border-radius: 8px;
            padding: 8px 10px;
            font-size: 12px;
            margin-bottom: 10px;
          "
        >
          <span v-if="manualTabId !== null" @click="manualTabId = null"
            >固定 #{{ manualTabId }} · 取消固定 · </span
          >{{ statusSummary }}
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
              @click="onStartGoal(currentSession.tabId, 'resume')"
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

          <template
            v-else-if="
              currentSession.status === 'pending_plan' || currentSession.status === 'pending_review'
            "
          >
            <button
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
      </div>

      <!-- Human-in-the-Loop Review / Steering -->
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

      <!-- Goal Queue -->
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

      <!-- Goal Workflow Bar -->
      <WorkflowBar
        :config="effectiveConfig"
        :session="currentSession"
        :is-active="isActiveSession"
        :tab-override-count="tabOverrideCount"
        @apply-preset="onApplyWorkflowPreset"
        @toggle-stage="onUpdateTabOverrides"
        @reset-tab="onResetTabOverrides"
        @open-modes="sideTab = 'modes'"
      />

      <!-- Config Tabs -->
      <ConfigForm :config="effectiveConfig" @update="onUpdateConfig" />

      <!-- Logs -->
      <LogViewer
        v-if="currentSession"
        :logs="currentSession.logs"
        :can-export="true"
        @clear="sendBg({ type: 'PANEL_CLEAR_LOGS', tabId: currentSession!.tabId })"
        @export-report="onExportReport"
      />

      <!-- Page health self-check -->
      <HealthCheckCard
        :report="healthReport"
        :running="healthRunning"
        :error="healthError"
        @run="onRunHealthCheck"
      />

      <!-- Extension Update Check -->
      <UpdateNotice
        v-if="!IS_STORE_BUILD"
        :update="snapshot.update"
        variant="card"
        @check="onCheckUpdate"
        @dismiss="onDismissUpdate"
      />
    </template>

    <PanelFooter />
  </div>
</template>
