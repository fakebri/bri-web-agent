import {
  AgentConfig,
  BgToContentCommand,
  ContentToBgMessage,
  DEFAULT_CONFIG,
  DomObservation,
  FullSnapshot,
  HealthCheckItem,
  HealthReport,
  PanelToBgMessage,
  QueuedGoal,
  TabSessionState,
  ThinkingPref,
  UsageState,
} from '../core/types';
import {
  buildContinuePrompt,
  buildStartPrompt,
  buildVerificationPrompt,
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
  buildHandoffRequestPrompt,
  buildHandoffResumePrompt,
  isTurnFinished,
  pickNextPromptKind,
  settleTurn,
} from '../core/engine/goal-engine';
import { createSerialQueue, secondsUntil } from '../core/serial-queue';
import { enqueueGoal, moveGoal, popNextGoal, removeGoal } from '../core/goal-queue';
import { createSnapshotHub } from '../background/snapshot-hub';
import { createUsageService } from '../background/usage-service';
import {
  loadAvailableMcps,
  loadConfig,
  loadGoalQueue,
  loadRuntimeSessions,
  loadThinkingPref,
  loadUsageCache,
  loadUsageIntervalMs,
  loadUsageSignature,
  loadWizPrefix,
  saveAvailableMcps,
  saveConfig,
  saveGoalQueue,
  saveRuntimeSessions,
  saveThinkingPref,
  saveUsageIntervalMs,
  saveWizPrefix,
} from '../storage/store';

const ALARM_TICK = 'gwa_tick_fallback';
const ALARM_USAGE = 'gwa_usage_refresh';
const ALARM_QUOTA_WAKE_PREFIX = 'gwa_quota_wake_';
const NOTIFY_APPROVAL_PREFIX = 'gwa-approval:';

