import {
  type AgentConfig,
  type BgToContentCommand,
  type ContentToBgMessage,
  DEFAULT_CONFIG,
  type DomObservation,
  type FullSnapshot,
  type HealthCheckItem,
  type HealthReport,
  type ModelLockPref,
  type ModelOption,
  type PanelToBgMessage,
  type QueuedGoal,
  type TabSessionState,
  type ThinkingPref,
  type UpdateState,
  type UsageState,
} from '../core/types';
import {
  buildStartPrompt,
  checkKeywordMatch,
  checkQuotaGuard,
  createInitialSession,
  describeQuotaPool,
  extractTodoProgress,
  getPrimaryKeyword,
  isConversationPathCompatible,
  isEmergencyStoppable,
  pushLog,
  pushTimeline,
  resolveEffectiveTabConfig,
  resolveSessionConfig,
  snapshotGoalSpec,
} from '../core/state-machine';
import { buildSessionAllowRule, evaluateToolApproval } from '../core/permission-guard';
import {
  buildAutoReplyKey,
  createIdleAutoReplyTracker,
  matchAutoReplyRule,
} from '../core/auto-reply';
import { IS_STORE_BUILD } from '../core/build-flags';
import {
  budgetStop,
  roundLimitReached,
  buildHandoffResumePrompt,
  isTurnFinished,
  settleTurn,
} from '../core/engine/goal-engine';
import { createSerialQueue, secondsUntil } from '../core/serial-queue';
import {
  attachGoalSkills,
  chooseSend,
  confirmSend,
  hasQuotaEvidence,
} from '../core/engine/dispatch';
import {
  REMOTE_SKILL_REFRESH_INTERVAL_MS,
  REMOTE_SKILL_SOURCES,
  REMOTE_SKILL_TREE_URL,
  mergeSkillIds,
  parseRemoteSkillBytes,
  parseRemoteSkillTree,
  resolveSkills,
  snapshotSkills,
} from '../core/skills';
import { enqueueGoal, moveGoal, removeGoal } from '../core/goal-queue';
import { createSnapshotHub } from '../background/snapshot-hub';
import { createUsageService } from '../background/usage-service';
import { createUpdateService } from '../background/update-service';
import {
  UPDATE_CHECK_INTERVAL_MINUTES,
  createInitialUpdateState,
  sanitizeReleaseUrl,
} from '../core/update-check';
import { mergeModelCatalog } from '../core/model-lock';
import {
  loadAvailableMcps,
  loadAvailableModels,
  loadConfig,
  loadGoalQueue,
  loadModelLockPref,
  loadRemoteSkillSyncState,
  loadRuntimeSessions,
  loadThinkingPref,
  loadUpdateCache,
  loadUsageCache,
  loadUsageIntervalMs,
  loadUsageSignature,
  loadWizPrefix,
  saveAvailableMcps,
  saveAvailableModels,
  saveConfig,
  saveGoalQueue,
  saveModelLockPref,
  saveRemoteSkillSyncState,
  saveRuntimeSessions,
  saveThinkingPref,
  saveUpdateCache,
  saveUsageIntervalMs,
  saveWizPrefix,
} from '../storage/store';

const ALARM_TICK = 'gwa_tick_fallback';
const ALARM_USAGE = 'gwa_usage_refresh';
const ALARM_UPDATE = 'gwa_update_check';
const ALARM_QUOTA_WAKE_PREFIX = 'gwa_quota_wake_';
const NOTIFY_APPROVAL_PREFIX = 'gwa-approval:';
const NOTIFY_UPDATE_PREFIX = 'gwa-update:';

