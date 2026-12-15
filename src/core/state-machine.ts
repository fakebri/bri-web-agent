import { AgentConfig, LogEntry, TabSessionState, TodoItem, TodoProgress, UsageData } from './types';

export function extractTodoProgress(text: string): TodoProgress | null {
  if (!text) return null;
  const items: TodoItem[] = [];
  const seen = new Set<string>();
  const lines = text.split(/\r?\n/);

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.length > 180) continue;

    let done = false;
    let inProgress = false;
    let label = '';

    // Standard Markdown checkboxes: - [x] ..., * [ ] ..., 1. [/] ...
    const mdMatch = line.match(/^(?:[-*+•]|\d+[.)])\s*\[([ xX✓✔/])\]\s+(.+)$/);
    if (mdMatch) {
      const mark = mdMatch[1];
      done = mark === 'x' || mark === 'X' || mark === '✓' || mark === '✔';
      inProgress = mark === '/';
      label = mdMatch[2].trim();
    } else {
      // Unicode status bullets: ✅ ..., ☑ ..., ☐ ..., ⏳ ...
      const uniMatch = line.match(/^(?:[-*+]\s*)?([✅☑✔☐⬜⏳🔄])\s+(.+)$/);
      if (uniMatch) {
        const icon = uniMatch[1];
        done = icon === '✅' || icon === '☑' || icon === '✔';
        inProgress = icon === '⏳' || icon === '🔄';
        label = uniMatch[2].trim();
      }
    }

    if (!label) continue;
    // Strip light markdown bold/code wrappers for cleaner display
    const cleanLabel = label.replace(/\*\*(.+?)\*\*/g, '$1').replace(/`(.+?)`/g, '$1').trim();
    if (!cleanLabel) continue;
    const key = cleanLabel.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    items.push({ text: cleanLabel, done, inProgress });
    if (items.length >= 20) break;
  }

  if (items.length < 2) return null;
  const doneCount = items.filter((i) => i.done).length;
  return { done: doneCount, total: items.length, items };
}

export function formatTimeNow(): string {
  const now = new Date();
  return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`;
}

export function createInitialSession(tabId: number, url = '', title = ''): TabSessionState {
  let pathname = '/';
  try {
    pathname = url ? new URL(url).pathname : '/';
  } catch {}
  return {
    tabId,
    title: title || `Tab #${tabId}`,
    url,
    pathname,
    isTaskMode: false,
    status: 'idle',
    currentRound: 0,
    cooldownLeft: 0,
    stopReason: '',
    lockedPath: null,
    verifiedTaskPath: null,
    sawGeneratingInTurn: false,
    turnStartedAt: 0,
    lastModelText: '',
    lastModelChangeAt: 0,
    preSendModelSnapshot: '',
    consecutiveFailures: 0,
    consecutiveRetries: 0,
    consecutiveLoopHits: 0,
    recentResponses: [],
    verificationTriggered: false,
    steeringQueue: '',
    pendingApproval: null,
    sessionAllowList: [],
    quotaWakeAt: null,
    todoProgress: null,
    contextTokens: 0,
    contextTurns: 0,
    contextSource: 'dom',
    tps: {
      current: 0,
      max: 0,
      min: 0,
      avg: 0,
      samples: [],
      active: false,
      updatedAt: 0,
    },
    lastUpdatedAt: Date.now(),
    logs: [],
  };
}

export function pushLog(
  session: TabSessionState,
  msg: string,
  level: LogEntry['level'] = 'info'
): void {
  session.logs.unshift({
    ts: formatTimeNow(),
    level,
    msg,
  });
  if (session.logs.length > 60) {
    session.logs.length = 60;
  }
  session.lastUpdatedAt = Date.now();
}

export function getPrimaryKeyword(config: AgentConfig): string {
  const raw = (config.stopKeywords || '').trim();
  if (!raw) return '[GOAL_DONE]';
  if (config.useRegex) return raw;
  const first = raw
    .split(/[\n,，]+/)
    .map((s) => s.trim())
    .filter(Boolean)[0];
  return first || '[GOAL_DONE]';
}

