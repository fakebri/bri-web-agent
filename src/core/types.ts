export type AgentStatus =
  | 'idle'
  | 'waiting_gen'
  | 'cooldown'
  | 'waiting_approval'
  | 'waiting_quota'
  | 'pending_plan'
  | 'pending_review'
  | 'paused'
  | 'completed'
  | 'stopped';

export type ApprovalMode = 'auto_whitelist' | 'auto_safe' | 'auto_all' | 'manual_all';

export type ApprovalClickAction = 'allow_once' | 'allow_session' | 'always_allow';

export type OrchestratorMode = 'free' | 'template_pool' | 'pinned';

export type PinnedAgentRule = 'restrict' | 'require';

export type SubagentAccess = 'readonly' | 'readwrite';

export interface SubagentTemplate {
  id: string;
  name: string;
  role: string;
  access: SubagentAccess;
  whenToUse: string;
  promptSpec: string;
  builtin?: boolean;
}

export const DEFAULT_SUBAGENT_TEMPLATES: SubagentTemplate[] = [
  {
    id: 'researcher',
    name: '调研员',
    role: 'Codebase Researcher',
    access: 'readonly',
    whenToUse: '只读检索代码结构、依赖关系、调用链、配置或文档',
    promptSpec:
      '只读模式，严禁修改任何文件或执行写入命令。定位关键文件路径、符号定义与调用链，输出带精确路径与行号的简洁结论及潜在风险。',
    builtin: true,
  },
  {
    id: 'coder',
    name: '实现工程师',
    role: 'Feature Coder',
    access: 'readwrite',
    whenToUse: '按明确方案编写、修改或重构具体模块的代码',
    promptSpec:
      '仅修改主 Agent 明确分配的文件或模块边界，严禁越界改动其他子 Agent 负责的文件。保持改动最小、类型完整，完成后简述改动文件与自查结果。',
    builtin: true,
  },
  {
    id: 'tester',
    name: '测试验证员',
    role: 'Test Runner',
    access: 'readonly',
    whenToUse: '运行构建、typecheck、lint 或单元测试验证改动效果',
    promptSpec:
      '只运行验证或测试命令并如实贴出关键输出与失败根因，严禁擅自修改业务源码。若发现报错，给出精确文件位置与复现命令。',
    builtin: true,
  },
  {
    id: 'reviewer',
    name: '代码审查员',
    role: 'Code Reviewer',
    access: 'readonly',
    whenToUse: '独立核查边界条件、并发/状态 Bug、回归风险与需求遗漏',
    promptSpec:
      '只读挑刺评审视角，重点检查边界条件、类型安全、回归风险与需求遗漏。逐条列出问题级别、文件位置及修复建议，不直接改代码。',
    builtin: true,
  },
];

export interface Skill {
  id: string;
  name: string;
  description: string;
  instructions: string;
  builtin?: boolean;
  aliases?: string[];
  sourceUrl?: string;
}

export interface SkillSnapshot {
  id: string;
  name: string;
  instructions: string;
}

export interface AutoReplyRule {
  id: string;
  enabled: boolean;
  pattern: string;
  replyText: string;
  useRegex?: boolean;
  ignoreCase?: boolean;
}

export const DEFAULT_AUTO_REPLY_RULES: AutoReplyRule[] = [
  {
    id: 'subagent-quota',
    enabled: true,
    pattern: 'REQUESTING_SUBAGENT_QUOTA',
    replyText: '继续执行，批准子代理配额请求。',
    useRegex: false,
    ignoreCase: true,
  },
];

export interface AgentConfig {
  configSchemaVersion?: number;
  taskModeOnly: boolean;
  maxRounds: number; // 0 = unlimited
  stopKeywords: string;
  planPauseKeyword: string; // e.g. [PLAN_READY]
  useRegex: boolean;
  ignoreCase: boolean;
  cooldownSec: number;
  quotaGuardPct: number; // 0 = disabled
  weeklyQuotaGuardPct: number; // 0 = disabled
  autoResumeOnQuotaReset: boolean;
  mcpMention: string;
  autoPickMention: boolean;
  initialGoal: string;
  continuePrompt: string;
  reflectionPrompt: string;
  verificationGate: boolean;
  verificationPrompt: string;
  verifiedKeyword: string;
  requireHumanReviewOnDone: boolean;
  planFirstMode: boolean;
  orchestratorParallelMode: boolean;
  waitForSubagents: boolean;
  orchestratorMode: OrchestratorMode;
  orchestratorPinnedRule: PinnedAgentRule;
  orchestratorPinnedIds: string[];
  subagentTemplates: SubagentTemplate[];
  customSkills: Skill[];
  enabledSkillIds: string[];
  hideSkillNames: boolean;
  stepEveryNRounds: number; // 0 = disabled
  desktopNotify: boolean;