export default defineBackground(() => {
  let config: AgentConfig = { ...DEFAULT_CONFIG };
  let thinking: ThinkingPref | null = null;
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

  const sessions = new Map<number, TabSessionState>();
  const sendingLocks = new Set<number>();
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
        const [cfg, thinkPref, prefix, sig, cachedUsage, intervalMs, savedMcps, savedQueue] =
          await Promise.all([
            loadConfig(),
            loadThinkingPref(),
            loadWizPrefix(),
            loadUsageSignature(),
            loadUsageCache(),
            loadUsageIntervalMs(),
            loadAvailableMcps(),
            loadGoalQueue(),
          ]);
        config = cfg;
        thinking = thinkPref;
        wizPrefix = prefix;
        usageSignature = sig;
        usage.data = cachedUsage;
        usage.intervalMs = intervalMs;
        if (savedMcps.length > 0 && availableMcps.length === 0) {
          availableMcps = savedMcps;
        }
        goalQueue = savedQueue.items;
        queueAutoRun = savedQueue.autoRun;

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
        scheduleUsageAlarm();
        void refreshUsageQuota();

        // Seed active tab
        try {
          const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
          if (tab?.id && tab.url?.startsWith('https://gemini.google.com/')) {
            activeTabId = tab.id;
          }
        } catch {}
      })();
    }
    return initPromise;
  }

  function scheduleUsageAlarm() {
    const minutes = Math.max(0.5, usage.intervalMs / 60_000);
    chrome.alarms.create(ALARM_USAGE, { periodInMinutes: minutes });
  }

  const lastObsSignature = new Map<number, string>();
  const lastTodoParsedText = new Map<number, string>();

  const hub = createSnapshotHub(
    () => ({ activeTabId, config, usage, thinking, availableMcps, goalQueue, queueAutoRun }),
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

  /** Global config accessor usable inside functions that shadow `config` with `cfgOf()`. */
  function getGlobalConfig(): AgentConfig {
    return config;
  }

  async function sendTabCommand<T = any>(
    tabId: number,
    cmd: BgToContentCommand
  ): Promise<T | null> {
    try {
      return (await chrome.tabs.sendMessage(tabId, cmd)) as T;
    } catch {
      return null;
    }
  }

  // ==================== Per-tab serial task queue ====================
  // Heartbeats (1s + fast TPS beats), the alarm tick, cooldown wake-ups and panel actions all
  // mutate the same session across `await`s. Running them strictly one at a time per tab removes
  // re-entrancy races (double-counted retries, double sends, status overwritten mid-flight).
  // Heartbeats are coalesced (latest observation wins) so slow steps never build a backlog.
  // NOTE: never `await runTabTask(sameTab, …)` from inside a task of that tab (would deadlock).
  const tabQueue = createSerialQueue<number, DomObservation>();

  function runTabTask<T>(tabId: number, fn: () => Promise<T>): Promise<T> {
    return tabQueue.run(tabId, fn);
  }

  function enqueueObservation(tabId: number, obs: DomObservation): Promise<void> {
    return tabQueue.coalesce(tabId, obs, (latest) => processObservation(tabId, latest));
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
    onChange: () => broadcastSnapshot(),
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
      session.goalSpec = null;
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
        completed: 'Bri-Web-Agent 已完成',
        pending_review: 'Bri-Web-Agent 等待人工验收',
        waiting_approval: 'Bri-Web-Agent 等待权限审批',
        waiting_quota: 'Bri-Web-Agent 额度已达上限，等待刷新',
        stopped: 'Bri-Web-Agent 已停止',
        paused: 'Bri-Web-Agent 已暂停',
      };
      notifyUser(titleMap[status] || 'Bri-Web-Agent 状态更新', reason);
    }
    broadcastSnapshot(true, true);

    // Goal Queue auto-advance: when a Goal completes, pop and launch the next queued Goal after 3s
    if (status === 'completed' && queueAutoRun && goalQueue.length > 0) {
      const { next, rest } = popNextGoal(goalQueue);
      if (next) {
        goalQueue = rest;
        void saveGoalQueue(goalQueue, queueAutoRun);
        pushLog(session, `队列自动接续：3 秒后开始下一个 Goal「${next.text.slice(0, 36)}…」`, 'ok');
        broadcastSnapshot(true, true);
        const targetTabId = session.tabId;
        setTimeout(() => {
          void runTabTask(targetTabId, () => startGoalForTab(targetTabId, next.text));
        }, 3000);
      }
    }
  }

  async function triggerNextRound(
    session: TabSessionState,
    promptText: string,
    label: string
  ): Promise<boolean> {
    if (sendingLocks.has(session.tabId)) return false;
    sendingLocks.add(session.tabId);
    const config = cfgOf(session);

    try {
      if (config.taskModeOnly && !session.isTaskMode) {
        stopSession(session, 'paused', '当前不在「任务」模式，已自动暂停', true);
        return false;
      }

      // Quota guard check
      const q = checkQuotaGuard(usage.data, config);
      if (q.exceeded) {
        const poolLabel = describeQuotaPool(q.pool);
        if (config.autoResumeOnQuotaReset && q.wakeAt) {
          session.quotaWakeAt = q.wakeAt;
          const wakeClock = new Date(q.wakeAt).toLocaleString('zh-CN', {
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
          });
          chrome.alarms.create(`${ALARM_QUOTA_WAKE_PREFIX}${session.tabId}`, {
            when: q.wakeAt,
          });
          stopSession(
            session,
            'waiting_quota',
            `${poolLabel} 用量已达 ${q.currentPct}%（≥ ${q.limitPct}%），将在 ${wakeClock} 额度重置后自动续跑`,
            true
          );
        } else {
          stopSession(
            session,
            'paused',
            `${poolLabel} 用量已达 ${q.currentPct}%（≥ ${q.limitPct}%），触发额度保护暂停`,
            true
          );
        }
        return false;
      }

      const obs = await sendTabCommand<DomObservation>(session.tabId, { type: 'CMD_GET_OBS' });
      if (!obs) {
        stopSession(
          session,
          'paused',
          '无法连接到 Gemini 页面，请确认标签页未关闭或刷新页面',
          true
        );
        return false;
      }

      const subagentsActive = Boolean(
        config.waitForSubagents && (obs.runningSubagentsCount || 0) > 0
      );
      if (obs.isGenerating || subagentsActive) {
        session.runningSubagentsCount = obs.runningSubagentsCount || 0;
        session.status = 'waiting_gen';
        session.sawGeneratingInTurn = true;
        clearCooldown(session);
        session.lastModelChangeAt = Date.now();
        pushLog(
          session,
          subagentsActive
            ? `发送前检测到 ${session.runningSubagentsCount} 个子智能体仍在运行，暂缓续跑并继续等待…`
            : '发送前检测到模型仍在生成中，暂缓续跑并继续等待…',
          'info'
        );
        broadcastSnapshot();
        return false;
      }

      session.preSendModelSnapshot = `${obs.latestResponseCount}:${obs.latestResponseText.slice(-200)}`;
      session.currentRound += 1;
      session.status = 'waiting_gen';
      session.sawGeneratingInTurn = false;
      session.turnStartedAt = Date.now();
      session.lastModelText = obs.latestResponseText;
      session.lastModelChangeAt = Date.now();
      clearCooldown(session);

      pushLog(session, `第 ${session.currentRound} 轮：${label}`, 'info');
      broadcastSnapshot();

      const sendRes = await sendTabCommand<{ ok: boolean; error?: string; pickedMcps?: string[] }>(
        session.tabId,
        {
          type: 'CMD_FILL_AND_SEND',
          text: promptText,
          mcpMention: config.mcpMention,
          autoPickMention: config.autoPickMention,
        }
      );

      if (!sendRes || !sendRes.ok) {
        if (session.status !== 'waiting_gen') {
          // User paused/stopped while the prompt was being filled: keep their decision
          session.currentRound = Math.max(0, session.currentRound - 1);
          return false;
        }
        const errCode = sendRes?.error || '发送指令失败';
        if (errCode === 'INPUT_NOT_EMPTY') {
          session.currentRound = Math.max(0, session.currentRound - 1);
          stopSession(
            session,
            'paused',
            '检测到输入框有未发送内容，已暂停自动续跑（避免覆盖草稿）'
          );
        } else {
          session.consecutiveFailures += 1;
          pushLog(session, `发送失败 (${session.consecutiveFailures}/2): ${errCode}`, 'error');
          if (session.consecutiveFailures >= 2) {
            stopSession(session, 'stopped', `连续发送失败，已停止：${errCode}`, true);
          } else {
            enterCooldown(session, Math.max(3, Number(config.cooldownSec) || 4));
          }
        }
        return false;
      } else {
        session.consecutiveFailures = 0;
        pushTimeline(session, 'send', `${label}：${promptText}`);
        if (sendRes.pickedMcps && sendRes.pickedMcps.length > 0) {
          pushLog(session, `已自动挂载 @MCP：${sendRes.pickedMcps.join(', ')}`, 'info');
        }
        return true;
      }
    } finally {
      sendingLocks.delete(session.tabId);
      broadcastSnapshot();
    }
  }

  async function processObservation(tabId: number, obs: DomObservation) {
    const session = getOrCreateSession(tabId, obs.url, obs.title);
    const config = cfgOf(session);
    const pathChanged = Boolean(
      session.pathname && obs.pathname && session.pathname !== obs.pathname
    );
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
    if (isRunning || config.globalAutoApproval) {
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
          config,
          session.sessionAllowList,
          prompt.rawText
        );

        if (evalRes.action === 'allow') {
          const clicked = await sendTabCommand<{ ok: boolean }>(tabId, {
            type: 'CMD_CLICK_APPROVAL',
            decision: 'allow',
          });
          if (clicked?.ok) {
            session.lastAutoAllowed = { id: prompt.id, at: Date.now() };
            pushLog(
              session,
              `${isRunning ? '自动放行' : '全局自动放行'}工具「${prompt.toolName.slice(0, 40)}」(${evalRes.matchedRule})`,
              'ok'
            );
            pushTimeline(
              session,
              'approval',
              `自动放行 ${prompt.toolName} (${evalRes.matchedRule})`
            );
            session.pendingApproval = null;
            if (isRunning) {
              session.lastModelChangeAt = Date.now();
              session.status = 'waiting_gen';
            }
            broadcastSnapshot();
            return;
          }
        } else {
          session.pendingApproval = {
            id: prompt.id,
            toolName: prompt.toolName,
            summary: prompt.summary,
            rawText: prompt.rawText,
            matchedRule: evalRes.matchedRule,
            riskLevel: evalRes.riskLevel === 'high' ? 'high' : 'unknown',
            detectedAt: Date.now(),
          };
          const approvalNotifyOpts = {
            id: `${NOTIFY_APPROVAL_PREFIX}${tabId}`,
            buttons: [{ title: '放行一次' }, { title: '拒绝' }],
          };
          if (isRunning) {
            const reason = `工具「${prompt.toolName.slice(0, 36)}」触发审批拦截（${evalRes.matchedRule}），请在浮窗/侧边栏决策`;
            stopSession(session, 'waiting_approval', reason, false);
            notifyUser('Bri-Web-Agent 等待权限审批', reason, approvalNotifyOpts);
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
          session.status = 'waiting_gen';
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
        session.status = 'waiting_gen';
        session.stopReason = '';
        session.lastModelChangeAt = Date.now();
        pushLog(session, '已切回原对话，Goal 自动恢复监控与续跑', 'ok');
        broadcastSnapshot(true, true);
        // Fall through to process current observation immediately
      } else {
        if (obsChanged) broadcastSnapshot(false);
        return;
      }
    }

    // 1. Check conversation path lock (prevent sending prompts into the wrong chat on the same tab)
    // Skip while navigating to a new chat for context handoff so pre-unload heartbeats don't pause us.
    if (
      session.handoffStage !== 'navigating' &&
      !isConversationPathCompatible(session, obs.pathname)
    ) {
      stopSession(
        session,
        'paused',
        '已切到其他对话，为防把续跑指令发错对话已暂挂（切回原对话自动恢复，或新开标签页看其他对话）',
        false
      );
      session.pausedByPathSwitch = true;
      schedulePersistSessions(true);
      return;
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
          await sendTabCommand(tabId, { type: 'CMD_CLICK_RETRY' });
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

        // Completion / gates / loop breaker / limits are decided by the pure goal engine
        const outcome = settleTurn(session, config, latestText, signalText);
        if (outcome.kind === 'stop') {
          stopSession(session, outcome.status, outcome.reason, true);
          return;
        }
        if (outcome.kind === 'handoff') {
          session.handoffSummary = outcome.summary;
          session.handoffStage = 'navigating';
          const prefixMatch = (session.pathname || '').match(/^(\/u\/\d+)(?:\/|$)/);
          const nextPath = `${prefixMatch ? prefixMatch[1] : ''}/app`;
          session.lockedPath = nextPath;
          session.verifiedTaskPath = nextPath;
          const navRes = await sendTabCommand<{ ok: boolean }>(tabId, { type: 'CMD_NEW_CHAT' });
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
      if (obs.latestResponseText && obs.latestResponseText !== session.lastModelText) {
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
        // Priority: handoff_resume > verification > handoff_request > steering > continue
        const nextKind = pickNextPromptKind(session, config);
        if (nextKind === 'handoff_resume') {
          if (config.taskModeOnly && !session.isTaskMode) {
            const sw = await sendTabCommand<{ ok: boolean }>(tabId, {
              type: 'CMD_SWITCH_TASK_MODE',
            });
            if (sw?.ok) {
              session.isTaskMode = true;
              await new Promise((r) => setTimeout(r, 400));
            }
          }
          const sent = await triggerNextRound(
            session,
            buildHandoffResumePrompt(session.handoffSummary || '', config),
            '在新对话注入交接摘要继续执行'
          );
          if (sent) {
            session.handoffStage = null;
            session.handoffSummary = '';
            session.handoffCount = (session.handoffCount || 0) + 1;
            session.recentResponses = [];
            session.consecutiveLoopHits = 0;
            session.contextTokens = 0;
            pushLog(session, `上下文自动交接完成（第 ${session.handoffCount} 次）`, 'ok');
            pushTimeline(session, 'handoff', `新对话注入摘要完成（第 ${session.handoffCount} 次）`);
            broadcastSnapshot(true, true);
          }
        } else if (nextKind === 'verification') {
          await triggerNextRound(
            session,
            buildVerificationPrompt(config),
            '发送独立子 Agent 交叉验收指令'
          );
        } else if (nextKind === 'handoff_request') {
          const sent = await triggerNextRound(
            session,
            buildHandoffRequestPrompt(config),
            `上下文已达 ${session.contextTokens} tokens，请求生成交接摘要`
          );
          if (sent) {
            session.handoffStage = 'requested';
            broadcastSnapshot(true, true);
          }
        } else if (nextKind === 'steering') {
          const steer = session.steeringQueue.trim();
          session.steeringQueue = '';
          await triggerNextRound(session, steer, '发送插队纠偏指令');
        } else {
          const awaitingPlan = Boolean(config.planFirstMode && !session.planApproved);
          await triggerNextRound(
            session,
            buildContinuePrompt(config, session.currentRound + 1, true, awaitingPlan),
            awaitingPlan ? '自动续跑（继续完成只读调研方案）' : '自动发送续跑指令'
          );
        }
      } else {
        // Timers are lost when the service worker restarts; make sure a wake-up is pending.
        if (!cooldownTimers.has(tabId)) scheduleCooldownWake(tabId, session.cooldownUntil);
        broadcastSnapshot(false);
      }
    }
  }

  // ==================== Panel Actions ====================
  async function startGoalForTab(tabId: number, overrideGoal?: string) {
    const obs = await sendTabCommand<DomObservation>(tabId, { type: 'CMD_GET_OBS' });
    if (!obs) {
      const s = getOrCreateSession(tabId);
      pushLog(s, '未能连接当前标签页，请确认已打开 gemini.google.com 并刷新页面', 'error');
      broadcastSnapshot();
      return;
    }

    const session = getOrCreateSession(tabId, obs.url, obs.title);
    session.isTaskMode = obs.isTaskMode;

    if (!obs.isTaskMode) {
      const sw = await sendTabCommand<{ ok: boolean }>(tabId, { type: 'CMD_SWITCH_TASK_MODE' });
      if (sw?.ok) {
        pushLog(session, '已自动切换到「任务」模式', 'info');
        session.isTaskMode = true;
        await new Promise((r) => setTimeout(r, 350));
      } else if (config.taskModeOnly) {
        const msg =
          '当前对话不是「任务」模式且无法切换，请新建任务模式对话后再启动 Goal（或关闭「仅任务模式」）';
        stopSession(session, 'paused', msg);
        notifyUser('Bri-Web-Agent：当前不是任务模式', msg);
        return;
      } else {
        const warnMsg =
          '提醒：当前对话不是「任务」模式（已有普通对话无法自动切换），已继续在普通对话中运行 Goal';
        pushLog(session, warnMsg, 'warn');
        notifyUser('Bri-Web-Agent：非任务模式对话提醒', warnMsg);
      }
    }

    session.currentRound = 0;
    session.stopReason = '';
    session.pausedByPathSwitch = false;
    // Freeze Goal-scoped settings for this tab (global config + per-tab mode overrides)
    // so later global/other-tab edits never change this Goal mid-run.
    const effectiveStartCfg = resolveEffectiveTabConfig(config, session.tabOverrides);
    session.goalSpec = snapshotGoalSpec(effectiveStartCfg);
    syncTabStateToContent(session, true);
    if (overrideGoal !== undefined) {
      session.goalSpec.initialGoal = overrideGoal;
    }
    const goalCfg = cfgOf(session);
    session.extraRounds = 0;
    session.handoffStage = null;
    session.handoffSummary = '';
    session.handoffCount = 0;
    session.timeline = [];
    session.consecutiveFailures = 0;
    session.consecutiveRetries = 0;
    session.consecutiveLoopHits = 0;
    session.recentResponses = [];
    session.verificationTriggered = false;
    const initial = (goalCfg.initialGoal || '').trim();
    const takeoverAfterPlan =
      !initial &&
      goalCfg.planFirstMode &&
      Boolean(
        obs.latestResponseText &&
        checkKeywordMatch(obs.latestResponseText, goalCfg.planPauseKeyword, goalCfg)
      );
    session.planApproved = !goalCfg.planFirstMode || takeoverAfterPlan;
    session.pendingApproval = null;
    session.quotaWakeAt = null;
    session.lockedPath = obs.pathname;
    if (session.isTaskMode) {
      session.verifiedTaskPath = obs.pathname;
    }

    if (initial) {
      const modes = [
        goalCfg.planFirstMode ? '先出计划' : '',
        goalCfg.orchestratorParallelMode ? '主从并行' : '',
      ].filter(Boolean);
      const label = modes.length > 0 ? `发送初始目标（${modes.join(' + ')}）` : '发送初始目标';
      await triggerNextRound(session, buildStartPrompt(goalCfg), label);
    } else if (
      obs.isGenerating ||
      (goalCfg.waitForSubagents && (obs.runningSubagentsCount || 0) > 0)
    ) {
      session.currentRound = 1;
      session.runningSubagentsCount = obs.runningSubagentsCount || 0;
      session.status = 'waiting_gen';
      session.sawGeneratingInTurn = true;
      session.turnStartedAt = Date.now();
      session.lastModelText = obs.latestResponseText;
      session.lastModelChangeAt = Date.now();
      session.preSendModelSnapshot = '';
      pushLog(
        session,
        session.runningSubagentsCount > 0
          ? `已接管当前进行中的任务（检测到 ${session.runningSubagentsCount} 个子智能体正在运行），等待完成后自动续跑`
          : '已接管当前进行中的任务（记为第 1 轮），等待完成后自动续跑',
        'ok'
      );
      broadcastSnapshot();
    } else {
      const takeoverPrompt = takeoverAfterPlan
        ? buildContinuePrompt(goalCfg, 1, true, false)
        : buildStartPrompt(goalCfg);
      await triggerNextRound(
        session,
        takeoverPrompt,
        takeoverAfterPlan ? '接管已就绪方案并开始第 1 轮执行' : '直接接管并发送第 1 轮续跑'
      );
    }
  }

  async function resumeGoalForTab(tabId: number, immediate = false, refreshGoalSpec = false) {
    const session = sessions.get(tabId);
    if (!session) return;
    if (refreshGoalSpec) {
      // Manual resume = explicit user intent: apply the latest global config to this Goal
      // (extraRounds granted by review rejection are kept).
      session.goalSpec = snapshotGoalSpec(getGlobalConfig());
      pushLog(session, '已按当前配置更新本 Goal 参数', 'info');
    }
    const config = cfgOf(session);
    const obs = await sendTabCommand<DomObservation>(tabId, { type: 'CMD_GET_OBS' });
    if (!obs) {
      pushLog(session, '标签页无响应，无法恢复', 'error');
      broadcastSnapshot();
      return;
    }

    if (session.status === 'pending_plan') {
      session.planApproved = true;
    }
    session.lockedPath = obs.pathname;
    if (obs.isTaskMode) session.verifiedTaskPath = obs.pathname;
    session.stopReason = '';
    session.pausedByPathSwitch = false;
    session.consecutiveLoopHits = 0;
    session.consecutiveRetries = 0;
    session.pendingStallRecovery = false;
    session.quotaWakeAt = null;

    if (obs.isGenerating || (config.waitForSubagents && (obs.runningSubagentsCount || 0) > 0)) {
      session.runningSubagentsCount = obs.runningSubagentsCount || 0;
      session.status = 'waiting_gen';
      session.sawGeneratingInTurn = true;
      session.turnStartedAt = Date.now();
      session.lastModelChangeAt = Date.now();
      pushLog(
        session,
        session.runningSubagentsCount > 0
          ? `已恢复 Goal，检测到 ${session.runningSubagentsCount} 个子智能体正在运行，等待完成后再续跑`
          : '已恢复 Goal，等待当前生成结束后自动续跑',
        'ok'
      );
      broadcastSnapshot(true, true);
    } else if (immediate && session.steeringQueue.trim()) {
      const steer = session.steeringQueue.trim();
      session.steeringQueue = '';
      await triggerNextRound(session, steer, '发送人工确认/纠偏指令');
    } else {
      enterCooldown(session, immediate ? 1 : Math.max(1, Number(config.cooldownSec) || 4));
      pushLog(session, `已恢复 Goal，${session.cooldownLeft} 秒后进入下一轮`, 'ok');
      broadcastSnapshot(true, true);
    }
  }

  // ==================== Event Listeners ====================
  chrome.runtime.onConnect.addListener((port) => {
    if (port.name === 'gwa-sidepanel' || port.name === 'gwa-overlay') {
      let added = false;
      let pendingSubscribe: number[] | null = null;
      port.onMessage.addListener((m: { type?: string; tabIds?: unknown }) => {
        if (m?.type !== 'SUBSCRIBE' || !Array.isArray(m.tabIds)) return;
        const ids = m.tabIds.map(Number).filter((n) => Number.isFinite(n));
        if (added) hub.subscribe(port, ids);
        else pendingSubscribe = ids;
      });
      port.onDisconnect.addListener(() => {
        added = false;
        hub.removePort(port);
      });
      initOnce().then(() => {
        hub.addPort(port);
        added = true;
        if (pendingSubscribe) hub.subscribe(port, pendingSubscribe);
      });
    } else if (port.name === 'gwa-content-keepalive') {
      const tabId = port.sender?.tab?.id;
      if (typeof tabId === 'number') {
        const s = sessions.get(tabId);
        if (s) syncTabStateToContent(s);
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
      await startGoalForTab(msg.tabId);
      return { ok: true };
    },
    PANEL_PAUSE_GOAL: async (msg) => {
      const s = sessions.get(msg.tabId);
      if (s) stopSession(s, 'paused', '用户已手动暂停 Goal');
      return { ok: true };
    },
    PANEL_RESUME_GOAL: async (msg) => {
      await resumeGoalForTab(msg.tabId, false, true);
      return { ok: true };
    },
    PANEL_STOP_GOAL: async (msg) => {
      const s = sessions.get(msg.tabId);
      if (s) stopSession(s, 'stopped', msg.reason || '用户已手动停止 Goal');
      return { ok: true };
    },
    PANEL_STOP_ALL: async (_msg) => {
      for (const s of sessions.values()) {
        if (isEmergencyStoppable(s.status)) {
          stopSession(s, 'stopped', '全局急停：已停止所有未结束的 Agent');
        }
      }
      return { ok: true };
    },
    PANEL_SET_STEERING: async (msg) => {
      const s = getOrCreateSession(msg.tabId);
      s.steeringQueue = msg.text;
      if (msg.text.trim()) {
        pushLog(s, `已排入下轮纠偏指令：${msg.text.trim().slice(0, 40)}…`, 'info');
      } else {
        pushLog(s, '已清空下轮纠偏指令', 'info');
      }
      broadcastSnapshot();
      return { ok: true };
    },
    PANEL_APPROVAL_DECISION: async (msg) => {
      const s = sessions.get(msg.tabId);
      if (!s || !s.pendingApproval) {
        return { ok: false };
      }
      const wasGoalWaiting = s.status === 'waiting_approval';
      const promptId = s.pendingApproval.id;
      const toolName = s.pendingApproval.toolName;
      const sessionCfg = cfgOf(s);
      if (msg.decision === 'allow_once' || msg.decision === 'allow_session') {
        let allowLabel = toolName;
        if (msg.decision === 'allow_session') {
          const pending = s.pendingApproval;
          const { rule, label } = buildSessionAllowRule(
            toolName,
            pending.rawText || pending.summary
          );
          allowLabel = label;
          if (rule && !s.sessionAllowList.includes(rule)) {
            s.sessionAllowList.push(rule);
          }
        }
        const res = await sendTabCommand<{ ok: boolean }>(msg.tabId, {
          type: 'CMD_CLICK_APPROVAL',
          decision: 'allow',
        });
        s.lastAutoAllowed = { id: promptId, at: Date.now() };
        s.pendingApproval = null;
        if (wasGoalWaiting) {
          s.status = 'waiting_gen';
          s.lastModelChangeAt = Date.now();
        }
        if (res?.ok) {
          pushLog(
            s,
            msg.decision === 'allow_session'
              ? `人工放行并加入本会话白名单：${allowLabel}`
              : `人工放行一次：${toolName}`,
            'ok'
          );
          pushTimeline(
            s,
            'approval',
            msg.decision === 'allow_session'
              ? `人工放行（会话白名单）${allowLabel}`
              : `人工放行一次 ${toolName}`
          );
        } else {
          pushLog(s, '未找到页面上的允许按钮（可能已被手动处理）', 'warn');
        }
      } else {
        await sendTabCommand(msg.tabId, { type: 'CMD_CLICK_APPROVAL', decision: 'deny' });
        s.lastAutoAllowed = { id: promptId, at: Date.now() };
        s.pendingApproval = null;
        pushTimeline(s, 'approval', `人工拒绝 ${toolName}`);
        if (wasGoalWaiting) {
          if (msg.denyFeedback?.trim()) {
            s.steeringQueue = `【人工拒绝了工具「${toolName}」】原因：${msg.denyFeedback.trim()}。请换一种安全方式继续。`;
            enterCooldown(s, Math.max(2, sessionCfg.cooldownSec));
            pushLog(s, `人工拒绝工具「${toolName}」，已附说明自动继续`, 'warn');
          } else {
            stopSession(s, 'paused', `人工拒绝了工具「${toolName}」，Goal 已暂停`);
          }
        } else {
          pushLog(s, `全局审批：人工拒绝工具「${toolName}」`, 'warn');
        }
      }
      broadcastSnapshot();
      return { ok: true };
    },
    PANEL_PLAN_DECISION: async (msg) => {
      const s = sessions.get(msg.tabId);
      if (!s) {
        return { ok: false };
      }
      const fb = (msg.feedback || '').trim();
      const sessionCfg = cfgOf(s);
      if (msg.decision === 'approve') {
        s.planApproved = true;
        const doneKw = getPrimaryKeyword(sessionCfg);
        s.steeringQueue = fb
          ? `【方案已确认，开始执行】请严格按上述已确认的方案开始落地执行，并补充遵守以下要求：${fb}。全部完成并验证无误后，再在回复末尾输出 ${doneKw}。`
          : `【方案已确认，开始执行】请严格按上述已确认的方案与待办清单开始落地执行；全部完成并验证无误后，再在回复末尾输出 ${doneKw}。`;
        pushLog(s, fb ? `方案已确认（含补充要求），开始执行` : '方案已确认，开始正式执行', 'ok');
        await resumeGoalForTab(msg.tabId, true);
      } else {
        s.planApproved = false;
        const planKw = (sessionCfg.planPauseKeyword || '[PLAN_READY]').trim() || '[PLAN_READY]';
        const reviseText = fb || '请补充更具体的修改细节、涉及文件与风险点。';
        s.steeringQueue = `【方案修改意见（本轮仍仅调整方案，暂勿修改代码）】${reviseText}。请更新实施方案与 \`- [ ]\` 待办清单，并在末尾再次输出 ${planKw} 等待确认。`;
        pushLog(s, '已发送方案修改意见，等待模型重新出方案', 'warn');
        await resumeGoalForTab(msg.tabId, true);
      }
      return { ok: true };
    },
    PANEL_REVIEW_DECISION: async (msg) => {
      const s = sessions.get(msg.tabId);
      if (!s) {
        return { ok: false };
      }
      if (msg.decision === 'accept') {
        stopSession(s, 'completed', '人工验收通过，任务正式收工！');
      } else {
        const fb = (msg.feedback || '').trim() || '请重新检查未完成项并继续修复完善。';
        s.verificationTriggered = false;
        s.steeringQueue = `【人工验收打回】${fb}`;
        // Grant extra rounds to THIS Goal only if it already hit its limit
        // (never mutate the global config, which would leak into other tabs/future Goals).
        const effectiveMax = cfgOf(s).maxRounds;
        if (effectiveMax > 0 && s.currentRound >= effectiveMax) {
          s.extraRounds = (Number(s.extraRounds) || 0) + (s.currentRound - effectiveMax) + 3;
          pushLog(s, `本 Goal 轮次上限已顺延至 ${cfgOf(s).maxRounds} 轮`, 'info');
        }
        await resumeGoalForTab(msg.tabId, true);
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
      await saveGoalQueue(goalQueue, queueAutoRun);
      broadcastSnapshot(false);
      return { ok: true };
    },
    PANEL_QUEUE_START_NEXT: async (msg) => {
      const { next, rest } = popNextGoal(goalQueue);
      if (!next) return { ok: false };
      goalQueue = rest;
      await saveGoalQueue(goalQueue, queueAutoRun);
      broadcastSnapshot(false);
      await startGoalForTab(msg.tabId, next.text);
      return { ok: true };
    },
  };

  chrome.runtime.onMessage.addListener(
    (msg: ContentToBgMessage | PanelToBgMessage, sender, sendResponse) => {
      const handle = async () => {
        if (!msg || typeof msg !== 'object') return;

        // --- From Content Script ---
        if (msg.type === 'CONTENT_HEARTBEAT' && sender.tab?.id) {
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
        if (msg.type === 'CONTENT_REPORT_WIZ_PREFIX' && msg.prefix) {
          if (wizPrefix !== msg.prefix) {
            wizPrefix = msg.prefix;
            await saveWizPrefix(msg.prefix);
          }
          return;
        }
        if (msg.type === 'CONTENT_START_GOAL_COMMAND' && sender.tab?.id) {
          const tabId = sender.tab.id;
          const s = getOrCreateSession(tabId);
          if (msg.modeOverrides && Object.keys(msg.modeOverrides).length > 0) {
            s.tabOverrides = { ...(s.tabOverrides || {}), ...msg.modeOverrides };
            syncTabStateToContent(s);
          }
          await startGoalForTab(tabId, msg.goalText);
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
          msg.type === 'PANEL_APPROVAL_DECISION' ||
          msg.type === 'PANEL_PLAN_DECISION' ||
          msg.type === 'PANEL_REVIEW_DECISION' ||
          msg.type === 'PANEL_QUEUE_START_NEXT')
          ? msg.tabId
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
        msg.type.startsWith('PANEL_')
      ) {
        return true;
      }
      return false;
    }
  );

  // Track active tab & cleanup closed tabs
  chrome.tabs.onActivated.addListener(async ({ tabId }) => {
    try {
      const tab = await chrome.tabs.get(tabId);
      if (tab.url?.startsWith('https://gemini.google.com/')) {
        activeTabId = tabId;
        getOrCreateSession(tabId, tab.url, tab.title || 'Gemini');
        broadcastSnapshot();
      }
    } catch {}
  });

  chrome.tabs.onRemoved.addListener((tabId) => {
    lastObsSignature.delete(tabId);
    sendingLocks.delete(tabId);
    clearCooldownTimer(tabId);
    tabQueue.forget(tabId);
    heartbeatTextCache.delete(tabId);
    lastTodoParsedText.delete(tabId);
    if (sessions.delete(tabId)) {
      chrome.alarms.clear(`${ALARM_QUOTA_WAKE_PREFIX}${tabId}`).catch(() => {});
      if (activeTabId === tabId) {
        const next = sessions.keys().next();
        activeTabId = next.done ? null : next.value;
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

      await refreshUsageQuota();
      await runTabTask(tabId, async () => {
        if (sessions.get(tabId) !== s || s.status !== 'waiting_quota') return;
        const q = checkQuotaGuard(usage.data, config);
        if (!q.exceeded) {
          pushLog(s, '额度窗口已刷新，自动唤醒并恢复 Goal！', 'ok');
          notifyUser('Bri-Web-Agent 已自动唤醒', '额度已重置，正在继续执行剩余任务。');
          await resumeGoalForTab(tabId);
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
    const tabId = Number(notificationId.slice(NOTIFY_APPROVAL_PREFIX.length));
    if (!Number.isFinite(tabId)) return;
    const decision = buttonIndex === 0 ? 'allow_once' : 'deny';
    void initOnce()
      .then(() =>
        runTabTask(tabId, () =>
          panelHandlers.PANEL_APPROVAL_DECISION({
            type: 'PANEL_APPROVAL_DECISION',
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
    if (!notificationId.startsWith(NOTIFY_APPROVAL_PREFIX)) return;
    const tabId = Number(notificationId.slice(NOTIFY_APPROVAL_PREFIX.length));
    if (!Number.isFinite(tabId)) return;
    void initOnce()
      .then(() => panelHandlers.PANEL_FOCUS_TAB({ type: 'PANEL_FOCUS_TAB', tabId }))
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
        let targetTabId = activeTabId;
        if (targetTabId === null) {
          try {
            const [tab] = await chrome.tabs.query({
              active: true,
              currentWindow: true,
              url: 'https://gemini.google.com/*',
            });
            if (typeof tab?.id === 'number') targetTabId = tab.id;
          } catch {}
        }
        if (targetTabId === null) return;
        const tabId = targetTabId;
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
