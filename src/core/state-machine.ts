import {
  AgentConfig,
  DEFAULT_SUBAGENT_TEMPLATES,
  LogEntry,
  SubagentTemplate,
  TabSessionState,
  TodoItem,
  TodoProgress,
  UsageData,
} from './types';

interface ParsedTodoLine {
  item: TodoItem;
  isCheckbox: boolean;
}

function parseTodoLine(rawLine: string): ParsedTodoLine | null {
  const line = rawLine.trim();
  if (!line || line.length > 320) return null;

  // Standard Markdown checkboxes (rendered <ul><li> strips leading "- " in innerText, so bullet prefix is optional)
  const mdMatch = line.match(/^(?:(?:[-*+•◦○]|\d+[.)])\s*)?\[\s*([xX✓✔/]?)\s*\]\s+(.+)$/);
  if (mdMatch) {
    const mark = mdMatch[1];
    const done = mark === 'x' || mark === 'X' || mark === '✓' || mark === '✔';
    const inProgress = mark === '/';
    const label = mdMatch[2].trim();
    const cleanLabel = label.replace(/\*\*(.+?)\*\*/g, '$1').replace(/`(.+?)`/g, '$1').trim();
    if (!cleanLabel) return null;
    return { item: { text: cleanLabel, done, inProgress }, isCheckbox: true };
  }

  // Unicode status bullets: ✅ ..., ☑ ..., ☐ ..., ⏳ ...
  const uniMatch = line.match(/^(?:(?:[-*+•◦○]|\d+[.)])\s*)?([✅☑✔☐⬜⏳🔄])\s+(.+)$/);
  if (uniMatch) {
    const icon = uniMatch[1];
    const done = icon === '✅' || icon === '☑' || icon === '✔';
    const inProgress = icon === '⏳' || icon === '🔄';
    const label = uniMatch[2].trim();
    const cleanLabel = label.replace(/\*\*(.+?)\*\*/g, '$1').replace(/`(.+?)`/g, '$1').trim();
    if (!cleanLabel) return null;
    return { item: { text: cleanLabel, done, inProgress }, isCheckbox: false };
  }

  return null;
}