  // Permission Guard
  globalAutoApproval: boolean; // Run approval guard globally even when Goal is not active
  approvalMode: ApprovalMode;
  approvalClickAction: ApprovalClickAction; // Which Gemini button auto-approval prefers to click
  approvalWhitelist: string; // comma/newline separated keywords or regex
  approvalBlacklist: string; // comma/newline separated high-risk patterns

  // Global Project Context & Docs Auto-Load
  autoLoadProjectDocs: boolean;
  projectPath: string;
  projectDocFiles: string;
  projectDocsScope: 'task_mode' | 'all';

  // Page Performance
  longChatPerfOpt: boolean;
  floatingTodoPill: boolean;

  // Watchdog
  stallTimeoutSec: number; // e.g. 90
  autoReloadOnStall: boolean; // Auto reload frozen/thinking-stuck tab when stall timeout hits
  autoRetryOnError: boolean;
  maxAutoRetries: number;
  loopSimilarityThreshold: number; // 0..1, e.g. 0.78
  maxConsecutiveLoops: number; // e.g. 2

  // Context Handoff (auto-summarize and continue in a new chat when context grows large)
  contextHandoffEnabled: boolean;
  contextHandoffTokens: number;
  handoffKeyword: string;

  // Keyword Auto-Reply (runs globally in both normal chat and active Goal)
  autoReplyEnabled: boolean;
  autoReplyRules: AutoReplyRule[];
  autoReplyCooldownSec: number;
}

/**
 * Config keys that are frozen into a session when its Goal starts, so editing the global
 * config for another tab never changes the behaviour of an already running Goal.
 * Everything else (approval policy, quota guard, watchdog, notifications…) stays live/global.
 */
export const GOAL_SCOPED_CONFIG_KEYS = [
  'taskModeOnly',
  'maxRounds',
  'stopKeywords',
  'planPauseKeyword',
  'useRegex',
  'ignoreCase',
  'cooldownSec',
  'mcpMention',
  'autoPickMention',
  'initialGoal',
  'continuePrompt',
  'reflectionPrompt',
  'verificationGate',
  'verificationPrompt',
  'verifiedKeyword',
  'requireHumanReviewOnDone',
  'planFirstMode',
  'orchestratorParallelMode',
  'orchestratorMode',
  'orchestratorPinnedRule',
  'orchestratorPinnedIds',
  'subagentTemplates',
  'stepEveryNRounds',
  'loopSimilarityThreshold',
  'maxConsecutiveLoops',
  'contextHandoffEnabled',
  'contextHandoffTokens',
  'handoffKeyword',
] as const satisfies readonly (keyof AgentConfig)[];

export type GoalSpec = Pick<AgentConfig, (typeof GOAL_SCOPED_CONFIG_KEYS)[number]>;

/**
 * Mode & workflow strategy keys that can be overridden per Gemini tab independently
 * of global defaults (Plan / Orchestrator / Evaluator + Human Review).
 */
export const TAB_MODE_OVERRIDE_KEYS = [
  'planFirstMode',
  'orchestratorParallelMode',
  'orchestratorMode',
  'orchestratorPinnedRule',
  'orchestratorPinnedIds',
  'verificationGate',
  'requireHumanReviewOnDone',
  'enabledSkillIds',
] as const satisfies readonly (keyof AgentConfig)[];

export type TabModeOverrideKey = (typeof TAB_MODE_OVERRIDE_KEYS)[number];
export type TabModeOverrides = Partial<Pick<AgentConfig, TabModeOverrideKey>>;

export type WorkflowPresetId = 'fast' | 'standard' | 'parallel' | 'unattended';