export function checkKeywordMatch(text: string, rawKeywords: string, config: AgentConfig): string | null {
  if (!text) return null;
  const raw = (rawKeywords || '').trim();
  if (!raw) return null;

  if (config.useRegex) {
    try {
      const re = new RegExp(raw, config.ignoreCase ? 'i' : '');
      const m = text.match(re);
      return m ? m[0] : null;
    } catch {
      return null;
    }
  }

  const parts = raw
    .split(/[\n,，]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const haystack = config.ignoreCase ? text.toLowerCase() : text;
  for (const kw of parts) {
    const needle = config.ignoreCase ? kw.toLowerCase() : kw;
    if (needle && haystack.includes(needle)) {
      return kw;
    }
  }
  return null;
}

export function getNormalizedMcpList(raw: string): string[] {
  const trimmed = (raw || '').trim();
  if (!trimmed) return [];
  const seen = new Set<string>();
  const list: string[] = [];
  for (const part of trimmed.split(/[\n,，]+/)) {
    const clean = part.trim().replace(/^@+/, '').trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    list.push(clean);
  }
  return list;
}

export function buildContinuePrompt(config: AgentConfig, nextRound: number): string {
  const maxText = config.maxRounds > 0 ? String(config.maxRounds) : '∞';
  const kw = getPrimaryKeyword(config);
  const verifiedKw = (config.verifiedKeyword || '[VERIFIED_DONE]').trim();
  const mcpList = getNormalizedMcpList(config.mcpMention);

  const base = (config.continuePrompt || '')
    .replace(/\{round\}/g, String(nextRound))
    .replace(/\{max\}/g, maxText)
    .replace(/\{keyword\}/g, kw)
    .replace(/\{verified_keyword\}/g, verifiedKw)
    .replace(/\{mcp\}/g, mcpList.map((n) => `@${n}`).join(' '));

  if (config.orchestratorParallelMode) {
    return `${base}\n【主从并行】可独立处理的调研/修改/测试子任务请尽量并行派发子 Agent 执行，并持续更新 \`- [ ]\` 进度清单。`;
  }
  return base;
}

export function buildStartPrompt(config: AgentConfig): string {
  const initial = (config.initialGoal || '').trim();
  const base = initial || buildContinuePrompt(config, 1);
  const directives: string[] = [];

  if (config.planFirstMode) {
    const planKw = (config.planPauseKeyword || '[PLAN_READY]').trim() || '[PLAN_READY]';
    directives.push(
      `【先出计划模式】本轮请先只读调研，不要修改代码或执行写入操作。请给出清晰的修改方案、涉及文件与 \`- [ ]\` 待办清单，并在末尾输出 ${planKw} 暂停等待人工确认。`
    );
  }

  if (config.orchestratorParallelMode && initial) {
    directives.push(
      '【主从并行模式】请作为主编排 Agent 运行：将互不冲突的调研、修改或测试拆分为多个子任务并行派发子 Agent 同时执行，并用 `- [ ]` 清单汇报进度，最后统一汇总收口。'
    );
  }

  return directives.length > 0 ? `${base}\n\n${directives.join('\n')}` : base;
}

export function buildVerificationPrompt(config: AgentConfig): string {
  const verifiedKw = (config.verifiedKeyword || '[VERIFIED_DONE]').trim();
  return (config.verificationPrompt || '').replace(/\{verified_keyword\}/g, verifiedKw);
}

export function checkQuotaGuard(
  usage: UsageData | null,
  config: AgentConfig
): { exceeded: boolean; currentPct: number | null; wakeAt: number | null } {
  const limit = Number(config.quotaGuardPct) || 0;
  if (limit <= 0 || !usage || !usage.fiveHourly) {
    return { exceeded: false, currentPct: null, wakeAt: null };
  }
  // Ignore stale cache older than 15 minutes
  if (usage.fetchedAt && Date.now() - usage.fetchedAt > 15 * 60_000) {
    return { exceeded: false, currentPct: null, wakeAt: null };
  }
  const pct = usage.fiveHourly.percentageUsed;
  if (typeof pct !== 'number') {
    return { exceeded: false, currentPct: null, wakeAt: null };
  }
  const rounded = Math.round(pct * 100);
  if (pct * 100 >= limit) {
    let wakeAt: number | null = null;
    if (usage.fiveHourly.windowRefreshesAt) {
      const ts = new Date(usage.fiveHourly.windowRefreshesAt).getTime();
      if (Number.isFinite(ts) && ts > Date.now()) {
        // Add 20s buffer after official refresh timestamp
        wakeAt = ts + 20_000;
      }
    }
    return { exceeded: true, currentPct: rounded, wakeAt };
  }
  return { exceeded: false, currentPct: rounded, wakeAt: null };
}

export function isConversationPathCompatible(session: TabSessionState, currentPath: string): boolean {
  if (!session.lockedPath) return true;
  if (currentPath === session.lockedPath) return true;
  if (
    (session.lockedPath === '/app' || session.lockedPath === '/devmode') &&
    currentPath.startsWith('/app/')
  ) {
    session.lockedPath = currentPath;
    if (session.verifiedTaskPath === '/app' || session.verifiedTaskPath === '/devmode') {
      session.verifiedTaskPath = currentPath;
    }
    return true;
  }
  return false;
}