export function extractTodoProgress(text: string): TodoProgress | null {
  if (!text) return null;
  const lines = text.split(/\r?\n/);

  // Group contiguous checklist items into blocks so a later updated checklist
  // in the same response (e.g. [ ] before subagents -> [x] after completion)
  // cleanly supersedes the earlier one even if wording changes slightly.
  const blocks: { items: TodoItem[]; hasCheckbox: boolean }[] = [];
  let current: { items: TodoItem[]; indexByKey: Map<string, number>; hasCheckbox: boolean } | null =
    null;

  const flushCurrent = () => {
    if (current && current.items.length > 0) {
      blocks.push({ items: current.items, hasCheckbox: current.hasCheckbox });
    }
    current = null;
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    const parsed = parseTodoLine(trimmed);
    if (parsed) {
      if (!current) {
        current = { items: [], indexByKey: new Map(), hasCheckbox: false };
      }
      if (parsed.isCheckbox) current.hasCheckbox = true;

      const key = parsed.item.text.toLowerCase();
      const existingIdx = current.indexByKey.get(key);
      if (existingIdx !== undefined) {
        // Later occurrence updates status of the same item
        current.items[existingIdx] = parsed.item;
      } else if (current.items.length < 20) {
        current.indexByKey.set(key, current.items.length);
        current.items.push(parsed.item);
      }
    } else {
      flushCurrent();
    }
  }
  flushCurrent();

  // Prefer the latest block with >= 2 items; fallback to the latest explicit [ ]/[x] block with >= 1 item
  let chosen: TodoItem[] | null = null;
  for (let i = blocks.length - 1; i >= 0; i--) {
    if (blocks[i].items.length >= 2) {
      chosen = blocks[i].items;
      break;
    }
  }
  if (!chosen) {
    for (let i = blocks.length - 1; i >= 0; i--) {
      if (blocks[i].hasCheckbox && blocks[i].items.length >= 1) {
        chosen = blocks[i].items;
        break;
      }
    }
  }

  if (!chosen || chosen.length === 0) return null;
  const doneCount = chosen.filter((i) => i.done).length;
  return { done: doneCount, total: chosen.length, items: chosen };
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
    planApproved: false,
    steeringQueue: '',
    pendingApproval: null,
    sessionAllowList: [],
    quotaWakeAt: null,
    runningSubagentsCount: 0,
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

  // Strip fenced code blocks and inline backticks so quoting `[GOAL_DONE]` or `[PLAN_READY]` in docs/plans never false-triggers
  const cleanedText = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`\n]+`/g, ' ');

  if (config.useRegex) {
    try {
      const re = new RegExp(raw, config.ignoreCase ? 'i' : '');
      const m = cleanedText.match(re);
      return m ? m[0] : null;
    } catch {
      return null;
    }
  }

  const parts = raw
    .split(/[\n,，]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const haystack = config.ignoreCase ? cleanedText.toLowerCase() : cleanedText;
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

function getActiveTemplates(config: AgentConfig): SubagentTemplate[] {
  return Array.isArray(config.subagentTemplates) && config.subagentTemplates.length > 0
    ? config.subagentTemplates
    : DEFAULT_SUBAGENT_TEMPLATES;
}

function formatTemplateLine(t: SubagentTemplate): string {
  const accessLabel = t.access === 'readwrite' ? '可写' : '只读';
  const rolePart = t.role && t.role !== t.name ? ` (${t.role})` : '';
  const scene = t.whenToUse ? `适用：${t.whenToUse}；` : '';
  return `- ${t.name}${rolePart} [${accessLabel}]：${scene}执行规范：${t.promptSpec}`;
}

export function describeOrchestratorMode(config: AgentConfig): string {
  if (!config.orchestratorParallelMode) return '';
  if (config.orchestratorMode === 'template_pool') {
    const count = getActiveTemplates(config).length;
    return `主从并行·模板按需(${count})`;
  }
  if (config.orchestratorMode === 'pinned') {
    const all = getActiveTemplates(config);
    const pinned = all.filter((t) => config.orchestratorPinnedIds.includes(t.id));
    const ruleLabel = config.orchestratorPinnedRule === 'require' ? '强制' : '仅限';
    return `主从并行·${ruleLabel}${pinned.length || all.length}角色`;
  }
  return '主从并行·自主';
}

export function buildOrchestratorDirective(
  config: AgentConfig,
  phase: 'start' | 'continue'
): string {
  if (!config.orchestratorParallelMode) return '';

  const mode = config.orchestratorMode || 'free';
  const allTemplates = getActiveTemplates(config);

  if (mode === 'free') {
    if (phase === 'start') {
      return '【主从并行 · 自主模式】请作为主编排 Agent 运行：将互不冲突的调研、修改或测试拆分为多个子任务，自行设计合适的子 Agent 角色与指令并行派发执行。注意：多个可写子 Agent 必须按文件/目录严格划分写边界，禁止同时修改同一文件；用 `- [ ] [角色名] 子任务` 清单持续汇报进度，最后统一汇总收口。';
    }
    return '【主从并行 · 自主模式】可独立处理的调研/修改/测试子任务请继续并行派发子 Agent 执行（确保文件写边界不冲突），并持续更新 `- [ ] [角色名] 子任务` 进度清单。';
  }

  if (mode === 'template_pool') {
    const names = allTemplates.map((t) => t.name).join('、');
    if (phase === 'start') {
      const catalog = allTemplates.map(formatTemplateLine).join('\n');
      return [
        '【主从并行 · 模板按需模式】请作为主编排 Agent 运行，按任务需要从以下内置子 Agent 模板池中挑选合适角色并行派发。派发时须将对应模板的权限边界与执行规范完整写入子 Agent 指令，多个可写子 Agent 严禁同时修改同一文件，并用 `- [ ] [角色名] 子任务` 清单汇报进度：',
        catalog,
      ].join('\n');
    }
    return `【主从并行 · 模板按需】请继续按需从模板池（${names}）中挑选合适子 Agent 并行执行，遵守各自权限边界与规范，并更新 \`- [ ] [角色名] 子任务\` 进度清单。`;
  }

  // mode === 'pinned'
  const pinnedList = allTemplates.filter((t) => config.orchestratorPinnedIds.includes(t.id));
  const effectiveList = pinnedList.length > 0 ? pinnedList : allTemplates;
  const names = effectiveList.map((t) => t.name).join('、');
  const isRequire = config.orchestratorPinnedRule === 'require';

  if (phase === 'start') {
    const catalog = effectiveList.map(formatTemplateLine).join('\n');
    const ruleText = isRequire
      ? `【主从并行 · 强制调用指定子 Agent】请作为主编排 Agent 运行：本任务**必须**为以下全部 ${effectiveList.length} 个指定子 Agent（${names}）分别派发任务，不可跳过任何一个；可将互不冲突的子任务并行派发。派发时须完整遵守各自权限边界与执行规范，并在 \`- [ ] [角色名] 子任务\` 清单中逐项汇报每个角色的完成状态：`
      : `【主从并行 · 仅限指定子 Agent】请作为主编排 Agent 运行：本任务**仅允许**从以下 ${effectiveList.length} 个指定子 Agent（${names}）中按需挑选并并行派发，**严禁**自行创建或调用列表之外的其他子 Agent 角色。派发时须完整遵守各自权限边界与执行规范，并用 \`- [ ] [角色名] 子任务\` 清单汇报进度：`;
    return `${ruleText}\n${catalog}`;
  }

  return isRequire
    ? `【主从并行 · 强制指定角色】请确保已为全部指定子 Agent（${names}）派发并完成对应任务，未完成的角色请立即补派或推进，并更新 \`- [ ] [角色名] 子任务\` 进度清单。`
    : `【主从并行 · 仅限指定角色】请继续仅在指定子 Agent（${names}）范围内按需并行派发（禁止调用列表外角色），并更新 \`- [ ] [角色名] 子任务\` 进度清单。`;
}

export function buildContinuePrompt(
  config: AgentConfig,
  nextRound: number,
  includeOrchestrator = true
): string {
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

  if (includeOrchestrator && config.orchestratorParallelMode) {
    const orch = buildOrchestratorDirective(config, 'continue');
    return orch ? `${base}\n${orch}` : base;
  }
  return base;
}

export function buildStartPrompt(config: AgentConfig): string {
  const initial = (config.initialGoal || '').trim();
  const base = initial || buildContinuePrompt(config, 1, false);
  const directives: string[] = [];

  if (config.planFirstMode) {
    const planKw = (config.planPauseKeyword || '[PLAN_READY]').trim() || '[PLAN_READY]';
    directives.push(
      `【先出计划模式】本轮请先只读调研，不要修改代码或执行写入操作。请给出清晰的修改方案、涉及文件与 \`- [ ]\` 待办清单，并在末尾输出 ${planKw} 暂停等待人工确认。`
    );
  } else if (initial) {
    const doneKw = getPrimaryKeyword(config);
    if (doneKw && !initial.includes(doneKw)) {
      directives.push(
        `【自动续跑协议】请直接推进并完成上述目标，用 \`- [ ]\` 清单持续汇报进度；只有在所有目标彻底完成并验证无误后，才在回复末尾输出 ${doneKw}。`
      );
    }
  }

  if (config.orchestratorParallelMode) {
    const orch = buildOrchestratorDirective(config, 'start');
    if (orch) directives.push(orch);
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

function stripAccountPrefix(path: string): { prefix: string; rest: string } {
  const clean = (path || '/').replace(/\/+$/, '') || '/';
  const m = clean.match(/^(\/u\/\d+)(\/.*)?$/);
  if (m) {
    return { prefix: m[1], rest: (m[2] || '/').replace(/\/+$/, '') || '/' };
  }
  return { prefix: '', rest: clean };
}

function isNewChatEntryPath(rest: string): boolean {
  return (
    rest === '/' ||
    rest === '/app' ||
    rest === '/devmode' ||
    /^\/gem\/[^/]+$/.test(rest)
  );
}

export function isConversationPathCompatible(session: TabSessionState, currentPath: string): boolean {
  if (!session.lockedPath) return true;
  const locked = stripAccountPrefix(session.lockedPath);
  const curr = stripAccountPrefix(currentPath);

  if (locked.prefix === curr.prefix && locked.rest === curr.rest) {
    return true;
  }

  // New chat URL (/app, /u/1/app, /devmode, /gem/<id>) assigned a concrete chat ID after round 1
  if (
    locked.prefix === curr.prefix &&
    isNewChatEntryPath(locked.rest) &&
    (curr.rest.startsWith('/app/') || curr.rest.startsWith('/gem/'))
  ) {
    session.lockedPath = currentPath;
    if (session.verifiedTaskPath) {
      const vt = stripAccountPrefix(session.verifiedTaskPath);
      if (vt.prefix === locked.prefix && isNewChatEntryPath(vt.rest)) {
        session.verifiedTaskPath = currentPath;
      }
    }
    return true;
  }

  return false;
}