export interface WorkflowPreset {
  id: WorkflowPresetId;
  label: string;
  desc: string;
  patch: Pick<
    AgentConfig,
    'planFirstMode' | 'orchestratorParallelMode' | 'verificationGate' | 'requireHumanReviewOnDone'
  >;
}

export interface PendingApproval {
  id: string;
  toolName: string;
  summary: string;
  rawText?: string;
  matchedRule: string;
  riskLevel: 'high' | 'unknown';
  detectedAt: number;
}

export interface LogEntry {
  ts: string;
  level: 'info' | 'warn' | 'error' | 'ok';
  msg: string;
}

export type TimelineKind = 'send' | 'settle' | 'stop' | 'approval' | 'watchdog' | 'handoff';

export interface TimelineEvent {
  ts: number;
  round: number;
  kind: TimelineKind;
  text: string;
}

export interface TodoItem {
  text: string;
  done: boolean;
  inProgress?: boolean;
}

export interface TodoProgress {
  done: number;
  total: number;
  items: TodoItem[];
}

export interface TpsMetrics {
  current: number;
  max: number;
  min: number;
  avg: number;
  samples: number[];
  active: boolean;
  updatedAt: number;
}

export interface PendingSend {
  kind: 'start' | 'steering' | 'continue' | 'verification' | 'handoff_request' | 'handoff_resume';
  text: string;
  label: string;
  // Once dispatched, absence of an acknowledgement must never trigger an automatic resend.
  dispatched?: boolean;
  /** Length of the appended Skill instruction suffix (including leading `\n\n`), if any. */
  skillSuffixLen?: number;
}

export interface TabSessionState {
  entryQueryId?: string;
  runId?: string;
  decisionId?: string;
  pendingSend?: PendingSend;
  queueItemId?: string;
  reportSpec?: GoalSpec;
  reportUrl?: string;
  reportTitle?: string;
  reportContext?: Pick<
    TabSessionState,
    'contextTokens' | 'contextTurns' | 'contextSource' | 'todoProgress'
  >;
  startPending?: boolean;
  verificationRequested?: boolean;
  resumeStatus?: 'waiting_gen' | 'cooldown' | 'waiting_approval';
  tabId: number;
  title: string;
  url: string;
  pathname: string;
  isTaskMode: boolean;
  status: AgentStatus;
  currentRound: number;
  cooldownLeft: number; // Display only (seconds, rounded up); source of truth is cooldownUntil
  cooldownUntil?: number; // Epoch ms when the cooldown ends (0 = none)
  pausedByPathSwitch?: boolean; // Paused because user switched to another chat; auto-resume on return
  lastAutoAllowed?: { id: string; at: number } | null; // Debounce re-clicking the same approval card
  lastStallReloadAt?: number; // Epoch ms of last watchdog tab reload
  stopReason: string;
  lockedPath: string | null;
  verifiedTaskPath: string | null;
  sawGeneratingInTurn: boolean;
  turnStartedAt: number;
  lastModelText: string;
  lastModelChangeAt: number;
  preSendModelSnapshot: string;
  consecutiveFailures: number;
  consecutiveRetries: number;
  consecutiveLoopHits: number;
  recentResponses: string[];
  verificationTriggered: boolean;
  planApproved: boolean;
  pendingStallRecovery?: boolean;
  steeringQueue: string; // One-shot mid-flight steering prompt for next round
  pendingApproval: PendingApproval | null;
  sessionAllowPath?: string;
  sessionAllowList: string[]; // Session allow rules (tool name, or shell:<tool>::<command> for shell tools)
  tabOverrides?: TabModeOverrides; // Per-tab mode overrides (Plan / Orchestrator / Evaluator)
  goalSpec?: GoalSpec | null; // Goal-scoped config frozen at Goal start
  skillSnapshot?: SkillSnapshot[]; // Frozen Skill contents for an active Goal
  skillsDelivered?: boolean; // Whether skillSnapshot has been attached to a sent turn in current chat
  extraRounds?: number; // Extra rounds granted to this Goal (e.g. after review rejection)
  handoffStage?: 'requested' | 'navigating' | null;
  handoffSummary?: string;
  handoffCount?: number;
  quotaWakeAt: number | null; // Epoch ms when quota alarm will wake
  runningSubagentsCount: number;
  todoProgress: TodoProgress | null;
  contextTokens: number;
  contextTurns: number;
  contextSource: 'network' | 'dom';
  tps: TpsMetrics;
  lastUpdatedAt: number;
  logs: LogEntry[];
  timeline?: TimelineEvent[];
}

