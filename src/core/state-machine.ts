import {
  DEFAULT_SUBAGENT_TEMPLATES,
  GOAL_SCOPED_CONFIG_KEYS,
  type AgentConfig,
  type AgentStatus,
  type GoalSpec,
  type LogEntry,
  type SubagentTemplate,
  type TabModeOverrides,
  type TabSessionState,
  type TimelineKind,
  type TodoItem,
  type TodoProgress,
  type UsageData,
  type WorkflowPreset,
  type WorkflowPresetId,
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
    const cleanLabel = label
      .replace(/\*\*(.+?)\*\*/g, '$1')
      .replace(/`(.+?)`/g, '$1')
      .trim();
    if (!cleanLabel) return null;
    return { item: { text: cleanLabel, done, inProgress }, isCheckbox: true };
  }

  // Unicode status bullets: ✅ ..., ☑ ..., ☐ ..., ⏳ ...
  // `u` flag: 🔄 is a surrogate pair; without it the character class splits the pair and never matches
  const uniMatch = line.match(/^(?:(?:[-*+•◦○]|\d+[.)])\s*)?([✅☑✔☐⬜⏳🔄])\s+(.+)$/u);
  if (uniMatch) {
    const icon = uniMatch[1];
    const done = icon === '✅' || icon === '☑' || icon === '✔';
    const inProgress = icon === '⏳' || icon === '🔄';
    const label = uniMatch[2].trim();
    const cleanLabel = label
      .replace(/\*\*(.+?)\*\*/g, '$1')
      .replace(/`(.+?)`/g, '$1')
      .trim();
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
    cooldownUntil: 0,
    pausedByPathSwitch: false,
    lastAutoAllowed: null,
    lastStallReloadAt: 0,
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
    pendingStallRecovery: false,
    steeringQueue: '',
    pendingApproval: null,
    sessionAllowList: [],
    goalSpec: null,
    extraRounds: 0,
    handoffStage: null,
    handoffSummary: '',
    handoffCount: 0,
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
    timeline: [],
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

const MAX_TIMELINE_EVENTS = 200;
const MAX_TIMELINE_TEXT = 200;

export function pushTimeline(
  session: TabSessionState,
  kind: TimelineKind,
  text: string,
  now = Date.now()
): void {
  if (!Array.isArray(session.timeline)) {
    session.timeline = [];
  }
  const clean = (text || '').replace(/\s+/g, ' ').trim();
  const clipped =
    clean.length > MAX_TIMELINE_TEXT ? `${clean.slice(0, MAX_TIMELINE_TEXT)}…` : clean;
  session.timeline.push({
    ts: now,
    round: session.currentRound || 0,
    kind,
    text: clipped,
  });
  if (session.timeline.length > MAX_TIMELINE_EVENTS) {
    session.timeline.splice(0, session.timeline.length - MAX_TIMELINE_EVENTS);
  }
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

export function checkKeywordMatch(
  text: string,
  rawKeywords: string,
  config: AgentConfig
): string | null {
  if (!text) return null;
  const raw = (rawKeywords || '').trim();
  if (!raw) return null;

  // Strip fenced code blocks and inline backticks so quoting `[GOAL_DONE]` or `[PLAN_READY]` in docs/plans never false-triggers
  const cleanedText = text.replace(/```[\s\S]*?```/g, ' ').replace(/`[^`\n]+`/g, ' ');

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

  for (const kw of parts) {
    if (!kw) continue;
    const escaped = kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const isBracketToken = /^\[[^\]\r\n]+\]$/.test(kw);

    if (isBracketToken) {
      // Protocol tokens like [PLAN_READY] / [GOAL_DONE] / [VERIFIED_DONE] must occupy their own standalone line
      // so mentioning them mid-sentence (e.g. "待全部完成后汇总完整方案并输出 [PLAN_READY] ：") never false-triggers.
      const standaloneLineRe = new RegExp(
        `^\\s*(?:\\*\\*|__)?${escaped}(?:\\*\\*|__)?\\s*$`,
        config.ignoreCase ? 'im' : 'm'
      );
      if (standaloneLineRe.test(cleanedText)) {
        return kw;
      }
      continue;
    }

    // Ignore occurrences wrapped immediately inside quotes (e.g. "[GOAL_DONE]", '...', 「...」, 『...』, “...”)
    const quotedRe = new RegExp(
      `["'“‘「『]\\s*${escaped}\\s*["'”’」』]`,
      config.ignoreCase ? 'gi' : 'g'
    );
    const unquotedText = cleanedText.replace(quotedRe, ' ');
    const haystack = config.ignoreCase ? unquotedText.toLowerCase() : unquotedText;
    const needle = config.ignoreCase ? kw.toLowerCase() : kw;
    if (haystack.includes(needle)) {
      return kw;
    }
  }
  return null;
}

const SUBAGENT_RUNNING_COUNT_ZH_RE = /(\d+)\s*个子智能体正在(?:运行|执行|处理|工作)/;
const SUBAGENT_RUNNING_COUNT_EN_RE =
  /(\d+)\s+sub-?agents?\s+(?:is\s+|are\s+)?(?:running|working|active|executing)/i;
const SUBAGENT_RUNNING_GENERIC_RE =
  /(?:子智能体正在(?:运行|执行|处理|工作)|sub-?agents?\s+(?:is\s+|are\s+)?(?:running|working|executing))/i;
const SUBAGENT_PAUSED_WAIT_RE =
  /(task processing was paused while waiting for sub-?agents|paused while waiting for sub-?agents|waiting for sub-?agents|正在等待子智能体|等待子智能体|子智能体正在运行)/i;

export function detectSubagentWaitFromTurnTexts(latestTurnText: string, prevTurnText = ''): number {
  const clean = (txt: string) => (txt || '').replace(/[\u200B-\u200D\uFEFF]/g, '');

  const parseRunningCount = (txt: string): number => {
    const c = clean(txt);
    if (!c) return 0;
    const zh = c.match(SUBAGENT_RUNNING_COUNT_ZH_RE);
    if (zh) return Math.max(0, Number.parseInt(zh[1], 10) || 0);
    const en = c.match(SUBAGENT_RUNNING_COUNT_EN_RE);
    if (en) return Math.max(0, Number.parseInt(en[1], 10) || 0);
    // Check last 4 non-empty lines for digitless running indicator (avoid matching prose earlier in the turn)
    const tailLines = c
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(-4)
      .join('\n');
    if (SUBAGENT_RUNNING_GENERIC_RE.test(tailLines)) {
      return 1;
    }
    return 0;
  };

  const latestCount = parseRunningCount(latestTurnText);
  if (latestCount > 0) return latestCount;

  const trimmedLatest = clean(latestTurnText).trim();
  if (!trimmedLatest) {
    return parseRunningCount(prevTurnText);
  }
  if (trimmedLatest.length <= 260 && SUBAGENT_PAUSED_WAIT_RE.test(trimmedLatest)) {
    const prevCount = parseRunningCount(prevTurnText);
    return Math.max(1, prevCount);
  }

  return 0;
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
  const mcpList = getNormalizedMcpList(config.mcpMention);
  const mcpGatewayNote =
    mcpList.length > 0
      ? `\n【@MCP 主从网关规范】Gemini Web 子 Agent 会话默认不继承主会话挂载的第三方 @MCP 工具（${mcpList.map((n) => `@${n}`).join('、')}）。涉及本地文件读写与终端命令请由主 Agent 统一作为 I/O 网关批量执行，并将源码上下文/Diff/测试输出内联提供给子 Agent 并行执行独立审计、代码生成或挑刺验收。`
      : '';

  if (mode === 'free') {
    if (phase === 'start') {
      return `【主从并行 · 自主模式】请作为主编排 Agent 运行：将互不冲突的调研、修改或测试拆分为多个子任务，自行设计合适的子 Agent 角色与指令并行派发执行。注意：多个可写子 Agent 必须按文件/目录严格划分写边界，禁止同时修改同一文件；用 \`- [ ] [角色名] 子任务\` 清单持续汇报进度，最后统一汇总收口。${mcpGatewayNote}`;
    }
    return `【主从并行 · 自主模式】可独立处理的调研/修改/测试子任务请继续并行派发子 Agent 执行（确保文件写边界不冲突），并持续更新 \`- [ ] [角色名] 子任务\` 进度清单。${mcpGatewayNote}`;
  }

  if (mode === 'template_pool') {
    const names = allTemplates.map((t) => t.name).join('、');
    if (phase === 'start') {
      const catalog = allTemplates.map(formatTemplateLine).join('\n');
      return (
        [
          '【主从并行 · 模板按需模式】请作为主编排 Agent 运行，按任务需要从以下内置子 Agent 模板池中挑选合适角色并行派发。派发时须将对应模板的权限边界与执行规范完整写入子 Agent 指令，多个可写子 Agent 严禁同时修改同一文件，并用 `- [ ] [角色名] 子任务` 清单汇报进度：',
          catalog,
        ].join('\n') + mcpGatewayNote
      );
    }
    return `【主从并行 · 模板按需】请继续按需从模板池（${names}）中挑选合适子 Agent 并行执行，遵守各自权限边界与规范，并更新 \`- [ ] [角色名] 子任务\` 进度清单。${mcpGatewayNote}`;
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
    return `${ruleText}\n${catalog}${mcpGatewayNote}`;
  }

  return (
    (isRequire
      ? `【主从并行 · 强制指定角色】请确保已为全部指定子 Agent（${names}）派发并完成对应任务，未完成的角色请立即补派或推进，并更新 \`- [ ] [角色名] 子任务\` 进度清单。`
      : `【主从并行 · 仅限指定角色】请继续仅在指定子 Agent（${names}）范围内按需并行派发（禁止调用列表外角色），并更新 \`- [ ] [角色名] 子任务\` 进度清单。`) +
    mcpGatewayNote
  );
}

export function buildContinuePrompt(
  config: AgentConfig,
  nextRound: number,
  includeOrchestrator = true,
  awaitingPlan = false
): string {
  const maxText = config.maxRounds > 0 ? String(config.maxRounds) : '∞';
  const kw = getPrimaryKeyword(config);
  const verifiedKw = (config.verifiedKeyword || '[VERIFIED_DONE]').trim();
  const mcpList = getNormalizedMcpList(config.mcpMention);

  let base: string;
  if (awaitingPlan && config.planFirstMode) {
    const planKw = (config.planPauseKeyword || '[PLAN_READY]').trim() || '[PLAN_READY]';
    base = `请继续完成只读调研（第 ${nextRound}/${maxText} 轮，确认方案前请勿修改代码或执行写入操作），整理出清晰的修改方案、涉及文件与 \`- [ ]\` 待办清单。在所有调研与子 Agent 全部完成并输出完整方案前，严禁在正文、进度汇报或派发说明中提及或拼写 ${planKw}；仅在完整方案全部输出完毕后，于回复最末单独另起一行输出纯文本 ${planKw} 暂停等待人工确认。`;
  } else {
    base = (config.continuePrompt || '')
      .replace(/\{round\}/g, String(nextRound))
      .replace(/\{max\}/g, maxText)
      .replace(/\{keyword\}/g, kw)
      .replace(/\{verified_keyword\}/g, verifiedKw)
      .replace(/\{mcp\}/g, mcpList.map((n) => `@${n}`).join(' '));
  }

  if (includeOrchestrator && config.orchestratorParallelMode) {
    const orch = buildOrchestratorDirective(config, 'continue');
    return orch ? `${base}\n${orch}` : base;
  }
  return base;
}

export function buildStartPrompt(config: AgentConfig): string {
  const initial = (config.initialGoal || '').trim();
  const base = initial || buildContinuePrompt(config, 1, false, config.planFirstMode);
  const directives: string[] = [];

  if (config.planFirstMode && initial) {
    const planKw = (config.planPauseKeyword || '[PLAN_READY]').trim() || '[PLAN_READY]';
    directives.push(
      `【先出计划模式】本轮请先只读调研，不要修改代码或执行写入操作。请给出清晰的修改方案、涉及文件与 \`- [ ]\` 待办清单。在所有调研与子 Agent 全部完成并输出完整方案前，严禁在正文、进度汇报或派发说明中提及或拼写 ${planKw}；仅在完整方案全部输出完毕后，于回复最末单独另起一行输出纯文本 ${planKw} 暂停等待人工确认。`
    );
  } else if (!config.planFirstMode && initial) {
    const doneKw = getPrimaryKeyword(config);
    if (doneKw && !initial.includes(doneKw)) {
      directives.push(
        `【自动续跑协议】请直接推进并完成上述目标，用 \`- [ ]\` 清单持续汇报进度；未完成前严禁在正文或进度汇报中提及 ${doneKw}，只有在所有目标彻底完成并验证无误后，才在回复最末单独另起一行输出纯文本 ${doneKw}。`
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

export type QuotaPoolLabel = '5h' | 'weekly';

const TIER_LABEL_MAP: Record<string, string> = {
  TIER_NEON: 'ULTRA',
  TIER_ULTRA: 'ULTRA',
  TIER2: 'ULTRA',
  TIER_PRO: 'PRO',
  TIER1: 'PRO',
  TIER_PLUS: 'PLUS',
  TIER_HELIUM: 'PLUS',
  TIER_FREE: 'FREE',
};

/** Estimate total credits in a rolling quota pool from remaining credits and usage ratio. */
export function estimatePoolTotalCredits(pool: UsageData['fiveHourly']): number | null {
  if (!pool) return null;
  const rem = pool.remainingCredits;
  const pct = pool.percentageUsed;
  if (typeof rem !== 'number' || !Number.isFinite(rem) || rem <= 0) return null;
  if (typeof pct !== 'number' || !Number.isFinite(pct) || pct < 0 || pct > 0.98) return null;
  return rem / (1 - pct);
}

function classifyCreditsBand(total: number, fiveXCenter: number): '5x' | '20x' | null {
  // Calibrated on real Ultra 5x pools (5h = 12,000, weekly ≈ 241,920); 20x is scaled at 4×.
  if (total >= fiveXCenter * 0.65 && total <= fiveXCenter * 1.65) return '5x';
  const twentyXCenter = fiveXCenter * 4;
  if (total >= twentyXCenter * 0.65 && total <= twentyXCenter * 1.65) return '20x';
  return null;
}

export function inferUltraVariant(usage: UsageData | null | undefined): '5x' | '20x' | null {
  if (!usage) return null;
  const base = TIER_LABEL_MAP[usage.subscriptionTier] || usage.subscriptionTier || '';
  if (base !== 'ULTRA') return null;

  const fiveTotal = estimatePoolTotalCredits(usage.fiveHourly);
  const weekTotal = estimatePoolTotalCredits(usage.weekly);
  const fiveBand = fiveTotal !== null ? classifyCreditsBand(fiveTotal, 12_000) : null;
  const weekBand = weekTotal !== null ? classifyCreditsBand(weekTotal, 241_920) : null;

  if (fiveBand && weekBand) return fiveBand === weekBand ? fiveBand : null;
  return fiveBand || weekBand || null;
}

export function formatUsageTierLabel(usage: UsageData | null | undefined): string {
  const raw = usage?.subscriptionTier || '';
  const base = TIER_LABEL_MAP[raw] || raw || '';
  if (!base) return '';
  if (base === 'ULTRA') {
    const variant = inferUltraVariant(usage);
    if (variant) return `ULTRA ${variant}`;
  }
  return base;
}

export interface QuotaGuardResult {
  exceeded: boolean;
  /** Rounded usage % of the pool that triggered (or the 5h pool when nothing triggered). */
  currentPct: number | null;
  wakeAt: number | null;
  /** Pool that triggered the guard. */
  pool: QuotaPoolLabel | null;
  /** Configured threshold % of the triggering pool. */
  limitPct: number | null;
}

export function describeQuotaPool(pool: QuotaPoolLabel | null): string {
  return pool === 'weekly' ? '周' : '5h';
}

export function checkQuotaGuard(usage: UsageData | null, config: AgentConfig): QuotaGuardResult {
  const none: QuotaGuardResult = {
    exceeded: false,
    currentPct: null,
    wakeAt: null,
    pool: null,
    limitPct: null,
  };
  if (!usage) return none;
  // Ignore stale cache older than 15 minutes
  if (usage.fetchedAt && Date.now() - usage.fetchedAt > 15 * 60_000) return none;

  const pools: { label: QuotaPoolLabel; pool: UsageData['fiveHourly']; limit: number }[] = [
    { label: '5h', pool: usage.fiveHourly, limit: Number(config.quotaGuardPct) || 0 },
    { label: 'weekly', pool: usage.weekly, limit: Number(config.weeklyQuotaGuardPct) || 0 },
  ];

  let fiveHourPct: number | null = null;
  let trigger: QuotaGuardResult | null = null;
  for (const { label, pool, limit } of pools) {
    const pct = pool?.percentageUsed;
    if (typeof pct !== 'number') continue;
    const rounded = Math.round(pct * 100);
    if (label === '5h') fiveHourPct = rounded;
    if (limit <= 0 || pct * 100 < limit) continue;

    let wakeAt: number | null = null;
    if (pool?.windowRefreshesAt) {
      const ts = new Date(pool.windowRefreshesAt).getTime();
      if (Number.isFinite(ts) && ts > Date.now()) {
        // Add 20s buffer after official refresh timestamp
        wakeAt = ts + 20_000;
      }
    }
    const candidate: QuotaGuardResult = {
      exceeded: true,
      currentPct: rounded,
      wakeAt,
      pool: label,
      limitPct: limit,
    };
    // When several pools are exhausted, we can only resume after the LAST one refreshes.
    // An unknown refresh time (null) wins because it means we cannot schedule a wake-up.
    if (
      !trigger ||
      candidate.wakeAt === null ||
      (trigger.wakeAt !== null && candidate.wakeAt > trigger.wakeAt)
    ) {
      trigger = candidate;
    }
  }

  if (trigger) return trigger;
  return { ...none, currentPct: fiveHourPct };
}

// ==================== Workflow presets & manual mode directives ====================

export const WORKFLOW_PRESETS: readonly WorkflowPreset[] = [
  {
    id: 'fast',
    label: '极速直跑',
    desc: '直接执行直到完成，无计划门禁与交叉验收',
    patch: {
      planFirstMode: false,
      orchestratorParallelMode: false,
      verificationGate: false,
      requireHumanReviewOnDone: false,
    },
  },
  {
    id: 'standard',
    label: '标准开发',
    desc: '先出计划确认 → 执行 → 独立交叉验收 → 人工收工',
    patch: {
      planFirstMode: true,
      orchestratorParallelMode: false,
      verificationGate: true,
      requireHumanReviewOnDone: true,
    },
  },
  {
    id: 'parallel',
    label: '并行攻坚',
    desc: '先出计划 → 多智能体并行执行 → 独立交叉验收 → 人工收工',
    patch: {
      planFirstMode: true,
      orchestratorParallelMode: true,
      verificationGate: true,
      requireHumanReviewOnDone: true,
    },
  },
  {
    id: 'unattended',
    label: '无人值守',
    desc: '多智能体并行 → 独立交叉验收 → 自动收工（适合挂机/队列）',
    patch: {
      planFirstMode: false,
      orchestratorParallelMode: true,
      verificationGate: true,
      requireHumanReviewOnDone: false,
    },
  },
];

export function detectWorkflowPreset(
  cfg: Pick<
    AgentConfig,
    'planFirstMode' | 'orchestratorParallelMode' | 'verificationGate' | 'requireHumanReviewOnDone'
  >
): WorkflowPresetId | 'custom' {
  for (const preset of WORKFLOW_PRESETS) {
    const p = preset.patch;
    if (
      Boolean(cfg.planFirstMode) === p.planFirstMode &&
      Boolean(cfg.orchestratorParallelMode) === p.orchestratorParallelMode &&
      Boolean(cfg.verificationGate) === p.verificationGate &&
      Boolean(cfg.requireHumanReviewOnDone) === p.requireHumanReviewOnDone
    ) {
      return preset.id;
    }
  }
  return 'custom';
}

/**
 * Builds mode directives injected on manual (non-Goal) sends in Task Mode when
 * Plan / Orchestrator / Evaluator modes are enabled globally or for the current tab.
 */
export function buildManualModeDirective(
  config: AgentConfig,
  turnCount: number,
  forcePlan = false
): string {
  const parts: string[] = [];
  const isFirstTurn = turnCount === 0;
  // Plan mode on manual (non-Goal) sends is strictly command-triggered via `/plan`
  const applyPlan = Boolean(forcePlan);

  if (applyPlan) {
    parts.push(
      '【计划模式】本轮请先只读调研，不要修改代码或执行写入操作。请给出清晰的修改方案、涉及文件与 `- [ ]` 待办清单，等待我确认后再动手执行。'
    );
  }

  if (config.orchestratorParallelMode) {
    const orch = buildOrchestratorDirective(config, isFirstTurn ? 'start' : 'continue');
    if (orch) parts.push(orch);
  }

  if (config.verificationGate && !applyPlan) {
    parts.push(
      '【独立验收要求】在最终宣告任务完成前，请派发一个独立、干净上下文的只读验收子 Agent，对原始需求、改动内容与实际验证结果做交叉审查，确认无误后再汇报完成。'
    );
  }

  return parts.join('\n\n');
}

// ==================== Goal-scoped & per-tab config ====================

export function resolveEffectiveTabConfig(
  config: AgentConfig,
  tabOverrides?: TabModeOverrides | null
): AgentConfig {
  if (!tabOverrides || Object.keys(tabOverrides).length === 0) return config;
  return { ...config, ...tabOverrides };
}

export function snapshotGoalSpec(config: AgentConfig): GoalSpec {
  const spec = {} as Record<string, unknown>;
  for (const key of GOAL_SCOPED_CONFIG_KEYS) {
    const val = config[key];
    spec[key] = Array.isArray(val)
      ? val.map((v) => (v && typeof v === 'object' ? { ...v } : v))
      : val;
  }
  return spec as unknown as GoalSpec;
}

/**
 * Effective config for a session: live global config overlaid with the Goal-scoped snapshot
 * taken when the Goal started (or per-tab mode overrides when idle), plus any extra rounds
 * granted to this Goal only.
 */
export function resolveSessionConfig(
  config: AgentConfig,
  session: Pick<TabSessionState, 'goalSpec' | 'tabOverrides' | 'extraRounds'> | null | undefined
): AgentConfig {
  if (!session) return config;
  const merged: AgentConfig = session.goalSpec
    ? { ...config, ...session.goalSpec }
    : resolveEffectiveTabConfig(config, session.tabOverrides);
  const extra = Math.max(0, Number(session.extraRounds) || 0);
  if (extra > 0 && merged.maxRounds > 0) {
    return { ...merged, maxRounds: merged.maxRounds + extra };
  }
  return merged;
}

// ==================== Emergency stop ====================

const EMERGENCY_STOPPABLE: ReadonlySet<AgentStatus> = new Set<AgentStatus>([
  'waiting_gen',
  'cooldown',
  'waiting_approval',
  'waiting_quota',
  'pending_plan',
  'pending_review',
  'paused',
]);

/** Whether “stop all” must terminate a session in this status (anything that could still resume). */
export function isEmergencyStoppable(status: AgentStatus): boolean {
  return EMERGENCY_STOPPABLE.has(status);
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
  return rest === '/' || rest === '/app' || rest === '/devmode' || /^\/gem\/[^/]+$/.test(rest);
}

export function isConversationPathCompatible(
  session: TabSessionState,
  currentPath: string
): boolean {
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
