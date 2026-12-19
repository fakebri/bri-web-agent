import type {
  AgentConfig,
  FullSnapshot,
  ModelLockPref,
  ModelOption,
  QueuedGoal,
  TabSessionState,
  ThinkingPref,
  UpdateState,
  UsageState,
} from '../core/types';

/**
 * Snapshot hub: pushes UI state to side panel / in-page overlay ports.
 *
 * Instead of broadcasting the FULL snapshot of every session to every port on every change
 * (O(tabs²) traffic with heavy fields like full model text), the hub:
 *  1. strips heavy internal fields (UI views),
 *  2. sends only sessions/globals that actually changed since the last flush (PATCH),
 *  3. sends full detail only for the tabs a port subscribes to (its own tab + the selected tab);
 *     other tabs get a lite view (no logs / TPS samples) which is enough for the tab overview,
 *  4. coalesces bursts of changes into one flush.
 */

export interface HubGlobals {
  activeTabId: number | null;
  config: AgentConfig;
  usage: UsageState;
  update: UpdateState;
  thinking: ThinkingPref | null;
  modelLock: ModelLockPref | null;
  availableModels: ModelOption[];
  availableMcps: string[];
  goalQueue: QueuedGoal[];
  queueAutoRun: boolean;
}

export type GlobalsPatch = Partial<HubGlobals>;

export interface SnapshotPatch {
  type: 'PATCH';
  globals?: GlobalsPatch;
  /** tabId -> new session view, or null when the session was removed */
  sessions?: Record<number, TabSessionState | null>;
}

const LAST_TEXT_TAIL = 600;

/** UI view of a session: drops internal-only heavy fields. */
export function toSessionView(s: TabSessionState): TabSessionState {
  return {
    ...s,
    lastModelText: s.lastModelText ? s.lastModelText.slice(-LAST_TEXT_TAIL) : '',
    pendingSend: s.pendingSend ? { ...s.pendingSend, text: '' } : undefined,
    skillSnapshot: s.skillSnapshot?.map(({ id, name }) => ({ id, name, instructions: '' })),
    handoffSummary: '',
    preSendModelSnapshot: '',
    recentResponses: [],
  };
}

/** Lite view for tabs a port is not looking at in detail (tab overview only). */
export function toLiteSessionView(s: TabSessionState): TabSessionState {
  const v = toSessionView(s);
  return {
    ...v,
    lastModelText: '',
    goalSpec: null,
    skillSnapshot: undefined,
    reportSpec: undefined,
    reportContext: undefined,
    reportTitle: undefined,
    reportUrl: undefined,
    pendingSend: undefined,
    steeringQueue: '',
    sessionAllowList: [],
    pendingApproval: v.pendingApproval
      ? { ...v.pendingApproval, summary: '', rawText: undefined }
      : null,
    logs: [],
    timeline: [],
    tps: { ...v.tps, samples: [] },
    todoProgress: v.todoProgress
      ? { done: v.todoProgress.done, total: v.todoProgress.total, items: [] }
      : null,
  };
}

/** Stable change signature; ignores lastUpdatedAt which ticks on every heartbeat. */
export function viewSignature(view: TabSessionState): string {
  const { lastUpdatedAt: _ignored, ...rest } = view;
  return JSON.stringify(rest);
}

interface PortState {
  /** Tabs to send in full detail; null = everything in full (until the client subscribes). */
  detail: Set<number> | null;
  /** The tab hosting this port (in-page overlay) — always detailed. */
  ownTabId: number | null;
}

export interface SnapshotHub {
  addPort(port: chrome.runtime.Port): void;
  removePort(port: chrome.runtime.Port): void;
  /** Port asks for full detail of these tabs (its own tab is always included). */
  subscribe(port: chrome.runtime.Port, tabIds: number[]): void;
  /** Full snapshot (all sessions in full detail) for one-shot RPC callers. */
  buildFullSnapshot(): FullSnapshot;
  /** Schedule a coalesced flush of changes to all ports. */
  schedule(): void;
  /** Flush immediately (tests / critical transitions). */
  flush(): void;
  portCount(): number;
}