export interface UsagePool {
  poolType: string;
  percentageUsed: number | null;
  remainingCredits: number | null;
  windowRefreshesAt: string | null;
}

export interface UsageData {
  accountPath?: string;
  subscriptionTier: string;
  useOverageAiCredits: boolean;
  fiveHourly: UsagePool | null;
  weekly: UsagePool | null;
  fetchedAt: number;
}

export interface UsageState {
  loading: boolean;
  error: string | null;
  data: UsageData | null;
  intervalMs: number;
}

export interface UpdateState {
  currentVersion: string;
  latestVersion: string | null;
  hasUpdate: boolean;
  releaseUrl: string;
  releaseName: string | null;
  publishedAt: string | null;
  checkedAt: number | null;
  checking: boolean;
  error: string | null;
  dismissedVersion: string | null;
}

export interface ThinkingPref {
  level: number;
  label: string;
  updatedAt: number;
}

export interface ModelOption {
  id: string;
  label: string;
  desc?: string;
}

export interface ModelLockPref {
  chatModelId: string | null;
  taskModelId: string | null;
  chatModelLabel?: string;
  taskModelLabel?: string;
  updatedAt: number;
}

export interface DomObservation {
  latestQueryId?: string;
  pathname: string;
  title: string;
  url: string;
  isTaskMode: boolean;
  isGenerating: boolean;
  runningSubagentsCount: number;
  latestResponseCount: number;
  latestResponseText: string;
  latestSignalText?: string;
  /** Heartbeat optimisation: text omitted because it is identical to the previous heartbeat. */
  textUnchanged?: boolean;
  contextTokens: number;
  contextTurns: number;
  contextSource: 'network' | 'dom';
  tps: TpsMetrics;
  errorBannerText: string | null;
  hasRetryButton: boolean;
  approvalPrompt: {
    id: string;
    toolName: string;
    summary: string;
    rawText?: string;
  } | null;
}

export interface QueuedGoal {
  needsReview?: boolean;
  id: string;
  text: string;
  createdAt: number;
}

export interface FullSnapshot {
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
  sessions: Record<number, TabSessionState>;
}

// ==================== Message Protocols ====================

export type ContentToBgMessage =
  | { type: 'CONTENT_HEARTBEAT'; obs: DomObservation }
  | { type: 'CONTENT_THINKING_UPDATE'; pref: ThinkingPref }
  | { type: 'CONTENT_MODEL_LOCK_UPDATE'; pref: ModelLockPref | null }
  | { type: 'CONTENT_MODEL_CATALOG_UPDATE'; models: ModelOption[] }
  | { type: 'CONTENT_REPORT_WIZ_PREFIX'; prefix: string }
  | {
      type: 'CONTENT_START_GOAL_COMMAND';
      pathname: string;
      goalText: string;
      modeOverrides?: TabModeOverrides;
      skillIds?: string[];
    };

export type BgToContentCommand =
  | { type: 'CMD_GET_OBS' }
  | { type: 'CMD_SWITCH_TASK_MODE'; pathname: string }
  | {
      type: 'CMD_FILL_AND_SEND';
      pathname: string;
      operationId: string;
      taskOnly: boolean;
      text: string;
      mcpMention: string;
      autoPickMention: boolean;
    }
  | { type: 'CMD_CANCEL_SEND'; operationId: string }
  | {
      type: 'CMD_CLICK_APPROVAL';
      decision: 'allow' | 'deny';
      allowAction?: ApprovalClickAction;
      promptId: string;
      pathname: string;
    }
  | { type: 'CMD_CLICK_RETRY'; pathname: string }
  | { type: 'CMD_DISCOVER_MCPS' }
  | { type: 'CMD_DISCOVER_MODELS' }
  | { type: 'CMD_HEALTH_CHECK' }
  | { type: 'CMD_NEW_CHAT'; pathname: string }
  | { type: 'CMD_SYNC_TAB_STATE'; overrides: TabModeOverrides; goalActive: boolean };

