import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import {
  DEFAULT_CONFIG,
  type AgentConfig,
  type FullSnapshot,
  type HealthReport,
  type PanelToBgMessage,
  type TabModeOverrides,
  type TabSessionState,
  type WorkflowPresetId,
} from '../core/types';
import {
  formatUsageTierLabel,
  resolveSessionConfig,
  WORKFLOW_PRESETS,
} from '../core/state-machine';
import { createInitialUpdateState, shouldShowUpdateBanner } from '../core/update-check';
import { IS_STORE_BUILD } from '../core/build-flags';
import { shouldShowGoalQueue } from '../core/goal-queue';
import { setBothModelLocks, updateModelLockPref } from '../core/model-lock';
import { buildGoalReportMarkdown, buildReportFilename } from '../core/report';
import type { SnapshotPatch } from '../background/snapshot-hub';

export const TIER_MAP: Record<string, string> = {
  TIER_NEON: 'ULTRA',
  TIER_ULTRA: 'ULTRA',
  TIER2: 'ULTRA',
  TIER_PRO: 'PRO',
  TIER1: 'PRO',
  TIER_PLUS: 'PLUS',
  TIER_HELIUM: 'PLUS',
  TIER_FREE: 'FREE',
};

export const INTERVAL_OPTIONS = [
  { label: '1分钟', ms: 60_000 },
  { label: '3分钟', ms: 180_000 },
  { label: '5分钟', ms: 300_000 },
  { label: '10分钟', ms: 600_000 },
];

export const THINKING_OPTIONS = [
  { level: 1, label: '低' },
  { level: 4, label: '中' },
  { level: 2, label: '高' },
];

export interface UsePanelControllerOptions {
  autoReconnect?: boolean;
  emptySessionHint?: string;
  /** 'gwa-sidepanel' (default) or 'gwa-overlay' for the in-page overlay (scoped to its own tab). */
  portName?: 'gwa-sidepanel' | 'gwa-overlay';
}

const CONFIG_DEBOUNCE_MS = 250;
const TEXT_EDIT_LOCK_MS = 900;
const IMMEDIATE_EDIT_LOCK_MS = 400;
const PORT_RECONNECT_MS = 3_000;

export function formatPct(ratio: number | null | undefined, compact = false): string {
  if (typeof ratio !== 'number' || Number.isNaN(ratio)) return '--';
  const pct = ratio * 100;
  if (pct === 0) return '0%';
  if (pct < 1) return `${pct.toFixed(compact ? 1 : 2)}%`;
  if (pct < 10) return `${pct.toFixed(1)}%`;
  return `${Math.round(pct)}%`;
}

export function formatCredits(num: number | null | undefined): string {
  if (typeof num !== 'number' || Number.isNaN(num)) return '';
  return `剩 ${num.toLocaleString('zh-CN')}`;
}