export function createSnapshotHub(
  getGlobals: () => HubGlobals,
  getSessions: () => Map<number, TabSessionState>,
  options: { delayMs?: number } = {}
): SnapshotHub {
  const delayMs = options.delayMs ?? 100;
  const ports = new Map<chrome.runtime.Port, PortState>();

  // Signatures of what has been sent so far (shared by all ports: every port receives every
  // change of the variant it subscribes to, and new/re-subscribed ports get a full resync).
  const lastFullSig = new Map<number, string>();
  const lastLiteSig = new Map<number, string>();
  const lastGlobalSig = new Map<keyof HubGlobals, string>();
  let timer: ReturnType<typeof setTimeout> | null = null;

  function wantsDetail(state: PortState, tabId: number): boolean {
    return state.detail === null || state.ownTabId === tabId || state.detail.has(tabId);
  }

  function buildScopedSnapshot(state: PortState): FullSnapshot {
    const g = getGlobals();
    const sessions: Record<number, TabSessionState> = {};
    for (const [id, s] of getSessions()) {
      sessions[id] = wantsDetail(state, id) ? toSessionView(s) : toLiteSessionView(s);
    }
    return { ...g, sessions };
  }

  function post(port: chrome.runtime.Port, msg: unknown) {
    try {
      port.postMessage(msg);
    } catch {
      ports.delete(port);
    }
  }

  function flush() {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (ports.size === 0) return;
    const sessions = getSessions();

    // Globals diff
    const g = getGlobals();
    const globals: GlobalsPatch = {};
    let hasGlobals = false;
    for (const key of Object.keys(g) as (keyof HubGlobals)[]) {
      const sig = JSON.stringify(g[key]);
      if (lastGlobalSig.get(key) !== sig) {
        lastGlobalSig.set(key, sig);
        (globals as Record<string, unknown>)[key] = g[key];
        hasGlobals = true;
      }
    }

    // Sessions diff (full + lite variants)
    const changedFull = new Map<number, TabSessionState>();
    const changedLite = new Map<number, TabSessionState>();
    for (const [id, s] of sessions) {
      const full = toSessionView(s);
      const fullSig = viewSignature(full);
      if (lastFullSig.get(id) !== fullSig) {
        lastFullSig.set(id, fullSig);
        changedFull.set(id, full);
      }
      const lite = toLiteSessionView(s);
      const liteSig = viewSignature(lite);
      if (lastLiteSig.get(id) !== liteSig) {
        lastLiteSig.set(id, liteSig);
        changedLite.set(id, lite);
      }
    }
    const removed: number[] = [];
    for (const id of [...lastFullSig.keys()]) {
      if (!sessions.has(id)) {
        lastFullSig.delete(id);
        lastLiteSig.delete(id);
        removed.push(id);
      }
    }

    if (!hasGlobals && changedFull.size === 0 && changedLite.size === 0 && removed.length === 0) {
      return;
    }

    for (const [port, state] of ports) {
      const patchSessions: Record<number, TabSessionState | null> = {};
      let n = 0;
      for (const [id, view] of changedFull) {
        if (wantsDetail(state, id)) {
          patchSessions[id] = view;
          n++;
        }
      }
      for (const [id, view] of changedLite) {
        if (!wantsDetail(state, id)) {
          patchSessions[id] = view;
          n++;
        }
      }
      for (const id of removed) {
        patchSessions[id] = null;
        n++;
      }
      if (!hasGlobals && n === 0) continue;
      const patch: SnapshotPatch = { type: 'PATCH' };
      if (hasGlobals) patch.globals = globals;
      if (n > 0) patch.sessions = patchSessions;
      post(port, patch);
    }
  }

  function schedule() {
    if (timer !== null) return;
    timer = setTimeout(flush, delayMs);
  }

  function addPort(port: chrome.runtime.Port) {
    const ownTabId = typeof port.sender?.tab?.id === 'number' ? port.sender.tab.id : null;
    const selected = ownTabId ?? getGlobals().activeTabId;
    const state: PortState = { detail: new Set(selected == null ? [] : [selected]), ownTabId };
    ports.set(port, state);
    post(port, { type: 'SNAPSHOT', ownTabId, snapshot: buildScopedSnapshot(state) });
  }

  function removePort(port: chrome.runtime.Port) {
    ports.delete(port);
  }

  function subscribe(port: chrome.runtime.Port, tabIds: number[]) {
    const state = ports.get(port);
    if (!state) return;
    const prev = state.detail;
    const next = new Set(tabIds.filter((id) => typeof id === 'number' && Number.isFinite(id)));
    state.detail = next;
    // Upgrade newly detailed tabs right away (they may only have a lite view client-side)
    const sessions = getSessions();
    const patchSessions: Record<number, TabSessionState | null> = {};
    let n = 0;
    for (const id of next) {
      // prev === null means the client already holds everything in full detail
      if (prev === null || prev.has(id)) continue;
      const s = sessions.get(id);
      if (s) {
        patchSessions[id] = toSessionView(s);
        n++;
      }
    }
    // Downgrade tabs no longer detailed so the client does not keep stale full data forever
    if (prev !== null) {
      for (const id of prev) {
        if (next.has(id) || id === state.ownTabId) continue;
        const s = sessions.get(id);
        if (s) {
          patchSessions[id] = toLiteSessionView(s);
          n++;
        }
      }
    } else {
      for (const [id, s] of sessions) {
        if (!wantsDetail(state, id)) {
          patchSessions[id] = toLiteSessionView(s);
          n++;
        }
      }
    }
    if (n > 0) post(port, { type: 'PATCH', sessions: patchSessions } satisfies SnapshotPatch);
  }

  function buildFullSnapshot(): FullSnapshot {
    return buildScopedSnapshot({ detail: null, ownTabId: null });
  }

  return {
    addPort,
    removePort,
    subscribe,
    buildFullSnapshot,
    schedule,
    flush,
    portCount: () => ports.size,
  };
}