export type PanelToBgMessage =
  | { type: 'PANEL_GET_SNAPSHOT' }
  | { type: 'PANEL_UPDATE_CONFIG'; patch: Partial<AgentConfig> }
  | { type: 'PANEL_UPDATE_TAB_OVERRIDES'; tabId: number; patch: TabModeOverrides }
  | { type: 'PANEL_RESET_TAB_OVERRIDES'; tabId: number }
  | { type: 'PANEL_START_GOAL'; tabId: number; pathname: string }
  | { type: 'PANEL_PAUSE_GOAL'; tabId: number }
  | { type: 'PANEL_RESUME_GOAL'; tabId: number; retryUnconfirmed?: boolean; extend?: boolean }
  | { type: 'PANEL_STOP_GOAL'; tabId: number; reason?: string }
  | { type: 'PANEL_STOP_ALL' }
  | { type: 'PANEL_SET_STEERING'; tabId: number; text: string }
  | {
      type: 'PANEL_APPROVAL_DECISION';
      promptId: string;
      tabId: number;
      decision: 'allow_once' | 'allow_session' | 'deny';
      denyFeedback?: string;
    }
  | {
      type: 'PANEL_PLAN_DECISION';
      decisionId: string;
      tabId: number;
      decision: 'approve' | 'revise';
      feedback?: string;
    }
  | {
      type: 'PANEL_REVIEW_DECISION';
      decisionId: string;
      tabId: number;
      decision: 'accept' | 'reject';
      feedback?: string;
    }
  | { type: 'PANEL_REFRESH_USAGE' }
  | { type: 'PANEL_SET_USAGE_INTERVAL'; intervalMs: number }
  | { type: 'PANEL_CHECK_UPDATE' }
  | { type: 'PANEL_DISMISS_UPDATE'; version?: string }
  | { type: 'PANEL_FOCUS_TAB'; tabId: number }
  | { type: 'PANEL_CLEAR_LOGS'; tabId: number }
  | { type: 'PANEL_REVOKE_SESSION_ALLOW'; tabId: number; rule: string }
  | { type: 'PANEL_DISCOVER_MCPS'; tabId?: number }
  | { type: 'PANEL_DISCOVER_MODELS'; tabId?: number }
  | { type: 'PANEL_SET_THINKING'; pref: ThinkingPref | null }
  | { type: 'PANEL_SET_MODEL_LOCK'; pref: ModelLockPref | null }
  | { type: 'PANEL_HEALTH_CHECK'; tabId: number }
  | { type: 'PANEL_QUEUE_ADD'; text: string }
  | { type: 'PANEL_QUEUE_REMOVE'; id: string }
  | { type: 'PANEL_QUEUE_MOVE'; id: string; dir: -1 | 1 }
  | { type: 'PANEL_QUEUE_SET_AUTORUN'; enabled: boolean }
  | {
      type: 'PANEL_QUEUE_START_NEXT';
      tabId: number;
      pathname: string;
      itemId: string;
      retryUnconfirmed?: boolean;
    };

// ==================== Health check ====================

export type HealthLevel = 'ok' | 'warn' | 'fail';

export interface HealthCheckItem {
  id: string;
  label: string;
  level: HealthLevel;
  detail: string;
}

export interface HealthReport {
  checkedAt: number;
  url: string;
  items: HealthCheckItem[];
}