export function formatTokens(num: number | null | undefined): string {
  if (typeof num !== 'number' || !Number.isFinite(num) || num <= 0) return '0';
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(2)}M`;
  if (num >= 1_000) return `${(num / 1000).toFixed(1)}k`;
  return String(num);
}

export function formatResetTime(iso: string | null | undefined, compact = false): string {
  if (!iso) return compact ? '--' : '重置 --';
  const target = new Date(iso);
  if (Number.isNaN(target.getTime())) return compact ? '--' : '重置 --';
  const now = new Date();
  const diffMs = target.getTime() - now.getTime();
  const sameDay =
    target.getFullYear() === now.getFullYear() &&
    target.getMonth() === now.getMonth() &&
    target.getDate() === now.getDate();

  const hh = String(target.getHours()).padStart(2, '0');
  const mm = String(target.getMinutes()).padStart(2, '0');
  const clock = sameDay
    ? `${hh}:${mm}`
    : `${target.getMonth() + 1}/${target.getDate()} ${hh}:${mm}`;

  if (diffMs <= 0) return compact ? `${hh}:${mm} (即将重置)` : `重置 ${clock} (即将重置)`;
  const totalMin = Math.ceil(diffMs / 60_000);
  if (compact) {
    const h = Math.floor(totalMin / 60);
    const m = totalMin % 60;
    return h > 0 ? `${hh}:${mm} (${h}h${m}m后)` : `${hh}:${mm} (${m}m后)`;
  }

  const days = Math.floor(totalMin / 1440);
  const hours = Math.floor((totalMin % 1440) / 60);
  const mins = totalMin % 60;
  const countdown =
    days > 0 ? `${days}天${hours}小时后` : hours > 0 ? `${hours}小时${mins}分后` : `${mins}分钟后`;
  return `重置 ${clock} (${countdown})`;
}

export function formatClock(ts: number | undefined): string {
  if (!ts) return '--:--:--';
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}

export function levelColor(ratio: number | null | undefined): string {
  if (typeof ratio !== 'number' || Number.isNaN(ratio)) return 'var(--muted)';
  if (ratio >= 0.85) return 'var(--danger)';
  if (ratio >= 0.6) return 'var(--warn)';
  return 'var(--ok)';
}

export function usePanelController(options?: UsePanelControllerOptions) {
  const snapshot = ref<FullSnapshot>({
    activeTabId: null,
    config: { ...DEFAULT_CONFIG },
    usage: { loading: false, error: null, data: null, intervalMs: 180_000 },
    update: createInitialUpdateState(
      (() => {
        try {
          return chrome.runtime?.getManifest?.()?.version || '0.0.0';
        } catch {
          return '0.0.0';
        }
      })()
    ),
    thinking: null,
    modelLock: null,
    availableModels: [],
    availableMcps: [],
    goalQueue: [],
    queueAutoRun: false,
    sessions: {},
  });

  const ownTabId = ref<number | null>(null);
  const inOverlay = options?.portName === 'gwa-overlay';
  const windowTabId = ref<number | null>(null);
  let lookup = 0;
  async function readActiveTab() {
    const seq = ++lookup;
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true }).catch(() => []);
    if (seq !== lookup || unmounted) return;
    windowTabId.value = tab?.url?.startsWith('https://gemini.google.com/')
      ? (tab.id ?? null)
      : null;
  }
  function onTabUpdated(_id: number, change: chrome.tabs.TabChangeInfo, tab: chrome.tabs.Tab) {
    if (tab.active && (change.url || change.status === 'complete')) void readActiveTab();
  }
  const manualTabId = ref<number | null>(null);
  const discoveringMcps = ref(false);
  const discoverMcpError = ref<string | null>(null);
  const discoveringModels = ref(false);

  let port: chrome.runtime.Port | null = null;
  let reconnectTimer: number | null = null;
  let pendingConfigPatch: Partial<AgentConfig> = {};
  let configDebounceTimer: number | null = null;
  let localConfigLockUntil = 0;
  let recentEdits: Partial<AgentConfig> = {};
  let configWrite: Promise<boolean> = Promise.resolve(true);
  let imeComposing = false;
  let hydratedOnce = false;
  let unmounted = false;

  const onCompositionStart = () => {
    imeComposing = true;
  };
  const onCompositionEnd = () => {
    imeComposing = false;
    localConfigLockUntil = Math.max(localConfigLockUntil, Date.now() + TEXT_EDIT_LOCK_MS);
  };

  function hasPendingConfig(): boolean {
    return Object.keys(pendingConfigPatch).length > 0;
  }

  function applyRemoteSnapshot(remoteSnap: FullSnapshot) {
    if (!remoteSnap || typeof remoteSnap !== 'object') return;
    snapshot.value = {
      ...remoteSnap,
      config: mergeIncomingConfig(remoteSnap.config),
    };
    hydratedOnce = true;
  }

  /** Keep in-progress local edits (IME / debounce window) on top of incoming remote config. */
  function mergeIncomingConfig(remote: AgentConfig): AgentConfig {
    const protectLocalConfig =
      imeComposing || Date.now() < localConfigLockUntil || hasPendingConfig();
    if (protectLocalConfig && hydratedOnce) {
      return { ...remote, ...recentEdits, ...pendingConfigPatch };
    }
    return { ...remote, ...pendingConfigPatch };
  }

  /** Apply a diff pushed by the background snapshot hub (only changed globals/sessions). */
  function applyRemotePatch(patch: SnapshotPatch) {
    if (!patch || typeof patch !== 'object') return;
    const next: FullSnapshot = { ...snapshot.value };
    const g = patch.globals;
    if (g) {
      if ('activeTabId' in g) next.activeTabId = g.activeTabId ?? null;
      if (g.usage) next.usage = g.usage;
      if (g.update) next.update = g.update;
      if ('thinking' in g) next.thinking = g.thinking ?? null;
      if ('modelLock' in g) next.modelLock = g.modelLock ?? null;
      if (g.availableModels) next.availableModels = g.availableModels;
      if (g.availableMcps) next.availableMcps = g.availableMcps;
      if (g.goalQueue) next.goalQueue = g.goalQueue;
      if ('queueAutoRun' in g) next.queueAutoRun = Boolean(g.queueAutoRun);
      if (g.config) next.config = mergeIncomingConfig(g.config);
    }
    if (patch.sessions) {
      const sessions = { ...next.sessions };
      for (const [rawId, view] of Object.entries(patch.sessions)) {
        const id = Number(rawId);
        if (view === null) delete sessions[id];
        else sessions[id] = view;
      }
      next.sessions = sessions;
    }
    snapshot.value = next;
  }

  function sendBg<T = any>(msg: PanelToBgMessage): Promise<T | undefined> {
    if (['PANEL_STOP_ALL', 'PANEL_STOP_GOAL', 'PANEL_PAUSE_GOAL'].includes(msg.type))
      actionTicket++;
    return chrome.runtime.sendMessage(msg).catch(() => undefined);
  }

  function persistConfig(patch: Partial<AgentConfig>) {
    configWrite = configWrite.then(async () => {
      const result = await sendBg({ type: 'PANEL_UPDATE_CONFIG', patch });
      if (!result?.ok) {
        pendingConfigPatch = { ...patch, ...pendingConfigPatch };
        actionError.value = '配置未保存，请重试';
        return false;
      }
      return true;
    });
    return configWrite;
  }

  async function flushPendingConfig(): Promise<boolean> {
    if (configDebounceTimer !== null) {
      window.clearTimeout(configDebounceTimer);
      configDebounceTimer = null;
    }
    if (!hasPendingConfig()) return configWrite;
    const patch = { ...pendingConfigPatch };
    pendingConfigPatch = {};
    localConfigLockUntil = Math.max(localConfigLockUntil, Date.now() + IMMEDIATE_EDIT_LOCK_MS);
    return persistConfig(patch);
  }

  const actionError = ref('');
  let actionTicket = 0;
  async function onStartGoal(tabId: number, kind: 'start' | 'queue' | 'resume' = 'start') {
    const s = currentSession.value;
    if (!s || s.tabId !== tabId) return;
    const head = snapshot.value.goalQueue[0];
    const retryUnconfirmed =
      kind === 'queue' ? Boolean(head?.needsReview) : Boolean(s.pendingSend?.dispatched);
    if (
      (kind === 'resume' || kind === 'queue') &&
      retryUnconfirmed &&
      !window.confirm('发送结果未知。仅在确认原对话未收到时重试，确定重发？')
    )
      return;
    const max = effectiveConfig.value.maxRounds;
    const extend = kind === 'resume' && max > 0 && s.currentRound >= max;
    if (extend && !window.confirm('轮次已用完，仅为本次任务追加 3 轮？')) return;
    const seq = ++actionTicket;
    if (!(await flushPendingConfig())) return;
    if (!inOverlay && manualTabId.value === null) await readActiveTab();
    if (seq !== actionTicket || tabId !== selectedTabId.value) return;
    actionError.value = '';
    const result = await sendBg(
      kind === 'resume'
        ? { type: 'PANEL_RESUME_GOAL', tabId, retryUnconfirmed, extend }
        : {
            type: kind === 'queue' ? 'PANEL_QUEUE_START_NEXT' : 'PANEL_START_GOAL',
            itemId: head?.id || '',
            retryUnconfirmed,
            tabId,
            pathname: s.pathname,
          }
    );
    if (seq === actionTicket && !result?.ok && currentSession.value?.status !== 'paused')
      actionError.value = '未启动，请核对当前对话与任务日志';
  }

  function onUpdateConfig(patch: Partial<AgentConfig>, immediate?: boolean) {
    const entries = Object.entries(patch);
    if (entries.length === 0) return;

    if (Date.now() >= localConfigLockUntil) recentEdits = {};
    recentEdits = { ...recentEdits, ...patch };
    snapshot.value.config = { ...snapshot.value.config, ...patch };
    const isTextEdit = !immediate && entries.some(([, v]) => typeof v === 'string');

    if (isTextEdit) {
      localConfigLockUntil = Date.now() + TEXT_EDIT_LOCK_MS;
      pendingConfigPatch = { ...pendingConfigPatch, ...patch };
      if (configDebounceTimer !== null) {
        window.clearTimeout(configDebounceTimer);
      }
      configDebounceTimer = window.setTimeout(() => {
        configDebounceTimer = null;
        flushPendingConfig();
      }, CONFIG_DEBOUNCE_MS);
      return;
    }

    if (configDebounceTimer !== null) {
      window.clearTimeout(configDebounceTimer);
      configDebounceTimer = null;
    }
    const mergedPatch = { ...pendingConfigPatch, ...patch };
    pendingConfigPatch = {};
    localConfigLockUntil = Math.max(localConfigLockUntil, Date.now() + IMMEDIATE_EDIT_LOCK_MS);
    void persistConfig(mergedPatch);
  }

  function connectPort() {
    if (unmounted) return;
    if (reconnectTimer !== null) {
      window.clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    try {
      port = chrome.runtime.connect({ name: options?.portName || 'gwa-sidepanel' });
      port.onMessage.addListener((msg) => {
        if (msg && msg.type === 'SNAPSHOT' && msg.snapshot) {
          ownTabId.value = msg.ownTabId ?? null;
          applyRemoteSnapshot(msg.snapshot);
          sendSubscription();
        } else if (msg && msg.type === 'PATCH') {
          applyRemotePatch(msg as SnapshotPatch);
        }
      });
      sendSubscription();
      port.onDisconnect.addListener(() => {
        port = null;
        if (!unmounted && options?.autoReconnect !== false) {
          reconnectTimer = window.setTimeout(connectPort, PORT_RECONNECT_MS);
        }
      });
    } catch {
      if (!unmounted && options?.autoReconnect !== false) {
        reconnectTimer = window.setTimeout(connectPort, PORT_RECONNECT_MS);
      }
    }
  }

  onMounted(() => {
    unmounted = false;
    document.addEventListener('compositionstart', onCompositionStart, true);
    document.addEventListener('compositionend', onCompositionEnd, true);
    if (!inOverlay) {
      chrome.tabs.onActivated.addListener(readActiveTab);
      chrome.tabs.onUpdated.addListener(onTabUpdated);
      void readActiveTab();
    }
    connectPort();
  });

  onUnmounted(() => {
    unmounted = true;
    if (!inOverlay) {
      chrome.tabs.onActivated.removeListener(readActiveTab);
      chrome.tabs.onUpdated.removeListener(onTabUpdated);
    }
    document.removeEventListener('compositionstart', onCompositionStart, true);
    document.removeEventListener('compositionend', onCompositionEnd, true);
    flushPendingConfig();
    if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
    try {
      port?.disconnect();
    } catch {}
  });

  const sessionList = computed<TabSessionState[]>(() => Object.values(snapshot.value.sessions));

  const selectedTabId = computed<number | null>(() => {
    const sessions = snapshot.value.sessions;
    if (manualTabId.value !== null && sessions[manualTabId.value]) {
      return manualTabId.value;
    }
    const id = inOverlay ? ownTabId.value : windowTabId.value;
    return id !== null && sessions[id] ? id : null;
  });

  const currentSession = computed<TabSessionState | null>(() => {
    if (selectedTabId.value === null) return null;
    return snapshot.value.sessions[selectedTabId.value] || null;
  });

  /** Ask the background for full detail of the tab being viewed (others arrive as lite views). */
  function sendSubscription() {
    const id = selectedTabId.value;
    if (id === null || !port) return;
    try {
      port.postMessage({ type: 'SUBSCRIBE', tabIds: [id] });
    } catch {}
  }
  watch(selectedTabId, () => {
    if (manualTabId.value !== null && !snapshot.value.sessions[manualTabId.value])
      manualTabId.value = null;
    ++actionTicket;
    actionError.value = '';
    healthReport.value = null;
    healthError.value = null;
    sendSubscription();
  });
  function selectTab(id: number) {
    manualTabId.value =
      manualTabId.value === id || id === (inOverlay ? ownTabId.value : windowTabId.value)
        ? null
        : id;
  }

  const isActiveSession = computed<boolean>(() => {
    const st = currentSession.value?.status;
    return (
      st === 'waiting_gen' ||
      st === 'cooldown' ||
      st === 'waiting_approval' ||
      st === 'waiting_quota'
    );
  });

  const showGoalQueue = computed<boolean>(() =>
    shouldShowGoalQueue(currentSession.value?.status, snapshot.value.goalQueue?.length ?? 0)
  );

  const anyApprovalCount = computed<number>(
    () => sessionList.value.filter((s) => Boolean(s.pendingApproval)).length
  );

  const anyReviewCount = computed<number>(
    () =>
      sessionList.value.filter((s) => s.status === 'pending_review' || s.status === 'pending_plan')
        .length
  );

  const tierLabel = computed<string>(() => formatUsageTierLabel(snapshot.value.usage.data));

  // Running Goals use their own frozen config; fall back to global config for idle tabs.
  const effectiveConfig = computed<AgentConfig>(() =>
    resolveSessionConfig(snapshot.value.config, currentSession.value)
  );

  const tabOverrideCount = computed<number>(() => {
    const ov = currentSession.value?.tabOverrides;
    return ov ? Object.keys(ov).length : 0;
  });

  function onUpdateTabOverrides(patch: TabModeOverrides) {
    const tabId = selectedTabId.value;
    if (tabId === null) {
      onUpdateConfig(patch, true);
      return;
    }
    const s = snapshot.value.sessions[tabId];
    if (s) {
      snapshot.value = {
        ...snapshot.value,
        sessions: {
          ...snapshot.value.sessions,
          [tabId]: { ...s, tabOverrides: { ...(s.tabOverrides || {}), ...patch } },
        },
      };
    }
    void sendBg({ type: 'PANEL_UPDATE_TAB_OVERRIDES', tabId, patch });
  }

  function onResetTabOverrides() {
    const tabId = selectedTabId.value;
    if (tabId === null) return;
    const s = snapshot.value.sessions[tabId];
    if (s) {
      snapshot.value = {
        ...snapshot.value,
        sessions: {
          ...snapshot.value.sessions,
          [tabId]: { ...s, tabOverrides: {} },
        },
      };
    }
    void sendBg({ type: 'PANEL_RESET_TAB_OVERRIDES', tabId });
  }

  function onApplyWorkflowPreset(presetId: WorkflowPresetId) {
    const preset = WORKFLOW_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    onUpdateTabOverrides(preset.patch);
  }

  const maxRoundsText = computed<string>(() =>
    effectiveConfig.value.maxRounds > 0 ? String(effectiveConfig.value.maxRounds) : '∞'
  );

  const statusSummary = computed<string>(() => {
    const s = currentSession.value;
    if (actionError.value && s?.status !== 'paused') return actionError.value;
    if (!s) return options?.emptySessionHint || '请先打开任意 https://gemini.google.com/ 页面';
    if (s.startPending) return '准备启动任务，可随时取消';
    if (s.status === 'paused' && s.pendingSend?.dispatched) return '结果未知，请先核对原对话再重试';
    if (s.pendingSend && s.status === 'cooldown') return '等待发送：' + s.pendingSend.label;
    if (s.status === 'waiting_gen') {
      if (effectiveConfig.value.waitForSubagents !== false && s.runningSubagentsCount > 0) {
        return `检测到 ${s.runningSubagentsCount} 个子 Agent 仍在后台运行，等待全部完成后再继续…`;
      }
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
    return s.stopReason || `${s.isTaskMode ? '任务模式' : '对话模式'} · 待机中`;
  });

  function onSetThinking(level: number | null) {
    const opt = THINKING_OPTIONS.find((o) => o.level === level);
    const pref = opt ? { level: opt.level, label: opt.label, updatedAt: Date.now() } : null;
    snapshot.value.thinking = pref;
    void sendBg({ type: 'PANEL_SET_THINKING', pref });
  }

  function onSetModelLock(mode: 'chat' | 'task' | 'both', modelId: string | null) {
    const cleanId = modelId && modelId.trim() ? modelId.trim() : null;
    const label = cleanId
      ? snapshot.value.availableModels.find((m) => m.id === cleanId)?.label
      : undefined;
    const pref =
      mode === 'both'
        ? setBothModelLocks(cleanId, label)
        : updateModelLockPref(snapshot.value.modelLock, mode, cleanId, label);
    snapshot.value.modelLock = pref;
    void sendBg({ type: 'PANEL_SET_MODEL_LOCK', pref });
  }

  async function onDiscoverModels() {
    discoveringModels.value = true;
    try {
      const res = await sendBg<{ ok?: boolean; models?: { id: string; label: string }[] }>({
        type: 'PANEL_DISCOVER_MODELS',
        tabId: selectedTabId.value ?? undefined,
      });
      if (res?.ok && Array.isArray(res.models)) {
        snapshot.value.availableModels = res.models;
      }
    } finally {
      discoveringModels.value = false;
    }
  }

  const showUpdateBanner = computed(
    () => !IS_STORE_BUILD && shouldShowUpdateBanner(snapshot.value.update)
  );

  function onCheckUpdate() {
    void sendBg({ type: 'PANEL_CHECK_UPDATE' });
  }

  function onDismissUpdate() {
    const version = snapshot.value.update.latestVersion;
    if (version) {
      snapshot.value.update = { ...snapshot.value.update, dismissedVersion: version };
    }
    void sendBg({ type: 'PANEL_DISMISS_UPDATE', version: version || undefined });
  }

  async function onDiscoverMcps() {
    discoveringMcps.value = true;
    discoverMcpError.value = null;
    try {
      const res = await sendBg<{ ok?: boolean; tools?: string[]; error?: string }>({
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

  const healthReport = ref<HealthReport | null>(null);
  const healthRunning = ref(false);
  const healthError = ref<string | null>(null);

  async function onRunHealthCheck() {
    const tabId = selectedTabId.value;
    healthError.value = null;
    if (tabId === null) {
      healthError.value = '请先打开并选中一个 Gemini 标签页';
      return;
    }
    healthRunning.value = true;
    try {
      const res = await sendBg<{ ok?: boolean; report?: HealthReport }>({
        type: 'PANEL_HEALTH_CHECK',
        tabId,
      });
      if (tabId !== selectedTabId.value) return;
      if (res?.ok && res.report) healthReport.value = res.report;
      else healthError.value = '自检失败：后台无响应';
    } finally {
      healthRunning.value = false;
    }
  }

  function onExportReport() {
    const s = currentSession.value;
    if (!s) return;
    const md = buildGoalReportMarkdown(s, snapshot.value.config);
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = buildReportFilename(s.tabId);
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return {
    snapshot,
    manualTabId,
    selectTab,
    discoveringMcps,
    discoverMcpError,
    discoveringModels,
    healthReport,
    healthRunning,
    healthError,
    onRunHealthCheck,
    onExportReport,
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
  };
}