export default defineBackground(() => {
  let config: AgentConfig = { ...DEFAULT_CONFIG };
  let thinking: ThinkingPref | null = null;
  let modelLock: ModelLockPref | null = null;
  let availableModels: ModelOption[] = [];
  let wizPrefix = '';
  let usageSignature = '';
  let availableMcps: string[] = [];
  let goalQueue: QueuedGoal[] = [];
  let queueAutoRun = false;
  const usage: UsageState = {
    loading: false,
    error: null,
    data: null,
    intervalMs: 180_000,
  };
  const getManifestVersion = () => {
    try {
      return chrome.runtime?.getManifest?.()?.version || '';
    } catch {
      return '';
    }
  };
  const update: UpdateState = createInitialUpdateState(getManifestVersion() || '0.0.0');
  const updateService = IS_STORE_BUILD
    ? null
    : createUpdateService({
        state: update,
        getCurrentVersion: () => getManifestVersion() || '0.0.0',
        loadCache: loadUpdateCache,
        saveCache: saveUpdateCache,
        onChange: () => broadcastSnapshot(false),
        onNewVersion: (next) => {
          if (!next.latestVersion) return;
          notifyUser(
            'Bri Web Agent 发现新版本',
            `v${next.latestVersion} 已发布（当前 v${next.currentVersion}），点击前往 Releases 下载。`,
            { id: `${NOTIFY_UPDATE_PREFIX}${next.latestVersion}` }
          );
        },
      });

  const sessions = new Map<number, TabSessionState>();
  const sendingLocks = new Map<number, string>();
  const idleAutoReply = createIdleAutoReplyTracker();
  const goalAutoReplyKeys = new Map<number, Set<string>>();

  function hasGoalAutoReplied(tabId: number, key: string): boolean {
    return goalAutoReplyKeys.get(tabId)?.has(key) ?? false;
  }

  function markGoalAutoReplied(tabId: number, key: string) {
    let set = goalAutoReplyKeys.get(tabId);
    if (!set) {
      set = new Set();
      goalAutoReplyKeys.set(tabId, set);
    }
    set.add(key);
    if (set.size > 50) {
      const oldest = set.values().next().value;
      if (oldest !== undefined) set.delete(oldest);
    }
  }
  const starts = new Set<number>();
  const queueClaims = new Map<string, number>();
  let advance: { tabId: number; timer: ReturnType<typeof setTimeout> } | undefined;
  function cancelAdvance(tabId?: number) {
    if (advance && (tabId === undefined || advance.tabId === tabId)) {
      const session = sessions.get(advance.tabId);
      if (session) session.startPending = false;
      clearTimeout(advance.timer);
      broadcastSnapshot(false);
      advance = undefined;
    }
  }
  // All async continuations in one tab share a cancellation generation.
  const epochs = new Map<number, number>();
  const executing = new Map<number, number>();
  const epoch = (id: number) => epochs.get(id) ?? 0;
  function invalidate(tabId: number) {
    epochs.set(tabId, epoch(tabId) + 1);
    tabQueue.forget(tabId);
    cancelAdvance(tabId);
    const operationId = sendingLocks.get(tabId);
    if (operationId)
      void chrome.tabs.sendMessage(tabId, { type: 'CMD_CANCEL_SEND', operationId }).catch(() => {});
  }
  function assertCurrent(id: number) {
    if (executing.has(id) && executing.get(id) !== epoch(id)) throw Error('操作已取消');
  }
  let activeTabId: number | null = null;
  let initPromise: Promise<void> | null = null;
  let persistSessionsTimer: ReturnType<typeof setTimeout> | null = null;

  function serializeSessionsRecord(): Record<number, TabSessionState> {
    const record: Record<number, TabSessionState> = {};
    for (const [id, s] of sessions.entries()) {
      // Persist only the tail of the (possibly huge) latest model text: after a SW restart it is
      // only used for change detection, and the turn-completion snapshot uses the last 200 chars.
      record[id] =
        s.lastModelText && s.lastModelText.length > 4000
          ? { ...s, lastModelText: s.lastModelText.slice(-4000) }
          : s;
    }
    return record;
  }

  function schedulePersistSessions(immediate = false) {
    if (immediate) {
      if (persistSessionsTimer !== null) {
        clearTimeout(persistSessionsTimer);
        persistSessionsTimer = null;
      }
      void saveRuntimeSessions(serializeSessionsRecord());
      return;
    }
    // Throttle routine streaming persists to once per 2.5s to avoid storage I/O churn
    if (persistSessionsTimer !== null) return;
    persistSessionsTimer = setTimeout(() => {
      persistSessionsTimer = null;
      void saveRuntimeSessions(serializeSessionsRecord());
    }, 2500);
  }

  async function hydratePersistedSessions() {
    const stored = await loadRuntimeSessions();
    const entries = Object.entries(stored);
    if (entries.length === 0) return;

    const openTabIds = new Set<number>();
    try {
      const allTabs = await chrome.tabs.query({});
      for (const t of allTabs) {
        if (typeof t.id === 'number') openTabIds.add(t.id);
      }
    } catch {}

    let pruned = false;
    for (const [rawId, state] of entries) {
      const id = Number(rawId);
      if (!Number.isFinite(id) || !state || typeof state !== 'object') continue;
      if (openTabIds.size > 0 && !openTabIds.has(id)) {
        pruned = true;
        chrome.alarms.clear(`${ALARM_QUOTA_WAKE_PREFIX}${id}`).catch(() => {});
        continue;
      }
      if (!sessions.has(id)) {
        state.startPending = false;
        if (
          (!state.runId && isEmergencyStoppable(state.status)) ||
          state.pendingSend?.dispatched ||
          (state.pendingSend && state.status === 'waiting_gen')
        ) {
          state.status = 'paused';
          state.stopReason = '运行已中断，请核对原对话后再继续';
          state.pausedByPathSwitch = false;
          state.pendingApproval = null;
        }
        if (
          state.sessionAllowList.length &&
          !state.sessionAllowPath &&
          state.runId &&
          state.lockedPath === state.pathname
        )
          state.sessionAllowPath = state.pathname;
        if (state.sessionAllowPath !== state.pathname) state.sessionAllowList = [];
        if (state.queueItemId) queueClaims.set(state.queueItemId, id);
        sessions.set(id, state);
      }
    }
    if (pruned) {
      schedulePersistSessions(true);
    }
  }

  function initOnce(): Promise<void> {
    if (!initPromise) {
      initPromise = (async () => {
        const [
          cfg,
          thinkPref,
          savedModelLock,
          savedModels,
          prefix,
          sig,
          cachedUsage,
          intervalMs,
          savedMcps,
          savedQueue,
        ] = await Promise.all([
          loadConfig(),
          loadThinkingPref(),
          loadModelLockPref(),
          loadAvailableModels(),
          loadWizPrefix(),
          loadUsageSignature(),
          loadUsageCache(),
          loadUsageIntervalMs(),
          loadAvailableMcps(),
          loadGoalQueue(),
        ]);
        config = cfg;
        thinking = thinkPref;
        modelLock = savedModelLock;
        if (savedModels.length > 0 && availableModels.length === 0) {
          availableModels = savedModels;
        }
        wizPrefix = prefix;
        usageSignature = sig;
        usage.data = cachedUsage;
        usage.intervalMs = intervalMs;
        if (savedMcps.length > 0 && availableMcps.length === 0) {
          availableMcps = savedMcps;
        }
        goalQueue = savedQueue.items;
        queueAutoRun = savedQueue.autoRun;

        await updateService?.hydrate();
        await hydratePersistedSessions();

        // Service worker restarted mid-cooldown: re-arm wall-clock wake-ups (timers do not survive)
        for (const s of sessions.values()) {
          if (s.status === 'cooldown') {
            scheduleCooldownWake(s.tabId, s.cooldownUntil || Date.now());
          }
        }

        // Open side panel on toolbar icon click (Chromium MV3)
        chrome.sidePanel?.setPanelBehavior?.({ openPanelOnActionClick: true }).catch(() => {});

        // Set up persistent MV3 alarms
        chrome.alarms.create(ALARM_TICK, { periodInMinutes: 0.5 });
        if (!IS_STORE_BUILD) {
          chrome.alarms.create(ALARM_UPDATE, { periodInMinutes: UPDATE_CHECK_INTERVAL_MINUTES });
        }
        scheduleUsageAlarm();
        void refreshUsageQuota();
        if (!IS_STORE_BUILD && getManifestVersion()) {
          void updateService?.checkForUpdates(false);
          void syncRemoteSkills();
        }

        await refreshActiveTab();
      })();
    }
    return initPromise;
  }

  async function syncRemoteSkills(): Promise<void> {
    if (IS_STORE_BUILD) return;
    if (typeof globalThis.fetch !== 'function') return;
    const syncState = await loadRemoteSkillSyncState();
    const now = Date.now();
    const lastTreeSync = syncState.__tree__ ?? 0;
    if (lastTreeSync > 0 && now - lastTreeSync < REMOTE_SKILL_REFRESH_INTERVAL_MS) return;

    let sources = [...REMOTE_SKILL_SOURCES];
    const treeController = new AbortController();
    const treeTimer = setTimeout(() => treeController.abort(), 8_000);
    try {
      const treeRes = await fetch(REMOTE_SKILL_TREE_URL, {
        method: 'GET',
        cache: 'no-store',
        signal: treeController.signal,
      });
      if (treeRes.ok) {
        const discovered = parseRemoteSkillTree(await treeRes.json());
        if (discovered.length > 0) sources = discovered;
      }
    } catch {
      // Fall back to known REMOTE_SKILL_SOURCES when tree API is unreachable
    } finally {
      clearTimeout(treeTimer);
    }

    let syncChanged = false;
    let configChanged = false;
    let nextCustom = [...config.customSkills];

    for (const source of sources) {
      const lastSync = syncState[source.id] ?? 0;
      if (lastSync > 0 && now - lastSync < REMOTE_SKILL_REFRESH_INTERVAL_MS) continue;
      const existingIdx = nextCustom.findIndex((s) => s.id === source.id);
      if (lastSync > 0 && existingIdx === -1) continue;

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8_000);
      try {
        const res = await fetch(source.url, {
          method: 'GET',
          cache: 'no-store',
          signal: controller.signal,
        });
        if (!res.ok) continue;
        const parsed = parseRemoteSkillBytes(source, new Uint8Array(await res.arrayBuffer()));
        if ('error' in parsed) continue;
        const nextSkill = parsed.skill;
        const idx = nextCustom.findIndex((s) => s.id === source.id);
        if (idx === -1) {
          nextCustom = [...nextCustom, nextSkill];
          configChanged = true;
        } else {
          const prev = nextCustom[idx];
          if (
            prev.name !== nextSkill.name ||
            prev.description !== nextSkill.description ||
            prev.instructions !== nextSkill.instructions ||
            prev.sourceUrl !== nextSkill.sourceUrl
          ) {
            nextCustom = nextCustom.map((s, i) => (i === idx ? nextSkill : s));
            configChanged = true;
          }
        }
        syncState[source.id] = Date.now();
        syncChanged = true;
      } catch {
        // Keep cached skill on network/timeout failure
      } finally {
        clearTimeout(timer);
      }
    }

    if (syncChanged) {
      syncState.__tree__ = Date.now();
      await saveRemoteSkillSyncState(syncState);
    }
    if (configChanged) {
      config = { ...config, customSkills: nextCustom };
      await saveConfig(config);
      broadcastSnapshot(false);
    }
  }

  function scheduleUsageAlarm() {
    const minutes = Math.max(0.5, usage.intervalMs / 60_000);
    chrome.alarms.create(ALARM_USAGE, { periodInMinutes: minutes });
  }

  const lastObsSignature = new Map<number, string>();
  const lastTodoParsedText = new Map<number, string>();

  const hub = createSnapshotHub(
    () => ({
      activeTabId,
      config,
      usage,
      update,
      thinking,
      modelLock,
      availableModels,
      availableMcps,
      goalQueue,
      queueAutoRun,
    }),
    () => sessions
  );

  function buildSnapshot(): FullSnapshot {
    return hub.buildFullSnapshot();
  }

  function broadcastSnapshot(persist = true, immediatePersist = false) {
    if (persist) {
      schedulePersistSessions(immediatePersist);
    }
    // Coalesced, diff-based, per-port scoped push (see snapshot-hub.ts)
    hub.schedule();
  }

  const NOTIFY_ICON_URL =
    'data:image/svg+xml;base64,' +
    btoa(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="16" fill="#1a73e8"/><circle cx="32" cy="32" r="14" fill="#ffffff"/></svg>'
    );

  function notifyUser(
    title: string,
    message: string,
    opts?: { id?: string; buttons?: chrome.notifications.ButtonOptions[] }
  ) {
    if (!config.desktopNotify) return;
    const base: chrome.notifications.NotificationOptions<true> = {
      type: 'basic',
      iconUrl: NOTIFY_ICON_URL,
      title,
      message,
    };
    const createWith = (options: chrome.notifications.NotificationOptions<true>) => {
      if (opts?.id) {
        chrome.notifications.create(opts.id, options);
      } else {
        chrome.notifications.create(options);
      }
    };
    try {
      createWith(opts?.buttons?.length ? { ...base, buttons: opts.buttons } : base);
    } catch {
      // Fallback for browsers (e.g. Firefox) that reject notification `buttons`
      try {
        createWith(base);
      } catch {}
    }
  }

  function getOrCreateSession(tabId: number, url = '', title = ''): TabSessionState {
    let s = sessions.get(tabId);
    if (!s) {
      s = createInitialSession(tabId, url, title);
      sessions.set(tabId, s);
    }
    return s;
  }

  /**
   * Effective config for a session (global config + Goal-scoped snapshot frozen at Goal start).
   * Inside session-scoped functions we shadow `config` with this view on purpose, so editing the
   * global config for another tab never leaks into an already running Goal.
   */
  function cfgOf(session: TabSessionState): AgentConfig {
    return resolveSessionConfig(config, session);
  }

  let activeLookup = 0;
  async function refreshActiveTab() {
    const ticket = ++activeLookup;
    const [t] = await chrome.tabs.query({ active: true, lastFocusedWindow: true }).catch(() => []);
    if (ticket !== activeLookup) return;
    const next = t?.url?.startsWith('https://gemini.google.com/') ? (t.id ?? null) : null;
    if (next !== null) getOrCreateSession(next, t.url, t.title);
    if (next !== activeTabId) {
      activeTabId = next;
      broadcastSnapshot(false);
    }
  }

  async function sendTabCommand<T = any>(
    tabId: number,
    cmd: BgToContentCommand
  ): Promise<T | null> {
    const guarded =
      cmd.type !== 'CMD_SYNC_TAB_STATE' &&
      cmd.type !== 'CMD_HEALTH_CHECK' &&
      cmd.type !== 'CMD_DISCOVER_MCPS';
    const ticket = executing.get(tabId);
    if (guarded) assertCurrent(tabId);
    let res: T | null = null;
    try {
      res = (await chrome.tabs.sendMessage(tabId, cmd)) as T;
    } catch {}
    if (guarded && ticket !== undefined && ticket !== epoch(tabId)) throw Error('操作已取消');
    return res;
  }

  // ==================== Per-tab serial task queue ====================
  // Heartbeats (1s + fast TPS beats), the alarm tick, cooldown wake-ups and panel actions all
  // mutate the same session across `await`s. Running them strictly one at a time per tab removes
  // re-entrancy races (double-counted retries, double sends, status overwritten mid-flight).
  // Heartbeats are coalesced (latest observation wins) so slow steps never build a backlog.
  // NOTE: never `await runTabTask(sameTab, …)` from inside a task of that tab (would deadlock).
  const tabQueue = createSerialQueue<number, DomObservation>();

  function runTabTask<T>(tabId: number, fn: () => Promise<T>): Promise<T> {
    const ticket = epoch(tabId);
    return tabQueue.run(tabId, () => withTicket(tabId, ticket, fn));
  }

  async function withTicket<T>(id: number, ticket: number, fn: () => Promise<T>): Promise<T> {
    if (ticket !== epoch(id)) throw Error('操作已取消');
    executing.set(id, ticket);
    try {
      return await fn();
    } finally {
      executing.delete(id);
    }
  }

  function enqueueObservation(tabId: number, obs: DomObservation): Promise<void> {
    return tabQueue.coalesce(tabId, obs, (latest) =>
      withTicket(tabId, epoch(tabId), () => processObservation(tabId, latest))
    );
  }

  // Heartbeats omit the response text when unchanged (see collectHeartbeatObservation);
  // restore it from the last full text received for that tab.
  const heartbeatTextCache = new Map<number, { text: string; signal: string | undefined }>();

  function rehydrateHeartbeat(tabId: number, obs: DomObservation): DomObservation | null {
    if (!obs || typeof obs !== 'object') return null;
    if (obs.textUnchanged) {
      const cached = heartbeatTextCache.get(tabId);
      // SW restarted and lost the cache: drop this beat; a full one follows within seconds
      if (!cached) return null;
      return {
        ...obs,
        latestResponseText: cached.text,
        latestSignalText: cached.signal,
        textUnchanged: false,
      };
    }
    heartbeatTextCache.set(tabId, { text: obs.latestResponseText, signal: obs.latestSignalText });
    return obs;
  }

  /** Pull a fresh observation from the tab and process it inside the tab queue. */
  function pollTab(tabId: number): Promise<void> {
    return runTabTask(tabId, async () => {
      if (!sessions.has(tabId)) return;
      const obs = await sendTabCommand<DomObservation>(tabId, { type: 'CMD_GET_OBS' });
      if (obs) await processObservation(tabId, obs);
    }).catch(() => {});
  }

  // ==================== Cooldown (wall-clock based) ====================
  // Service-worker timers are not throttled like hidden-page timers, so the next round fires on
  // time even when the Gemini tab is in the background. The 30s alarm tick remains a fallback.
  const cooldownTimers = new Map<number, ReturnType<typeof setTimeout>>();

  function clearCooldownTimer(tabId: number) {
    const t = cooldownTimers.get(tabId);
    if (t !== undefined) {
      clearTimeout(t);
      cooldownTimers.delete(tabId);
    }
  }

  function scheduleCooldownWake(tabId: number, at: number) {
    clearCooldownTimer(tabId);
    const delay = Math.max(0, at - Date.now()) + 60;
    cooldownTimers.set(
      tabId,
      setTimeout(() => {
        cooldownTimers.delete(tabId);
        if (sessions.get(tabId)?.status === 'cooldown') void pollTab(tabId);
      }, delay)
    );
  }

  function enterCooldown(session: TabSessionState, seconds: number) {
    const sec = Math.max(1, Math.round(Number(seconds) || 1));
    session.status = 'cooldown';
    session.cooldownLeft = sec;
    session.cooldownUntil = Date.now() + sec * 1000;
    scheduleCooldownWake(session.tabId, session.cooldownUntil);
  }

  function clearCooldown(session: TabSessionState) {
    session.cooldownLeft = 0;
    session.cooldownUntil = 0;
    clearCooldownTimer(session.tabId);
  }

  // ==================== Quota Polling (see usage-service.ts) ====================
  const usageService = createUsageService({
    usage,
    getActiveTabId: () => activeTabId,
    getWizPrefix: () => wizPrefix,
    getSignature: () => usageSignature,
    setSignature: (sig) => {
      usageSignature = sig;
    },
    onChange: () => broadcastSnapshot(false),
  });
  const refreshUsageQuota = () => usageService.refreshUsageQuota();

  function isGoalActiveStatus(status: TabSessionState['status']): boolean {
    return (
      status === 'waiting_gen' ||
      status === 'cooldown' ||
      status === 'waiting_approval' ||
      status === 'waiting_quota' ||
      status === 'pending_plan' ||
      status === 'pending_review'
    );
  }

  function syncTabStateToContent(session: TabSessionState, goalActiveOverride?: boolean) {
    void sendTabCommand(session.tabId, {
      type: 'CMD_SYNC_TAB_STATE',
      overrides: session.tabOverrides || {},
      goalActive: goalActiveOverride ?? isGoalActiveStatus(session.status),
    });
  }

  // ==================== Goal Transitions ====================
  function stopSession(
    session: TabSessionState,
    status: TabSessionState['status'],
    reason: string,
    notify = false
  ) {
    session.decisionId =
      status === 'pending_plan' || status === 'pending_review' ? crypto.randomUUID() : undefined;
    session.status = status;
    session.stopReason = reason;
    clearCooldown(session);
    // Any new stop supersedes an earlier “paused by chat switch” (the path-switch branch
    // re-marks it right after calling stopSession), so e.g. a step-mode pause never auto-resumes.
    session.pausedByPathSwitch = false;
    if (status !== 'waiting_approval') {
      session.pendingApproval = null;
    }
    if (status !== 'waiting_quota') {
      session.quotaWakeAt = null;
      chrome.alarms.clear(`${ALARM_QUOTA_WAKE_PREFIX}${session.tabId}`).catch(() => {});
    }
    if (status === 'stopped' || status === 'completed') {
      session.handoffStage = null;
      if (session.goalSpec) {
        session.reportSpec = session.goalSpec;
        session.reportUrl = session.url;
        session.reportTitle = session.title;
        const { contextTokens, contextTurns, contextSource, todoProgress } = session;
        session.reportContext = { contextTokens, contextTurns, contextSource, todoProgress };
      }
      session.goalSpec = null;
      session.skillSnapshot = undefined;
      session.skillsDelivered = false;
      session.pendingSend = undefined;
      if (session.queueItemId) queueClaims.delete(session.queueItemId);
      session.queueItemId = undefined;
      session.steeringQueue = '';
      session.sessionAllowList = [];
      session.sessionAllowPath = undefined;
    }
    syncTabStateToContent(session);
    pushLog(
      session,
      reason,
      status === 'completed' ? 'ok' : status === 'stopped' ? 'error' : 'warn'
    );
    pushTimeline(session, 'stop', `[${status}] ${reason}`);
    if (notify) {
      const titleMap: Partial<Record<TabSessionState['status'], string>> = {
        completed: 'Bri Web Agent 已完成',
        pending_review: 'Bri Web Agent 等待人工验收',
        waiting_approval: 'Bri Web Agent 等待权限审批',
        waiting_quota: 'Bri Web Agent 额度已达上限，等待刷新',
        stopped: 'Bri Web Agent 已停止',
        paused: 'Bri Web Agent 已暂停',
      };
      notifyUser(titleMap[status] || 'Bri Web Agent 状态更新', reason);
    }
    broadcastSnapshot(true, true);

    const next = goalQueue[0];
    if (
      status === 'completed' &&
      queueAutoRun &&
      next &&
      !next.needsReview &&
      !advance &&
      !queueClaims.has(next.id)
    ) {
      const { tabId, runId, pathname } = session;
      const timer = setTimeout(() => {
        void runTabTask(tabId, async () => {
          if (advance?.timer !== timer) return;
          cancelAdvance(tabId);
          if (
            !queueAutoRun ||
            sessions.get(tabId) !== session ||
            session.runId !== runId ||
            session.status !== 'completed' ||
            goalQueue[0]?.id !== next.id
          )
            return;
          await startQueuedGoal(tabId, pathname, false, true);
        }).catch(() => {});
      }, 3000);
      advance = { timer, tabId };
      session.startPending = true;
      pushLog(session, '队列将在 3 秒后接续，可关闭自动接续取消', 'info');
      broadcastSnapshot(false);
    }
  }

  async function triggerNextRound(
    session: TabSessionState,
    action = chooseSend(session, cfgOf(session))
  ): Promise<boolean> {
    const { tabId } = session;
    assertCurrent(tabId);
    if (sendingLocks.has(tabId)) return false;
    const config = cfgOf(session);
    if (roundLimitReached(session, config)) {
      session.pendingSend = action;
      const limit = budgetStop(session, config);
      stopSession(session, limit.status, limit.reason, true);
      return false;
    }
    if (action.dispatched) {
      stopSession(session, 'paused', '发送结果未知，请先核对原对话', true);
      return false;
    }
    const operationId = crypto.randomUUID();
    sendingLocks.set(tabId, operationId);
    session.pendingSend = action;
    try {
      if (!action.text.trim()) {
        stopSession(session, 'paused', '待发送内容为空，请检查提示词');
        return false;
      }
      let data = usageService.usageForPath(session.pathname);
      if (
        (config.quotaGuardPct > 0 || config.weeklyQuotaGuardPct > 0) &&
        !hasQuotaEvidence(data, session.pathname, config)
      ) {
        data = await usageService.refreshUsageQuota(session);
        assertCurrent(tabId);
        if (!hasQuotaEvidence(data, session.pathname, config)) {
          waitForQuota(session, Date.now() + 120000, '原账号额度未知，稍后重新检查');
          return false;
        }
      }
      const q = checkQuotaGuard(data, config);
      if (q.exceeded) {
        waitForQuota(
          session,
          q.wakeAt,
          `${describeQuotaPool(q.pool)} 已用 ${q.currentPct}%，额度保护暂停`
        );
        return false;
      }
      const obs = await sendTabCommand<DomObservation>(tabId, { type: 'CMD_GET_OBS' });
      if (!obs || obs.pathname !== session.lockedPath) {
        stopSession(session, 'paused', '原对话尚未就绪，请切回原对话后继续');
        return false;
      }
      if (config.taskModeOnly && !obs.isTaskMode) {
        stopSession(session, 'paused', '当前不在「任务」模式，请切回后继续');
        return false;
      }
      if (
        obs.isGenerating ||
        obs.approvalPrompt ||
        (config.waitForSubagents && obs.runningSubagentsCount > 0)
      ) {
        enterCooldown(session, 2);
        pushLog(session, '等待当前回复或审批结束，已保留待发送内容');
        return false;
      }
      session.preSendModelSnapshot = `${obs.latestResponseCount}:${obs.latestResponseText.slice(-200)}`;
      session.lastModelText = obs.latestResponseText;
      session.sawGeneratingInTurn = false;
      session.status = 'waiting_gen';
      session.turnStartedAt = session.lastModelChangeAt = Date.now();
      clearCooldown(session);
      action.dispatched = true;
      const item = goalQueue.find((g) => g.id === session.queueItemId);
      if (item) {
        item.needsReview = true;
        await saveGoalQueue(goalQueue, queueAutoRun);
        assertCurrent(tabId);
      }
      if (!(await saveRuntimeSessions(serializeSessionsRecord()))) {
        assertCurrent(tabId);
        action.dispatched = false;
        stopSession(session, 'paused', '无法保存任务进度，未发送。请检查扩展存储');
        return false;
      }
      assertCurrent(tabId);
      broadcastSnapshot(false);
      const sent = await sendTabCommand<{
        ok: boolean;
        error?: string;
        pickedMcps?: string[];
        queryId?: string;
      }>(tabId, {
        type: 'CMD_FILL_AND_SEND',
        pathname: obs.pathname,
        operationId,
        taskOnly: config.taskModeOnly,
        text: action.text,
        mcpMention: config.mcpMention,
        autoPickMention: config.autoPickMention,
      });
      if (!sent?.ok) {
        const known = [
          'CANCELLED',
          'INPUT_NOT_EMPTY',
          'PATH_CHANGED',
          'BUSY',
          '找不到聊天输入框',
        ].includes(sent?.error || '');
        action.dispatched = !known;
        if (item && known) {
          item.needsReview = false;
          await saveGoalQueue(goalQueue, queueAutoRun);
          assertCurrent(tabId);
        }
        stopSession(
          session,
          'paused',
          !known
            ? '发送结果未知，请核对原对话，避免重复发送'
            : sent?.error === 'INPUT_NOT_EMPTY'
              ? '输入框有草稿，已暂停并保留待发送内容'
              : '页面状态变化，未发送，请检查输入框后继续',
          true
        );
        return false;
      }
      session.entryQueryId = sent.queryId;
      // Never settle observations sampled before submission was confirmed.
      tabQueue.forget(tabId);
      confirmSend(session, action);
      session.consecutiveFailures = 0;
      session.lastModelChangeAt = Date.now();
      pushLog(session, `第 ${session.currentRound} 轮：${action.label}`);
      pushTimeline(session, 'send', action.label + '：' + action.text);
      if (sent.pickedMcps?.length)
        pushLog(session, '已挂载 @MCP：' + sent.pickedMcps.join(', '), 'ok');
      if (item) {
        queueClaims.delete(item.id);
        session.queueItemId = undefined;
        goalQueue = removeGoal(goalQueue, item.id);
        await saveGoalQueue(goalQueue, queueAutoRun);
        assertCurrent(tabId);
      }
      return true;
    } catch (error) {
      assertCurrent(tabId);
      stopSession(session, 'paused', '无法确认发送或保存进度，请核对原对话与队列', true);
      return false;
    } finally {
      sendingLocks.delete(tabId);
      broadcastSnapshot(true, true);
    }
  }

  function waitForQuota(s: TabSessionState, when: number | null, reason: string) {
    if (!when || !cfgOf(s).autoResumeOnQuotaReset) {
      stopSession(s, 'paused', reason, true);
      return;
    }
    s.quotaWakeAt = when;
    chrome.alarms.create(ALARM_QUOTA_WAKE_PREFIX + s.tabId, { when });
    stopSession(s, 'waiting_quota', reason, true);
  }

  async function processObservation(tabId: number, obs: DomObservation) {
    const session = getOrCreateSession(tabId, obs.url, obs.title);
    const config = cfgOf(session);
    const pathChanged = Boolean(
      session.pathname && obs.pathname && session.pathname !== obs.pathname
    );
    // A verified first send can turn /app into /app/<id> without switching chats.
    const assignedPath = !!(
      pathChanged &&
      session.goalSpec &&
      session.lockedPath === session.pathname &&
      session.currentRound > 0 &&
      session.status === 'waiting_gen' &&
      session.entryQueryId &&
      obs.latestQueryId === session.entryQueryId &&
      !session.pendingSend &&
      isConversationPathCompatible(session, obs.pathname)
    );
    if (pathChanged) {
      const hadRules = session.sessionAllowList.length > 0;
      if (!assignedPath) session.sessionAllowList = [];
      session.sessionAllowPath = session.sessionAllowList.length ? obs.pathname : undefined;
      session.pendingApproval = null;
      session.lastAutoAllowed = null;
      cancelAdvance(tabId);
      if (hadRules) schedulePersistSessions();
    }
    if (session.goalSpec && session.lockedPath) {
      if (session.handoffStage === 'navigating' && obs.pathname !== session.lockedPath) {
        if (session.status === 'cooldown' && Date.now() > (session.cooldownUntil || 0) + 10000)
          stopSession(session, 'paused', '新对话未就绪，交接已暂停');
        return;
      }
      if (obs.pathname !== session.lockedPath) {
        if (
          session.status === 'waiting_gen' ||
          session.status === 'cooldown' ||
          session.status === 'waiting_approval'
        ) {
          session.resumeStatus = session.status;
          stopSession(session, 'paused', '已切到其他对话，切回原对话后自动恢复');
          session.pausedByPathSwitch = true;
          broadcastSnapshot(true, true);
        } else if (pathChanged) broadcastSnapshot(false);
        return;
      }
    }
    const prevContextTokens = session.contextTokens || 0;
    const nextContextTokens = obs.contextTokens || 0;

    session.title = obs.title;
    session.url = obs.url;
    session.pathname = obs.pathname;
    session.isTaskMode = obs.isTaskMode;
    session.contextTokens = nextContextTokens;
    session.contextTurns = obs.contextTurns || 0;
    session.contextSource = obs.contextSource || 'dom';
    if (obs.tps) {
      session.tps = obs.tps;
    }
    session.lastUpdatedAt = Date.now();

    if (pathChanged) {
      session.todoProgress = null;
      lastTodoParsedText.delete(tabId);
    }
    // Todo parsing scans the whole response; only redo it when the text actually changed
    if (obs.latestResponseText && obs.latestResponseText !== lastTodoParsedText.get(tabId)) {
      lastTodoParsedText.set(tabId, obs.latestResponseText);
      const parsedTodo = extractTodoProgress(obs.latestResponseText);
      if (parsedTodo) {
        session.todoProgress = parsedTodo;
      }
    }

    const obsSig = [
      session.status,
      obs.pathname,
      obs.title,
      Number(obs.isTaskMode),
      Number(obs.isGenerating),
      obs.runningSubagentsCount,
      obs.latestResponseCount,
      obs.latestResponseText.length,
      nextContextTokens,
      obs.contextSource,
      Number(Boolean(obs.tps?.active)),
      obs.tps?.current || 0,
      obs.errorBannerText || '',
      obs.approvalPrompt?.id || '',
      session.todoProgress ? `${session.todoProgress.done}/${session.todoProgress.total}` : '',
    ].join('|');
    const obsChanged = lastObsSignature.get(tabId) !== obsSig;
    lastObsSignature.set(tabId, obsSig);

    if (sendingLocks.has(tabId)) {
      if (obsChanged) broadcastSnapshot(false);
      return;
    }

    const isRunning =
      session.status === 'waiting_gen' ||
      session.status === 'cooldown' ||
      session.status === 'waiting_approval';

    // 0. Global MCP / Tool Approval Guard (runs both during Goal mode and globally when enabled)
    if (
      isRunning ||
      (config.globalAutoApproval && !session.goalSpec && session.status !== 'stopped')
    ) {
      if (obs.approvalPrompt) {
        const prompt = obs.approvalPrompt;
        const alreadyPendingSame = session.pendingApproval?.id === prompt.id;
        const recentAuto = session.lastAutoAllowed;
        const recentlyAllowedSame =
          recentAuto && recentAuto.id === prompt.id && Date.now() - recentAuto.at < 3500;

        if (alreadyPendingSame || recentlyAllowedSame) {
          if (obsChanged) broadcastSnapshot(false);
          return;
        }

        const evalRes = evaluateToolApproval(
          prompt.toolName,
          prompt.summary,
          config.planFirstMode &&
            !session.planApproved &&
            isRunning &&
            config.approvalMode !== 'auto_all'
            ? { ...config, approvalMode: 'manual_all' }
            : config,
          session.sessionAllowList,
          prompt.rawText
        );

        if (evalRes.action === 'allow') {
          const allowAction = config.approvalClickAction || 'allow_once';
          const clicked = await sendTabCommand<{ ok: boolean; clickedLabel?: string }>(tabId, {
            type: 'CMD_CLICK_APPROVAL',
            promptId: prompt.id,
            pathname: obs.pathname,
            decision: 'allow',
            allowAction,
          });
          if (clicked?.ok) {
            session.lastAutoAllowed = { id: prompt.id, at: Date.now() };
            const clickNote = clicked.clickedLabel ? ` · 点击「${clicked.clickedLabel}」` : '';
            pushLog(
              session,
              `${isRunning ? '自动放行' : '全局自动放行'}工具「${prompt.toolName.slice(0, 40)}」(${evalRes.matchedRule}${clickNote})`,
              'ok'
            );
            pushTimeline(
              session,
              'approval',
              `自动放行 ${prompt.toolName} (${evalRes.matchedRule}${clickNote})`
            );
            session.pendingApproval = null;
            if (isRunning) {
              session.lastModelChangeAt = Date.now();
              if (session.pendingSend) enterCooldown(session, 1);
              else session.status = 'waiting_gen';
            }
            broadcastSnapshot();
            return;
          }
        }
        {
          session.pendingApproval = {
            id: prompt.id,
            toolName: prompt.toolName,
            summary: prompt.summary,
            rawText: prompt.rawText,
            matchedRule:
              evalRes.action === 'allow' ? '未确认页面操作，请手动核对' : evalRes.matchedRule,
            riskLevel: evalRes.riskLevel === 'high' ? 'high' : 'unknown',
            detectedAt: Date.now(),
          };
          const approvalNotifyOpts = {
            id: `${NOTIFY_APPROVAL_PREFIX}${tabId}:${prompt.id}`,
            buttons: [{ title: '放行一次' }, { title: '拒绝' }],
          };
          if (isRunning) {
            const reason = `工具「${prompt.toolName.slice(0, 36)}」触发审批拦截（${evalRes.matchedRule}），请在浮窗/侧边栏决策`;
            stopSession(session, 'waiting_approval', reason, false);
            notifyUser('Bri Web Agent 等待权限审批', reason, approvalNotifyOpts);
          } else {
            const msg = `全局风控拦截工具「${prompt.toolName.slice(0, 36)}」（${evalRes.matchedRule}），等待人工审批`;
            pushLog(session, msg, 'warn');
            notifyUser('Gemini 工具待审批', msg, approvalNotifyOpts);
            broadcastSnapshot();
          }
          return;
        }
      } else if (session.pendingApproval) {
        // User clicked Allow/Deny directly on the Gemini page
        session.pendingApproval = null;
        if (session.status === 'waiting_approval') {
          pushLog(session, '检测到页面权限卡片已手动处理，恢复等待本轮生成', 'info');
          if (session.pendingSend) enterCooldown(session, 1);
          else session.status = 'waiting_gen';
          session.lastModelChangeAt = Date.now();
        }
        broadcastSnapshot();
        return;
      }
    }

    if (!isRunning) {
      // Auto-resume if user briefly switched to another chat/subagent and returned to the original conversation
      if (
        session.status === 'paused' &&
        session.pausedByPathSwitch &&
        isConversationPathCompatible(session, obs.pathname)
      ) {
        session.pausedByPathSwitch = false;
        if (session.pendingSend || session.resumeStatus === 'cooldown') enterCooldown(session, 1);
        else session.status = 'waiting_gen';
        syncTabStateToContent(session);
        session.stopReason = '';
        session.lastModelChangeAt = Date.now();
        pushLog(session, '已切回原对话，Goal 自动恢复监控与续跑', 'ok');
        broadcastSnapshot(true, true);
        // Re-evaluate cards on the next heartbeat before settlement.
        return;
      } else {
        // Keyword Auto-Reply in normal chat (non-Goal mode)
        if (config.autoReplyEnabled && !sendingLocks.has(tabId)) {
          const cooldownMs = Math.max(1500, (Number(config.autoReplyCooldownSec) || 2) * 1000);
          const hit = idleAutoReply.observe(
            tabId,
            {
              pathname: obs.pathname,
              responseCount: obs.latestResponseCount,
              responseText: obs.latestResponseText,
              isGenerating: obs.isGenerating,
              hasApproval: Boolean(obs.approvalPrompt),
            },
            config.autoReplyRules,
            cooldownMs
          );
          if (hit) {
            idleAutoReply.markReplied(tabId, hit.key);
            const opId = `autoreply-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
            sendingLocks.set(tabId, opId);
            try {
              const sent = await sendTabCommand<{ ok: boolean; error?: string }>(tabId, {
                type: 'CMD_FILL_AND_SEND',
                pathname: obs.pathname,
                operationId: opId,
                taskOnly: false,
                text: hit.rule.replyText,
                mcpMention: '',
                autoPickMention: false,
              });
              if (sent?.ok) {
                pushLog(
                  session,
                  `关键词自动回复：命中「${hit.rule.pattern}」，已自动发送预设消息`,
                  'ok'
                );
                pushTimeline(
                  session,
                  'send',
                  `自动回复 (${hit.rule.pattern})：${hit.rule.replyText}`
                );
              } else {
                pushLog(
                  session,
                  `关键词自动回复命中「${hit.rule.pattern}」，但发送失败：${sent?.error || '未知原因'}`,
                  'warn'
                );
              }
            } finally {
              if (sendingLocks.get(tabId) === opId) sendingLocks.delete(tabId);
            }
            broadcastSnapshot(false);
            return;
          }
        }
        if (obsChanged) broadcastSnapshot(false);
        return;
      }
    }

    if (config.taskModeOnly && !obs.isTaskMode && !session.verifiedTaskPath) {
      stopSession(session, 'paused', '已离开「任务」模式，Goal 已自动暂停', true);
      return;
    }

    // 3. Error Banner Watchdog
    if (obs.errorBannerText && !obs.isGenerating && session.status === 'waiting_gen') {
      if (config.autoRetryOnError && session.consecutiveRetries < config.maxAutoRetries) {
        session.consecutiveRetries += 1;
        session.pendingStallRecovery = false;
        pushLog(
          session,
          `看门狗捕获页面错误「${obs.errorBannerText.slice(0, 48)}」，尝试自动恢复 (${session.consecutiveRetries}/${config.maxAutoRetries})`,
          'warn'
        );
        if (obs.hasRetryButton) {
          await sendTabCommand(tabId, { type: 'CMD_CLICK_RETRY', pathname: obs.pathname });
          session.turnStartedAt = Date.now();
          session.lastModelChangeAt = Date.now();
          broadcastSnapshot();
          return;
        } else {
          enterCooldown(session, Math.max(3, config.cooldownSec));
          broadcastSnapshot();
          return;
        }
      } else {
        stopSession(
          session,
          'paused',
          `页面持续报错（${obs.errorBannerText.slice(0, 50)}），已暂停等待人工介入`,
          true
        );
        return;
      }
    }

    // 4. Waiting for model generation to finish
    session.runningSubagentsCount = obs.runningSubagentsCount || 0;
    const waitingSubagents = Boolean(config.waitForSubagents && session.runningSubagentsCount > 0);
    const netStreamFresh = Boolean(
      obs.tps?.active && obs.tps.updatedAt && Date.now() - obs.tps.updatedAt < 10_000
    );
    const effectivelyGenerating = obs.isGenerating || netStreamFresh;
    const snap = `${obs.latestResponseCount}:${obs.latestResponseText.slice(-200)}`;
    if (session.status === 'waiting_gen') {
      if (effectivelyGenerating || waitingSubagents) {
        session.sawGeneratingInTurn = true;
      }
      // Keep stall watchdog fresh when hidden CoT / tool streams grow network tokens even before prose renders
      if (
        nextContextTokens > prevContextTokens ||
        (obs.tps?.active && obs.tps.updatedAt && Date.now() - obs.tps.updatedAt < 4000)
      ) {
        session.lastModelChangeAt = Date.now();
      }
      if (waitingSubagents) {
        // Keep stall watchdog fresh while background subagents are actively running
        session.lastModelChangeAt = Date.now();
        if (obsChanged) broadcastSnapshot();
        return;
      }
      if (obs.latestResponseText !== session.lastModelText) {
        session.lastModelText = obs.latestResponseText;
        session.lastModelChangeAt = Date.now();
        session.consecutiveRetries = 0;
        if (snap !== session.preSendModelSnapshot) {
          session.sawGeneratingInTurn = true;
        }
      }

      const elapsed = Date.now() - session.turnStartedAt;
      const stableMs = Date.now() - session.lastModelChangeAt;

      // 4.0 Post-stall tab reload self-healing: don't stare at an idle reloaded page for another 300s
      if (session.pendingStallRecovery && !effectivelyGenerating && elapsed >= 4500) {
        session.pendingStallRecovery = false;
        if (snap !== session.preSendModelSnapshot) {
          // Server completed the turn while frontend was frozen -> settle this turn immediately
          session.sawGeneratingInTurn = true;
          pushLog(session, '页面刷新后检测到本轮回复已生成完毕，继续结算…', 'ok');
        } else {
          // Interrupted turn produced no response -> re-drive via short cooldown
          enterCooldown(session, Math.max(2, Number(config.cooldownSec) || 4));
          pushLog(session, '页面刷新恢复完成，准备重新推进当前目标…', 'info');
          broadcastSnapshot(true, true);
          return;
        }
      }

      // Stall watchdog: (1) thinking/generating stuck with zero text/network updates, OR (2) sent message with zero response/freeze
      const stallMs = Math.max(30, config.stallTimeoutSec || 300) * 1000;
      const isThinkingStall = effectivelyGenerating && stableMs >= stallMs;
      const isSilentFreeze =
        !effectivelyGenerating && !session.sawGeneratingInTurn && elapsed >= stallMs;
      if (isThinkingStall || isSilentFreeze) {
        const stalledSec = Math.round((isThinkingStall ? stableMs : elapsed) / 1000);
        const reason = isThinkingStall ? '卡思考/生成假死' : '发送后页面无响应';
        const maxReloads = Math.max(1, config.maxAutoRetries || 2);
        const lastReload = session.lastStallReloadAt || 0;
        if (
          config.autoReloadOnStall !== false &&
          session.consecutiveRetries < maxReloads &&
          Date.now() - lastReload >= 15_000
        ) {
          session.consecutiveRetries += 1;
          session.turnStartedAt = Date.now();
          session.lastModelChangeAt = Date.now();
          session.sawGeneratingInTurn = false;
          session.pendingStallRecovery = true;
          session.lastStallReloadAt = Date.now();
          pushLog(
            session,
            `看门狗捕获「${reason}」（已持续 ${stalledSec}s），自动刷新页面恢复 (${session.consecutiveRetries}/${maxReloads})…`,
            'warn'
          );
          pushTimeline(session, 'watchdog', `${reason} ${stalledSec}s，自动刷新恢复`);
          broadcastSnapshot(true, true);
          try {
            await chrome.tabs.reload(tabId);
          } catch {}
          return;
        }
        stopSession(
          session,
          'paused',
          `看门狗告警：${reason}已持续 ${stalledSec} 秒无新输出，已暂停等人工查看`,
          true
        );
        return;
      }

      const hasFinished = isTurnFinished({
        effectivelyGenerating,
        sawGeneratingInTurn: session.sawGeneratingInTurn,
        stableMs,
        elapsedMs: elapsed,
        responseChanged: snap !== session.preSendModelSnapshot,
      });

      if (hasFinished) {
        const latestText = obs.latestResponseText;
        const signalText = obs.latestSignalText ?? latestText;

        // Refresh usage silently after turn completes to keep telemetry fresh
        if (Date.now() - (usage.data?.fetchedAt || 0) > 15_000) {
          refreshUsageQuota();
        }

        // Keyword Auto-Reply during active Goal (takes precedence before normal turn settlement)
        if (config.autoReplyEnabled) {
          const matchedRule = matchAutoReplyRule(latestText, config.autoReplyRules);
          if (matchedRule) {
            const replyKey = buildAutoReplyKey(
              obs.pathname,
              obs.latestResponseCount,
              latestText,
              matchedRule.id
            );
            if (!hasGoalAutoReplied(tabId, replyKey)) {
              markGoalAutoReplied(tabId, replyKey);
              session.steeringQueue = matchedRule.replyText;
              const waitSec = Math.max(1, Number(config.autoReplyCooldownSec) || 2);
              enterCooldown(session, waitSec);
              pushLog(
                session,
                `关键词自动回复：命中「${matchedRule.pattern}」，${waitSec} 秒后自动发送预设消息`,
                'ok'
              );
              pushTimeline(
                session,
                'settle',
                `命中自动回复「${matchedRule.pattern}」→ 排入自动发送`
              );
              broadcastSnapshot();
              return;
            }
          }
        }

        // Completion / gates / loop breaker / limits are decided by the pure goal engine
        const outcome = settleTurn(session, config, latestText, signalText);
        if (outcome.kind === 'stop') {
          stopSession(session, outcome.status, outcome.reason, true);
          return;
        }
        if (outcome.kind === 'handoff') {
          session.handoffSummary = outcome.summary;
          session.handoffStage = 'navigating';
          session.skillsDelivered = false;
          const prefixMatch = (session.pathname || '').match(/^(\/u\/\d+)(?:\/|$)/);
          const nextPath = `${prefixMatch ? prefixMatch[1] : ''}/app`;
          session.lockedPath = nextPath;
          session.verifiedTaskPath = nextPath;
          const navRes = await sendTabCommand<{ ok: boolean }>(tabId, {
            type: 'CMD_NEW_CHAT',
            pathname: obs.pathname,
          });
          if (!navRes?.ok) {
            session.handoffStage = null;
            session.steeringQueue = buildHandoffResumePrompt(outcome.summary, config);
            stopSession(
              session,
              'paused',
              '自动开新对话失败，摘要已放入纠偏队列，请手动打开新对话后点击继续',
              true
            );
            return;
          }
          enterCooldown(session, 6);
          pushLog(session, '已生成上下文交接摘要，正在新对话中准备续跑（6 秒后注入）…', 'ok');
          pushTimeline(session, 'handoff', '已生成交接摘要并打开新对话');
          broadcastSnapshot(true, true);
          return;
        }
        enterCooldown(session, outcome.seconds);
        if (outcome.log) pushLog(session, outcome.log);
        broadcastSnapshot();
      }
      return;
    }

    // 5. Cooldown countdown
    if (session.status === 'cooldown') {
      if (session.pendingSend && (obs.isGenerating || waitingSubagents || obs.approvalPrompt)) {
        if (!cooldownTimers.has(tabId)) scheduleCooldownWake(tabId, Date.now() + 2000);
        return;
      }
      if (obs.isGenerating || waitingSubagents) {
        session.status = 'waiting_gen';
        session.sawGeneratingInTurn = true;
        clearCooldown(session);
        session.lastModelChangeAt = Date.now();
        broadcastSnapshot();
        return;
      }

      // If the response text grew during cooldown (e.g. trailing [GOAL_DONE] / [PLAN_READY] finished rendering
      // after a brief streaming pause), bounce back to waiting_gen so it settles cleanly instead of double-sending.
      if (
        !session.pendingSend &&
        !session.handoffStage &&
        obs.latestResponseText &&
        obs.latestResponseText !== session.lastModelText
      ) {
        session.lastModelText = obs.latestResponseText;
        session.lastModelChangeAt = Date.now();
        session.status = 'waiting_gen';
        session.sawGeneratingInTurn = true;
        clearCooldown(session);
        pushLog(session, '冷却期间检测到本轮回复仍有更新，返回等待并重新结算…', 'info');
        broadcastSnapshot();
        return;
      }

      // Time-based countdown: independent of how often heartbeats arrive (hidden tabs get their
      // timers throttled to ~1/min, so counting heartbeats made background cooldowns take minutes).
      if (!session.cooldownUntil) {
        session.cooldownUntil = Date.now() + Math.max(0, session.cooldownLeft || 0) * 1000;
      }
      const remainingMs = session.cooldownUntil - Date.now();
      session.cooldownLeft = secondsUntil(session.cooldownUntil);
      if (remainingMs <= 0) {
        clearCooldownTimer(tabId);
        if (session.handoffStage === 'navigating' && config.taskModeOnly && !obs.isTaskMode) {
          const result = await sendTabCommand<{ ok: boolean }>(tabId, {
            type: 'CMD_SWITCH_TASK_MODE',
            pathname: obs.pathname,
          });
          if (result?.ok) await new Promise((r) => setTimeout(r, 400));
        }
        await triggerNextRound(session);
      } else {
        // Timers are lost when the service worker restarts; make sure a wake-up is pending.
        if (!cooldownTimers.has(tabId)) scheduleCooldownWake(tabId, session.cooldownUntil);
        broadcastSnapshot(false);
      }
    }
  }

  // ==================== Panel Actions ====================
  async function startQueuedGoal(
    tabId: number,
    pathname: string,
    retryUnconfirmed = false,
    automatic = false
  ) {
    const next = goalQueue[0];
    if (!next || (next.needsReview && !retryUnconfirmed) || queueClaims.has(next.id)) return false;
    queueClaims.set(next.id, tabId);
    try {
      return await startGoalForTab(tabId, pathname, next.text, next.id, undefined, automatic);
    } finally {
      if (sessions.get(tabId)?.queueItemId !== next.id) queueClaims.delete(next.id);
    }
  }

  async function startGoalForTab(
    tabId: number,
    pathname: string,
    overrideGoal?: string,
    queueItemId?: string,
    overrides?: TabSessionState['tabOverrides'],
    automatic = false,
    extraSkillIds?: string[]
  ) {
    const s = getOrCreateSession(tabId);
    if (isEmergencyStoppable(s.status) || starts.has(tabId)) return false;
    cancelAdvance(tabId);
    starts.add(tabId);
    s.startPending = true;
    broadcastSnapshot(false);
    try {
      const obs = await sendTabCommand<DomObservation>(tabId, { type: 'CMD_GET_OBS' });
      if (!obs || obs.pathname !== pathname || obs.approvalPrompt) {
        pushLog(s, '启动失败，请检查原对话是否就绪或仍有待审批请求', 'warn');
        broadcastSnapshot();
        return false;
      }
      if (automatic && !queueAutoRun) return false;
      if (queueItemId && goalQueue[0]?.id !== queueItemId) return false;
      s.startPending = false;
      const tabOverrides = { ...s.tabOverrides, ...overrides };
      const effectiveTabCfg = resolveEffectiveTabConfig(config, tabOverrides);
      const goalSpec = snapshotGoalSpec(effectiveTabCfg);
      if (overrideGoal !== undefined) goalSpec.initialGoal = overrideGoal;
      const skillSnapshot = snapshotSkills(
        resolveSkills(
          mergeSkillIds(effectiveTabCfg.enabledSkillIds, extraSkillIds),
          config.customSkills
        )
      );
      Object.assign(s, createInitialSession(tabId, obs.url, obs.title), {
        pathname,
        lockedPath: pathname,
        sessionAllowList: s.sessionAllowPath === pathname ? s.sessionAllowList : [],
        sessionAllowPath: s.sessionAllowPath === pathname ? pathname : undefined,
        isTaskMode: obs.isTaskMode,
        verifiedTaskPath: obs.isTaskMode ? pathname : null,
        tabOverrides,
        goalSpec,
        skillSnapshot,
        skillsDelivered: false,
        queueItemId,
        entryQueryId: obs.latestQueryId,
        runId: crypto.randomUUID(),
        reportSpec: undefined,
        reportUrl: undefined,
        reportTitle: undefined,
        reportContext: undefined,
        pendingSend: undefined,
        decisionId: undefined,
        verificationRequested: false,
        resumeStatus: undefined,
      });
      lastTodoParsedText.delete(tabId);
      const c = cfgOf(s);
      const initial = c.initialGoal.trim();
      const takeoverAfterPlan =
        !initial &&
        c.planFirstMode &&
        Boolean(
          checkKeywordMatch(obs.latestSignalText ?? obs.latestResponseText, c.planPauseKeyword, c)
        );
      s.planApproved = !c.planFirstMode;
      if (takeoverAfterPlan) {
        stopSession(s, 'pending_plan', '已有方案，请确认后开始执行');
        return true;
      }
      const takeover =
        !initial && (obs.isGenerating || (c.waitForSubagents && obs.runningSubagentsCount > 0));
      s.status = 'waiting_gen';
      if (skillSnapshot.length > 0) {
        pushLog(
          s,
          `已为本 Goal 固定 Skill：${skillSnapshot.map((sk) => sk.name).join('、')}`,
          'info'
        );
      }
      if (!takeover)
        s.pendingSend = attachGoalSkills(
          s,
          {
            kind: 'start',
            text: buildStartPrompt(c),
            label: initial ? '发送初始目标' : '接管并发送首轮',
          },
          Boolean(config.hideSkillNames)
        );
      syncTabStateToContent(s);
      broadcastSnapshot(true, true);
      if (!obs.isTaskMode) {
        const sw = await sendTabCommand<{ ok: boolean }>(tabId, {
          type: 'CMD_SWITCH_TASK_MODE',
          pathname,
        });
        if (sw?.ok) {
          await new Promise((r) => setTimeout(r, 350));
          assertCurrent(tabId);
          s.isTaskMode = true;
          s.verifiedTaskPath = pathname;
        } else if (c.taskModeOnly) {
          stopSession(s, 'paused', '无法切换任务模式，请在原对话切换后继续', true);
          return false;
        } else pushLog(s, '将在普通对话中运行 Goal', 'warn');
      }
      if (takeover) {
        s.currentRound = 1;
        s.sawGeneratingInTurn = true;
        s.turnStartedAt = s.lastModelChangeAt = Date.now();
        s.lastModelText = obs.latestResponseText;
        pushLog(s, '已接管当前生成中的任务', 'ok');
        broadcastSnapshot(true, true);
        return true;
      }
      const sent = await triggerNextRound(s);
      return sent || ['waiting_quota', 'cooldown'].includes(s.status);
    } finally {
      starts.delete(tabId);
      if (s.startPending) {
        s.startPending = false;
        broadcastSnapshot(false);
      }
    }
  }

  async function resumeGoalForTab(
    tabId: number,
    source: 'manual' | 'decision' | 'quota',
    retryUnconfirmed = false,
    extend = false
  ) {
    const s = sessions.get(tabId);
    if (!s || !s.goalSpec) return false;
    if (source === 'manual' && s.status !== 'paused') return false;
    if (source === 'quota' && s.status !== 'waiting_quota') return false;
    if (s.pendingSend?.dispatched && !retryUnconfirmed) return false;
    const obs = await sendTabCommand<DomObservation>(tabId, { type: 'CMD_GET_OBS' });
    if (!obs || obs.pathname !== s.lockedPath) {
      stopSession(s, 'paused', '请先切回原对话，未发送任何内容', true);
      return false;
    }
    if (source === 'manual') {
      // Preserve the original goal, including slash/queue goals, and the frozen workflow.
      if (s.pendingSend?.dispatched) s.pendingSend.dispatched = false;
      if (extend && roundLimitReached(s, cfgOf(s))) s.extraRounds = (s.extraRounds || 0) + 3;
    }
    const c = cfgOf(s);
    s.isTaskMode = obs.isTaskMode;
    if (obs.isTaskMode) s.verifiedTaskPath = obs.pathname;
    s.stopReason = '';
    s.pausedByPathSwitch = false;
    s.consecutiveLoopHits = 0;
    s.consecutiveRetries = 0;
    s.pendingStallRecovery = false;
    s.quotaWakeAt = null;
    s.decisionId = undefined;
    syncTabStateToContent(s, true);
    if (source === 'decision' && s.steeringQueue.trim()) {
      return triggerNextRound(s, {
        kind: 'steering',
        text: s.steeringQueue.trim(),
        label: '人工确认或纠偏',
      });
    }
    if (
      !s.pendingSend &&
      (obs.isGenerating || (c.waitForSubagents && obs.runningSubagentsCount > 0))
    ) {
      s.status = 'waiting_gen';
      s.sawGeneratingInTurn = true;
      s.turnStartedAt = s.lastModelChangeAt = Date.now();
      pushLog(s, '已恢复，等待当前生成结束', 'ok');
    } else {
      enterCooldown(s, c.cooldownSec);
      pushLog(s, '已恢复，准备发送下一轮', 'ok');
    }
    broadcastSnapshot(true, true);
    return true;
  }

  function interrupt(s: TabSessionState, stop: boolean, reason: string) {
    invalidate(s.tabId);
    s.startPending = false;
    if (
      !stop &&
      !['waiting_gen', 'cooldown', 'waiting_quota', 'waiting_approval'].includes(s.status)
    )
      return;
    if (stop && !starts.has(s.tabId) && !isEmergencyStoppable(s.status)) return;
    stopSession(s, stop ? 'stopped' : 'paused', reason);
  }

  // ==================== Event Listeners ====================
  chrome.runtime.onConnect.addListener((port) => {
    if (port.name === 'gwa-sidepanel' || port.name === 'gwa-overlay') {
      let added = false;
      let disconnected = false;
      let pendingSubscribe: number[] | null = null;
      port.onMessage.addListener((m: { type?: string; tabIds?: unknown }) => {
        if (m?.type !== 'SUBSCRIBE' || !Array.isArray(m.tabIds)) return;
        const ids = m.tabIds.map(Number).filter((n) => Number.isFinite(n));
        if (added) hub.subscribe(port, ids);
        else pendingSubscribe = ids;
      });
      port.onDisconnect.addListener(() => {
        disconnected = true;
        added = false;
        hub.removePort(port);
      });
      initOnce().then(() => {
        if (disconnected) return;
        hub.addPort(port);
        added = true;
        if (pendingSubscribe) hub.subscribe(port, pendingSubscribe);
      });
    } else if (port.name === 'gwa-content-keepalive') {
      const tabId = port.sender?.tab?.id;
      if (typeof tabId === 'number') {
        void initOnce().then(() => {
          const s = sessions.get(tabId);
          if (s) syncTabStateToContent(s);
        });
      }
      port.onMessage.addListener(() => {
        // Keep SW alive
      });
    }
  });

  // ==================== Panel RPC handlers ====================
  // One typed handler per PanelToBgMessage type; the returned value is the RPC response.
  type PanelMsgType = PanelToBgMessage['type'];
  type PanelHandlers = {
    [K in PanelMsgType]: (msg: Extract<PanelToBgMessage, { type: K }>) => Promise<unknown>;
  };

  const panelHandlers: PanelHandlers = {
    PANEL_HEALTH_CHECK: async (msg) => {
      const res = await sendTabCommand<{ ok: boolean; report?: HealthReport; error?: string }>(
        msg.tabId,
        { type: 'CMD_HEALTH_CHECK' }
      );
      const items: HealthCheckItem[] = [];
      items.push(
        res?.ok
          ? { id: 'content_script', label: '页面内容脚本', level: 'ok', detail: '已连接' }
          : {
              id: 'content_script',
              label: '页面内容脚本',
              level: 'fail',
              detail: '无法连接（扩展更新后请刷新该 Gemini 页面）',
            }
      );
      if (res?.report) items.push(...res.report.items);
      const fetchedAt = usage.data?.fetchedAt || 0;
      items.push(
        usage.error
          ? {
              id: 'usage_api',
              label: '额度接口',
              level: 'fail',
              detail: `最近一次失败：${usage.error}`,
            }
          : fetchedAt
            ? {
                id: 'usage_api',
                label: '额度接口',
                level: Date.now() - fetchedAt > 15 * 60_000 ? 'warn' : 'ok',
                detail: `最近成功 ${new Date(fetchedAt).toLocaleTimeString('zh-CN')}`,
              }
            : { id: 'usage_api', label: '额度接口', level: 'warn', detail: '尚未获取到额度数据' }
      );
      const shortcuts = await chrome.commands?.getAll?.().catch(() => []);
      const commands: Record<string, string> = {
        'pause-goal': '暂停',
        'resume-goal': '继续',
        'stop-all-goals': '全局急停',
      };
      const keys = Object.entries(commands).map(([name, label]) => ({
        label,
        key: shortcuts?.find((c) => c.name === name)?.shortcut,
      }));
      const missing = keys.some((k) => !k.key);
      items.push({
        id: 'shortcuts',
        label: '快捷键',
        level: missing ? 'warn' : 'ok',
        detail:
          keys.map((k) => k.label + ' ' + (k.key || '未绑定')).join(' · ') +
          (missing ? '。请在扩展快捷键页检查冲突或绑定' : ''),
      });
      const report: HealthReport = {
        checkedAt: Date.now(),
        url: res?.report?.url || '',
        items,
      };
      return { ok: true, report };
    },
    PANEL_GET_SNAPSHOT: async (_msg) => {
      return buildSnapshot();
    },
    PANEL_UPDATE_CONFIG: async (msg) => {
      config = { ...config, ...msg.patch };
      await saveConfig(config);
      broadcastSnapshot();
      return { ok: true };
    },
    PANEL_UPDATE_TAB_OVERRIDES: async (msg) => {
      const s = getOrCreateSession(msg.tabId);
      s.tabOverrides = { ...(s.tabOverrides || {}), ...msg.patch };
      syncTabStateToContent(s);
      broadcastSnapshot(true, true);
      return { ok: true };
    },
    PANEL_RESET_TAB_OVERRIDES: async (msg) => {
      const s = sessions.get(msg.tabId);
      if (s) {
        s.tabOverrides = {};
        syncTabStateToContent(s);
        broadcastSnapshot(true, true);
      }
      return { ok: true };
    },
    PANEL_START_GOAL: async (msg) => {
      return { ok: await startGoalForTab(msg.tabId, msg.pathname) };
    },
    PANEL_PAUSE_GOAL: async (msg) => {
      const s = sessions.get(msg.tabId);
      if (s) interrupt(s, false, '用户已手动暂停 Goal');
      return { ok: true };
    },
    PANEL_RESUME_GOAL: async (msg) => {
      return { ok: await resumeGoalForTab(msg.tabId, 'manual', msg.retryUnconfirmed, msg.extend) };
    },
    PANEL_STOP_GOAL: async (msg) => {
      const s = sessions.get(msg.tabId);
      if (s) interrupt(s, true, msg.reason || '用户已手动停止 Goal');
      return { ok: true };
    },
    PANEL_STOP_ALL: async (_msg) => {
      cancelAdvance();
      for (const s of sessions.values()) interrupt(s, true, '全局急停：已停止后续自动操作');
      return { ok: true };
    },
    PANEL_SET_STEERING: async (msg) => {
      const s = getOrCreateSession(msg.tabId);
      if (s.pendingSend?.kind === 'steering' && !s.pendingSend.dispatched)
        s.pendingSend = undefined;
      if (s.pendingSend?.kind === 'continue' && !s.pendingSend.dispatched && msg.text.trim())
        s.pendingSend = undefined;
      s.steeringQueue = msg.text;
      if (msg.text.trim()) {
        pushLog(s, `已排入下轮纠偏指令：${msg.text.trim().slice(0, 40)}…`, 'info');
      } else {
        pushLog(s, '已清空下轮纠偏指令', 'info');
      }
      broadcastSnapshot(true, true);
      return { ok: true };
    },
    PANEL_APPROVAL_DECISION: async (msg) => {
      const s = sessions.get(msg.tabId);
      const pending = s?.pendingApproval;
      if (
        !s ||
        !pending ||
        pending.id !== msg.promptId ||
        (s.goalSpec && s.lockedPath !== s.pathname)
      )
        return { ok: false };
      const waiting = s.status === 'waiting_approval';
      if (!waiting && (s.goalSpec || !config.globalAutoApproval)) return { ok: false };
      if (msg.decision === 'allow_session' && pending.riskLevel === 'high') return { ok: false };
      if (!['deny', 'allow_session', 'allow_once'].includes(msg.decision)) return { ok: false };
      const deny = msg.decision === 'deny';
      const res = await sendTabCommand<{ ok: boolean }>(msg.tabId, {
        type: 'CMD_CLICK_APPROVAL',
        decision: deny ? 'deny' : 'allow',
        allowAction: deny ? undefined : 'allow_once',
        promptId: pending.id,
        pathname: s.pathname,
      });
      if (!res?.ok || s.pendingApproval?.id !== pending.id) {
        pushLog(s, '未确认审批结果，未修改授权。请核对原页面', 'warn');
        broadcastSnapshot(false);
        return { ok: false };
      }
      let label = pending.toolName;
      if (msg.decision === 'allow_session') {
        const allow = buildSessionAllowRule(label, pending.rawText || pending.summary);
        label = allow.label;
        if (
          allow.rule &&
          !s.sessionAllowList.some((rule) => rule.toLowerCase() === allow.rule.toLowerCase())
        ) {
          s.sessionAllowList.push(allow.rule);
          s.sessionAllowPath = s.pathname;
        }
      }
      s.lastAutoAllowed = { id: pending.id, at: Date.now() };
      s.pendingApproval = null;
      const description =
        (deny ? '拒绝' : msg.decision === 'allow_once' ? '放行一次' : '本会话放行') + ' ' + label;
      pushLog(s, description, deny ? 'warn' : 'ok');
      pushTimeline(s, 'approval', description);
      if (waiting) {
        s.stopReason = '';
        if (deny && !msg.denyFeedback?.trim()) stopSession(s, 'paused', '已拒绝工具，Goal 已暂停');
        else if (deny || s.pendingSend) {
          if (deny)
            s.steeringQueue = [s.steeringQueue, '【人工拒绝工具】' + msg.denyFeedback?.trim()]
              .filter(Boolean)
              .join('\n');
          enterCooldown(s, cfgOf(s).cooldownSec);
        } else {
          s.status = 'waiting_gen';
          s.lastModelChangeAt = Date.now();
        }
      }
      broadcastSnapshot(true, true);
      return { ok: true };
    },
    PANEL_PLAN_DECISION: async (msg) => {
      const s = sessions.get(msg.tabId);
      if (!s || s.status !== 'pending_plan' || !msg.decisionId || s.decisionId !== msg.decisionId) {
        return { ok: false };
      }
      const obs = await sendTabCommand<DomObservation>(msg.tabId, { type: 'CMD_GET_OBS' });
      if (!obs || obs.pathname !== s.lockedPath) return { ok: false };
      const fb = (msg.feedback || '').trim();
      const sessionCfg = cfgOf(s);
      const previousSteering = s.steeringQueue.trim();
      if (msg.decision === 'approve') {
        s.planApproved = true;
        const doneKw = getPrimaryKeyword(sessionCfg);
        s.steeringQueue = fb
          ? `【方案已确认，开始执行】请严格按上述已确认的方案开始落地执行，并补充遵守以下要求：${fb}。全部完成并验证无误后，再在回复末尾输出 ${doneKw}。`
          : `【方案已确认，开始执行】请严格按上述已确认的方案与待办清单开始落地执行；全部完成并验证无误后，再在回复末尾输出 ${doneKw}。`;
        if (previousSteering) s.steeringQueue += '\n' + previousSteering;
        pushLog(s, fb ? `方案已确认（含补充要求），开始执行` : '方案已确认，开始正式执行', 'ok');
        await resumeGoalForTab(msg.tabId, 'decision');
      } else {
        s.planApproved = false;
        if (s.goalSpec) s.goalSpec.planFirstMode = true;
        const planKw = (sessionCfg.planPauseKeyword || '[PLAN_READY]').trim() || '[PLAN_READY]';
        const reviseText = fb || '请补充更具体的修改细节、涉及文件与风险点。';
        s.steeringQueue = `【方案修改意见（本轮仍仅调整方案，暂勿修改代码）】${reviseText}。请更新实施方案与 \`- [ ]\` 待办清单，并在末尾再次输出 ${planKw} 等待确认。`;
        if (previousSteering) s.steeringQueue += '\n' + previousSteering;
        pushLog(s, '已排入修改意见，仍需确认方案', 'warn');
        await resumeGoalForTab(msg.tabId, 'decision');
      }
      return { ok: true };
    },
    PANEL_REVIEW_DECISION: async (msg) => {
      const s = sessions.get(msg.tabId);
      if (
        !s ||
        s.status !== 'pending_review' ||
        !msg.decisionId ||
        s.decisionId !== msg.decisionId
      ) {
        return { ok: false };
      }
      const obs = await sendTabCommand<DomObservation>(msg.tabId, { type: 'CMD_GET_OBS' });
      if (!obs || obs.pathname !== s.lockedPath) return { ok: false };
      if (msg.decision === 'accept') {
        stopSession(s, 'completed', '人工验收通过，任务正式收工！');
      } else {
        const fb = (msg.feedback || '').trim() || '请重新检查未完成项并继续修复完善。';
        s.verificationTriggered = false;
        s.verificationRequested = false;
        s.steeringQueue = [`【人工验收打回】${fb}`, s.steeringQueue].filter(Boolean).join('\n');
        // Grant extra rounds to THIS Goal only if it already hit its limit
        // (never mutate the global config, which would leak into other tabs/future Goals).
        const effectiveMax = cfgOf(s).maxRounds;
        if (effectiveMax > 0 && s.currentRound >= effectiveMax) {
          s.extraRounds = (Number(s.extraRounds) || 0) + (s.currentRound - effectiveMax) + 3;
          pushLog(s, `本 Goal 轮次上限已顺延至 ${cfgOf(s).maxRounds} 轮`, 'info');
        }
        await resumeGoalForTab(msg.tabId, 'decision');
      }
      return { ok: true };
    },
    PANEL_REFRESH_USAGE: async (_msg) => {
      await refreshUsageQuota();
      return { ok: true };
    },
    PANEL_SET_USAGE_INTERVAL: async (msg) => {
      usage.intervalMs = Math.max(30_000, msg.intervalMs);
      await saveUsageIntervalMs(usage.intervalMs);
      scheduleUsageAlarm();
      broadcastSnapshot();
      return { ok: true };
    },
    PANEL_CHECK_UPDATE: async () => {
      if (IS_STORE_BUILD || !updateService) return { ok: true, update: { ...update } };
      await updateService.checkForUpdates(true);
      return { ok: !update.error, update: { ...update } };
    },
    PANEL_DISMISS_UPDATE: async (msg) => {
      await updateService?.dismiss(msg.version);
      return { ok: true };
    },
    PANEL_FOCUS_TAB: async (msg) => {
      try {
        const tab = await chrome.tabs.update(msg.tabId, { active: true });
        if (tab?.windowId) {
          await chrome.windows.update(tab.windowId, { focused: true });
        }
        activeTabId = msg.tabId;
        broadcastSnapshot();
      } catch {}
      return { ok: true };
    },
    PANEL_CLEAR_LOGS: async (msg) => {
      const s = sessions.get(msg.tabId);
      if (s) {
        s.logs = [];
        broadcastSnapshot();
      }
      return { ok: true };
    },
    PANEL_REVOKE_SESSION_ALLOW: async (msg) => {
      const s = sessions.get(msg.tabId);
      if (s) {
        const before = s.sessionAllowList.length;
        s.sessionAllowList = s.sessionAllowList.filter((r) => r !== msg.rule);
        if (s.sessionAllowList.length === 0) s.sessionAllowPath = undefined;
        if (s.sessionAllowList.length !== before) {
          pushLog(s, '已撤销一条本会话白名单规则', 'info');
          broadcastSnapshot(true, true);
        }
      }
      return { ok: true };
    },
    PANEL_SET_THINKING: async (msg) => {
      thinking = msg.pref;
      await saveThinkingPref(msg.pref);
      broadcastSnapshot();
      return { ok: true };
    },
    PANEL_SET_MODEL_LOCK: async (msg) => {
      modelLock = msg.pref;
      await saveModelLockPref(msg.pref);
      broadcastSnapshot(false);
      return { ok: true };
    },
    PANEL_DISCOVER_MODELS: async (msg) => {
      const targetTabId = msg.tabId ?? activeTabId;
      if (targetTabId === null) {
        return { ok: false, models: availableModels, error: '请先打开一个 Gemini 标签页' };
      }
      const res = await sendTabCommand<{ ok?: boolean; models?: ModelOption[] }>(targetTabId, {
        type: 'CMD_DISCOVER_MODELS',
      });
      if (res?.models && Array.isArray(res.models) && res.models.length > 0) {
        availableModels = mergeModelCatalog(availableModels, res.models);
        await saveAvailableModels(availableModels);
        broadcastSnapshot(false);
        return { ok: true, models: availableModels };
      }
      return {
        ok: false,
        models: availableModels,
        error: '未能读取模型列表，请刷新 Gemini 页面后重试',
      };
    },
    PANEL_DISCOVER_MCPS: async (msg) => {
      let targetTabId: number | undefined =
        msg.tabId ?? activeTabId ?? sessions.keys().next().value;
      if (!targetTabId) {
        try {
          const tabs = await chrome.tabs.query({ url: 'https://gemini.google.com/*' });
          targetTabId = tabs.find((t) => t.active)?.id ?? tabs[0]?.id;
        } catch {}
      }
      if (!targetTabId) {
        return { ok: false, tools: [], error: '未找到已打开的 Gemini 标签页' };
      }
      const res = await sendTabCommand<{ ok: boolean; tools?: string[]; error?: string }>(
        targetTabId,
        { type: 'CMD_DISCOVER_MCPS' }
      );
      if (res?.ok && Array.isArray(res.tools) && res.tools.length > 0) {
        const seen = new Set<string>();
        const merged: string[] = [];
        for (const name of res.tools) {
          const clean = String(name || '').trim();
          if (!clean) continue;
          const key = clean.toLowerCase();
          if (seen.has(key)) continue;
          seen.add(key);
          merged.push(clean);
        }
        availableMcps = merged;
        void saveAvailableMcps(availableMcps);
        broadcastSnapshot();
        return { ok: true, tools: availableMcps };
      }
      return {
        ok: false,
        tools: availableMcps,
        error: res?.error || '未能从当前页面读取工具列表，请刷新 Gemini 页面后重试',
      };
    },
    PANEL_QUEUE_ADD: async (msg) => {
      goalQueue = enqueueGoal(goalQueue, msg.text);
      await saveGoalQueue(goalQueue, queueAutoRun);
      broadcastSnapshot(false);
      return { ok: true };
    },
    PANEL_QUEUE_REMOVE: async (msg) => {
      if (queueClaims.has(msg.id)) return { ok: false };
      cancelAdvance();
      goalQueue = removeGoal(goalQueue, msg.id);
      await saveGoalQueue(goalQueue, queueAutoRun);
      broadcastSnapshot(false);
      return { ok: true };
    },
    PANEL_QUEUE_MOVE: async (msg) => {
      goalQueue = moveGoal(goalQueue, msg.id, msg.dir);
      await saveGoalQueue(goalQueue, queueAutoRun);
      broadcastSnapshot(false);
      return { ok: true };
    },
    PANEL_QUEUE_SET_AUTORUN: async (msg) => {
      queueAutoRun = Boolean(msg.enabled);
      if (!queueAutoRun) cancelAdvance();
      await saveGoalQueue(goalQueue, queueAutoRun);
      broadcastSnapshot(false);
      return { ok: true };
    },
    PANEL_QUEUE_START_NEXT: async (msg) => {
      if (!msg.itemId || goalQueue[0]?.id !== msg.itemId) return { ok: false };
      return { ok: await startQueuedGoal(msg.tabId, msg.pathname, msg.retryUnconfirmed) };
    },
  };

  chrome.runtime.onMessage.addListener(
    (msg: ContentToBgMessage | PanelToBgMessage, sender, sendResponse) => {
      const handle = async () => {
        if (!msg || typeof msg !== 'object') return;

        // --- From Content Script ---
        if (msg.type === 'CONTENT_HEARTBEAT' && sender.tab?.id) {
          if (sender.tab.active && !sessions.has(sender.tab.id)) trackActive();
          const hydrated = rehydrateHeartbeat(sender.tab.id, msg.obs);
          if (hydrated) void enqueueObservation(sender.tab.id, hydrated);
          return;
        }
        if (msg.type === 'CONTENT_THINKING_UPDATE') {
          thinking = msg.pref;
          await saveThinkingPref(msg.pref);
          broadcastSnapshot();
          return;
        }
        if (msg.type === 'CONTENT_MODEL_LOCK_UPDATE') {
          modelLock = msg.pref;
          await saveModelLockPref(msg.pref);
          broadcastSnapshot(false);
          return;
        }
        if (msg.type === 'CONTENT_MODEL_CATALOG_UPDATE' && Array.isArray(msg.models)) {
          const merged = mergeModelCatalog(availableModels, msg.models);
          if (merged.length > 0 && JSON.stringify(merged) !== JSON.stringify(availableModels)) {
            availableModels = merged;
            await saveAvailableModels(availableModels);
            broadcastSnapshot(false);
          }
          return;
        }
        if (msg.type === 'CONTENT_REPORT_WIZ_PREFIX' && msg.prefix) {
          if (wizPrefix !== msg.prefix) {
            wizPrefix = msg.prefix;
            await saveWizPrefix(msg.prefix);
          }
          return;
        }
        if (msg.type === 'CONTENT_START_GOAL_COMMAND' && sender.tab?.id) {
          const tabId = sender.tab.id;
          const priorRun = sessions.get(tabId)?.runId;
          const ok = await startGoalForTab(
            tabId,
            msg.pathname,
            msg.goalText,
            undefined,
            msg.modeOverrides,
            false,
            msg.skillIds
          );
          sendResponse({ ok, accepted: priorRun !== sessions.get(tabId)?.runId });
          return;
        }

        // --- From Side Panel ---
        // --- From Side Panel / Overlay: typed handler map (see panelHandlers) ---
        if (typeof msg.type === 'string' && msg.type.startsWith('PANEL_')) {
          const handler = panelHandlers[msg.type as PanelMsgType] as
            ((m: PanelToBgMessage) => Promise<unknown>) | undefined;
          if (handler) sendResponse(await handler(msg as PanelToBgMessage));
          return;
        }
      };

      // Panel actions that drive a tab's Goal run inside that tab's serial queue so they never
      // interleave with heartbeat processing. Pause/stop stay immediate (synchronous state change).
      const queuedTabId =
        msg &&
        typeof msg === 'object' &&
        (msg.type === 'PANEL_START_GOAL' ||
          msg.type === 'PANEL_RESUME_GOAL' ||
          msg.type === 'PANEL_SET_STEERING' ||
          msg.type === 'PANEL_REVOKE_SESSION_ALLOW' ||
          msg.type === 'PANEL_APPROVAL_DECISION' ||
          msg.type === 'PANEL_PLAN_DECISION' ||
          msg.type === 'PANEL_REVIEW_DECISION' ||
          msg.type === 'PANEL_QUEUE_START_NEXT')
          ? msg.tabId
          : msg?.type === 'CONTENT_START_GOAL_COMMAND'
            ? (sender.tab?.id ?? null)
            : null;
      initOnce()
        .then(() => (queuedTabId !== null ? runTabTask(queuedTabId, handle) : handle()))
        .catch(() => {
          try {
            sendResponse({ ok: false });
          } catch {}
        });

      // Keep message channel open for panel RPCs
      if (
        msg &&
        typeof msg === 'object' &&
        typeof msg.type === 'string' &&
        (msg.type.startsWith('PANEL_') || msg.type === 'CONTENT_START_GOAL_COMMAND')
      ) {
        return true;
      }
      return false;
    }
  );

  // Track active tab & cleanup closed tabs
  function trackActive() {
    void initOnce()
      .then(refreshActiveTab)
      .catch(() => {});
  }
  chrome.tabs.onActivated.addListener(trackActive);
  chrome.tabs.onUpdated.addListener((_id, change, tab) => {
    if (tab.active && (change.url || change.status === 'complete')) trackActive();
  });
  chrome.windows.onFocusChanged.addListener(trackActive);

  chrome.tabs.onRemoved.addListener((tabId) => {
    if (!sessions.has(tabId) && !executing.has(tabId) && !starts.has(tabId)) return;
    invalidate(tabId);
    void tabQueue.run(tabId, async () => {
      epochs.delete(tabId);
    });
    for (const [id, owner] of queueClaims) if (owner === tabId) queueClaims.delete(id);
    lastObsSignature.delete(tabId);
    sendingLocks.delete(tabId);
    clearCooldownTimer(tabId);
    tabQueue.forget(tabId);
    heartbeatTextCache.delete(tabId);
    lastTodoParsedText.delete(tabId);
    idleAutoReply.clearTab(tabId);
    goalAutoReplyKeys.delete(tabId);
    if (sessions.delete(tabId)) {
      chrome.alarms.clear(`${ALARM_QUOTA_WAKE_PREFIX}${tabId}`).catch(() => {});
      if (activeTabId === tabId) {
        activeTabId = null;
        trackActive();
      }
      broadcastSnapshot(true, true);
    }
  });

  // MV3 Alarms: fallback tick for throttled background tabs + usage poll + quota reset auto-wake
  chrome.alarms.onAlarm.addListener(async (alarm) => {
    await initOnce();

    if (alarm.name === ALARM_USAGE) {
      await refreshUsageQuota();
      return;
    }

    if (alarm.name === ALARM_UPDATE) {
      if (!IS_STORE_BUILD && getManifestVersion()) {
        await updateService?.checkForUpdates(false);
      }
      return;
    }

    if (alarm.name === ALARM_TICK) {
      const stallMs = Math.max(30, config.stallTimeoutSec || 300) * 1000;
      const maxReloads = Math.max(1, config.maxAutoRetries || 2);
      const isTickable = (st: TabSessionState['status']) =>
        st === 'waiting_gen' || st === 'cooldown' || st === 'waiting_approval';
      const tickOne = (s: TabSessionState) =>
        runTabTask(s.tabId, async () => {
          // Status may have changed while this task was queued
          if (sessions.get(s.tabId) !== s || !isTickable(s.status)) return;
          const obs = await sendTabCommand<DomObservation>(s.tabId, { type: 'CMD_GET_OBS' });
          if (obs) {
            await processObservation(s.tabId, obs);
          } else if (
            s.status === 'waiting_gen' &&
            config.autoReloadOnStall !== false &&
            Date.now() - s.lastModelChangeAt >= stallMs &&
            Date.now() - (s.lastStallReloadAt || 0) >= 15_000
          ) {
            // Content script completely unresponsive (frozen page) — reload tab to recover
            if (s.consecutiveRetries < maxReloads) {
              s.consecutiveRetries += 1;
              s.turnStartedAt = Date.now();
              s.lastModelChangeAt = Date.now();
              s.sawGeneratingInTurn = false;
              s.pendingStallRecovery = true;
              s.lastStallReloadAt = Date.now();
              pushLog(
                s,
                `看门狗检测到页面彻底失联/卡死，自动刷新标签页恢复 (${s.consecutiveRetries}/${maxReloads})…`,
                'warn'
              );
              broadcastSnapshot(true, true);
              try {
                await chrome.tabs.reload(s.tabId);
              } catch {}
            } else {
              stopSession(
                s,
                'paused',
                '看门狗告警：页面持续失联/卡死且自动刷新未恢复，已暂停',
                true
              );
            }
          }
        }).catch(() => {});
      // Tabs are independent: tick them in parallel so one slow tab never delays the others
      await Promise.all([...sessions.values()].filter((s) => isTickable(s.status)).map(tickOne));
      return;
    }

    if (alarm.name.startsWith(ALARM_QUOTA_WAKE_PREFIX)) {
      const tabId = Number(alarm.name.slice(ALARM_QUOTA_WAKE_PREFIX.length));
      const s = sessions.get(tabId);
      if (!s || s.status !== 'waiting_quota') return;

      if (!config.autoResumeOnQuotaReset) {
        stopSession(s, 'paused', '已关闭额度自动恢复');
        return;
      }
      const ticket = epoch(tabId);
      const data = await usageService.refreshUsageQuota(s);
      if (ticket !== epoch(tabId)) return;
      await runTabTask(tabId, async () => {
        if (sessions.get(tabId) !== s || s.status !== 'waiting_quota') return;
        if (!hasQuotaEvidence(data, s.pathname, config)) {
          waitForQuota(s, Date.now() + 120000, '额度或原对话未确认，稍后重试');
          return;
        }
        const q = checkQuotaGuard(data, config);
        if (!q.exceeded) {
          if (await resumeGoalForTab(tabId, 'quota')) {
            notifyUser('Bri Web Agent 已自动唤醒', '额度已重置，正在继续执行剩余任务。');
          }
        } else {
          // Another pool may still be exhausted (e.g. 5h refreshed but weekly not): sleep until its
          // refresh time; otherwise retry in 2 minutes in case the server clock lags slightly.
          const now = Date.now();
          const retryAt = q.wakeAt && q.wakeAt > now + 60_000 ? q.wakeAt : now + 2 * 60_000;
          s.quotaWakeAt = retryAt;
          chrome.alarms.create(alarm.name, { when: retryAt });
          const retryClock = new Date(retryAt).toLocaleString('zh-CN', {
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
          });
          pushLog(
            s,
            `${describeQuotaPool(q.pool)} 额度仍为 ${q.currentPct}%，将于 ${retryClock} 再次尝试唤醒`,
            'warn'
          );
          broadcastSnapshot();
        }
      }).catch(() => {});
    }
  });

  // Quick-approval actions & click-to-focus on desktop notifications
  chrome.notifications.onButtonClicked?.addListener((notificationId, buttonIndex) => {
    if (!notificationId.startsWith(NOTIFY_APPROVAL_PREFIX)) return;
    const [rawId, promptId] = notificationId.slice(NOTIFY_APPROVAL_PREFIX.length).split(':');
    if (!promptId) return;
    const tabId = Number(rawId);
    if (!Number.isFinite(tabId)) return;
    const decision = buttonIndex === 0 ? 'allow_once' : 'deny';
    void initOnce()
      .then(() =>
        runTabTask(tabId, () =>
          panelHandlers.PANEL_APPROVAL_DECISION({
            type: 'PANEL_APPROVAL_DECISION',
            promptId,
            tabId,
            decision,
          })
        )
      )
      .catch(() => {});
    try {
      chrome.notifications.clear(notificationId);
    } catch {}
  });

  chrome.notifications.onClicked?.addListener((notificationId) => {
    if (!IS_STORE_BUILD && notificationId.startsWith(NOTIFY_UPDATE_PREFIX)) {
      void initOnce()
        .then(async () => {
          const url = sanitizeReleaseUrl(update.releaseUrl);
          await chrome.tabs.create({ url });
        })
        .catch(() => {});
      try {
        chrome.notifications.clear(notificationId);
      } catch {}
      return;
    }
    if (!notificationId.startsWith(NOTIFY_APPROVAL_PREFIX)) return;
    const [rawId, promptId] = notificationId.slice(NOTIFY_APPROVAL_PREFIX.length).split(':');
    if (!promptId) return;
    const tabId = Number(rawId);
    if (!Number.isFinite(tabId)) return;
    void initOnce()
      .then(async () => {
        if (sessions.get(tabId)?.pendingApproval?.id === promptId)
          await panelHandlers.PANEL_FOCUS_TAB({ type: 'PANEL_FOCUS_TAB', tabId });
      })
      .catch(() => {});
    try {
      chrome.notifications.clear(notificationId);
    } catch {}
  });

  // Global keyboard shortcuts (configurable at edge://extensions/shortcuts or chrome://extensions/shortcuts)
  chrome.commands?.onCommand?.addListener((command) => {
    void initOnce()
      .then(async () => {
        if (command === 'stop-all-goals') {
          await panelHandlers.PANEL_STOP_ALL({ type: 'PANEL_STOP_ALL' });
          return;
        }
        await refreshActiveTab();
        const tabId = activeTabId;
        if (tabId === null) return;
        if (command === 'pause-goal') {
          await panelHandlers.PANEL_PAUSE_GOAL({ type: 'PANEL_PAUSE_GOAL', tabId });
        } else if (command === 'resume-goal') {
          await runTabTask(tabId, () =>
            panelHandlers.PANEL_RESUME_GOAL({ type: 'PANEL_RESUME_GOAL', tabId })
          );
        }
      })
      .catch(() => {});
  });

  initOnce();
});