export const DEFAULT_CONFIG: AgentConfig = {
  configSchemaVersion: 3,
  taskModeOnly: false,
  maxRounds: 8,
  stopKeywords: '[GOAL_DONE]',
  planPauseKeyword: '[PLAN_READY]',
  useRegex: false,
  ignoreCase: true,
  cooldownSec: 4,
  quotaGuardPct: 90,
  weeklyQuotaGuardPct: 98,
  autoResumeOnQuotaReset: true,
  mcpMention: '',
  autoPickMention: false,
  initialGoal: '',
  continuePrompt:
    '请继续推进当前目标（第 {round}/{max} 轮）。检查上一步执行结果并继续完成剩余工作；只有在所有目标彻底完成并验证无误后，才在回复末尾输出 {keyword}。',
  reflectionPrompt:
    '【看门狗纠偏】检测到最近几轮输出高度重复或停滞。请先暂停重复尝试：1) 列出导致当前卡点的 3 个根因假设；2) 说明你准备切换的新排查或实现路径；3) 再执行下一步最小验证。',
  verificationGate: false,
  verificationPrompt:
    '【独立子 Agent 交叉验收】请不要自行直接宣告结束。请派发一个独立、干净上下文的只读验收子 Agent（Subagent），仅向其提供原始目标、当前 git diff 与实际构建/测试命令，由它以挑刺评审视角独立核查遗漏、边界 Bug 与报错。若发现任何问题请先修复；确认独立验收全部通过后，贴出关键验证输出，并在末尾输出 {verified_keyword}。',
  verifiedKeyword: '[VERIFIED_DONE]',
  requireHumanReviewOnDone: true,
  planFirstMode: false,
  orchestratorParallelMode: false,
  waitForSubagents: false,
  orchestratorMode: 'free',
  orchestratorPinnedRule: 'restrict',
  orchestratorPinnedIds: ['researcher', 'coder', 'tester'],
  subagentTemplates: DEFAULT_SUBAGENT_TEMPLATES.map((t) => ({ ...t })),
  customSkills: [],
  enabledSkillIds: [],
  hideSkillNames: false,
  stepEveryNRounds: 0,
  desktopNotify: true,

  globalAutoApproval: true,
  approvalMode: 'auto_safe',
  approvalClickAction: 'allow_session',
  approvalWhitelist: [
    'read',
    'list',
    'get_',
    'search',
    'find',
    'grep',
    'stat',
    'git status',
    'git diff',
    'git log',
    'test',
    'lint',
    'typecheck',
  ].join(', '),
  approvalBlacklist: [
    'rm\\s+-[a-z]*r[a-z]*f',
    'rm\\s+-r\\b',
    '\\brm\\b[^\\n|;&]*\\s-(?:-recursive\\b|[a-z]*r)',
    '\\bfind\\b[^\\n|;&]*\\s-delete\\b',
    '\\bfind\\b[^\\n]*-exec\\s+rm\\b',
    'shutil\\.rmtree',
    '\\brimraf\\b',
    '\\bdd\\b[^\\n]*\\bof=/dev/',
    '(?:curl|wget)\\b[^\\n]*\\|\\s*(?:sudo\\s+)?(?:ba|z)?sh\\b',
    '\\|\\s*iex\\b',
    'del\\s+/[sqf]',
    'rmdir\\s+/s',
    'remove-item\\b.*-(recurse|force)',
    '\\b(ri|rd|erase)\\s+.*-(recurse|force)',
    'clear-content\\b',
    'stop-computer\\b',
    'restart-computer\\b',
    'invoke-expression\\b',
    '\\biex\\s+',
    'reg\\s+delete\\b',
    'diskpart\\b',
    'git\\s+push\\s+.*(--force|-f\\b)',
    'git\\s+push\\b[^\\n]*\\s\\+\\S',
    'git\\s+reset\\s+--hard',
    'git\\s+clean\\s+-[a-z]*f',
    'git\\s+(checkout|restore)\\s+(--\\s*)?\\.',
    'drop\\s+table',
    'drop\\s+database',
    'truncate\\s+table',
    'format\\s+[a-z]:',
    '\\bshutdown\\b',
    '\\breboot\\b',
    'sudo\\s+',
    'chmod\\s+777',
    '\\bmkfs\\b',
  ].join('\n'),

  autoLoadProjectDocs: false,
  projectPath: '',
  projectDocFiles: 'AGENTS.md, CLAUDE.md',
  projectDocsScope: 'task_mode',

  longChatPerfOpt: true,
  floatingTodoPill: true,

  stallTimeoutSec: 300,
  autoReloadOnStall: true,
  autoRetryOnError: true,
  maxAutoRetries: 2,
  loopSimilarityThreshold: 0.78,
  maxConsecutiveLoops: 2,

  contextHandoffEnabled: false,
  contextHandoffTokens: 600_000,
  handoffKeyword: '[HANDOFF_READY]',

  autoReplyEnabled: false,
  autoReplyRules: DEFAULT_AUTO_REPLY_RULES.map((r) => ({ ...r })),
  autoReplyCooldownSec: 2,
};
