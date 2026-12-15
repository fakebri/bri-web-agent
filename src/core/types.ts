export type AgentStatus =
  | 'idle'
  | 'waiting_gen'
  | 'cooldown'
  | 'waiting_approval'
  | 'waiting_quota'
  | 'pending_review'
  | 'paused'
  | 'completed'
  | 'stopped';

export type ApprovalMode = 'auto_whitelist' | 'auto_safe' | 'manual_all';

export interface AgentConfig {
  taskModeOnly: boolean;
  maxRounds: number; // 0 = unlimited
  stopKeywords: string;
  planPauseKeyword: string; // e.g. [PLAN_READY]
  useRegex: boolean;
  ignoreCase: boolean;
  cooldownSec: number;
  quotaGuardPct: number; // 0 = disabled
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
  stepEveryNRounds: number; // 0 = disabled
  desktopNotify: boolean;

  // Permission Guard
  globalAutoApproval: boolean; // Run approval guard globally even when Goal is not active
  approvalMode: ApprovalMode;
  approvalWhitelist: string; // comma/newline separated keywords or regex
  approvalBlacklist: string; // comma/newline separated high-risk patterns

  // Global Project Docs Auto-Load
  autoLoadProjectDocs: boolean;
  projectDocFiles: string;
  projectDocsScope: 'task_mode' | 'all';

  // Page Performance
  longChatPerfOpt: boolean;

  // Watchdog
  stallTimeoutSec: number; // e.g. 90
  autoRetryOnError: boolean;
  maxAutoRetries: number;
  loopSimilarityThreshold: number; // 0..1, e.g. 0.78
  maxConsecutiveLoops: number; // e.g. 2
}

export interface PendingApproval {
  id: string;
  toolName: string;
  summary: string;
  matchedRule: string;
  riskLevel: 'high' | 'unknown';
  detectedAt: number;
}

export interface LogEntry {
  ts: string;
  level: 'info' | 'warn' | 'error' | 'ok';
  msg: string;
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

export interface TabSessionState {
  tabId: number;
  title: string;
  url: string;
  pathname: string;
  isTaskMode: boolean;
  status: AgentStatus;
  currentRound: number;
  cooldownLeft: number;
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
  steeringQueue: string; // One-shot mid-flight steering prompt for next round
  pendingApproval: PendingApproval | null;
  sessionAllowList: string[]; // Tool names allowed for this session
  quotaWakeAt: number | null; // Epoch ms when quota alarm will wake
  todoProgress: TodoProgress | null;
  contextTokens: number;
  contextTurns: number;
  contextSource: 'network' | 'dom';
  tps: TpsMetrics;
  lastUpdatedAt: number;
  logs: LogEntry[];
}

export interface UsagePool {
  poolType: string;
  percentageUsed: number | null;
  remainingCredits: number | null;
  windowRefreshesAt: string | null;
}

export interface UsageData {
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

export interface ThinkingPref {
  level: number;
  label: string;
  updatedAt: number;
}

export interface DomObservation {
  pathname: string;
  title: string;
  url: string;
  isTaskMode: boolean;
  isGenerating: boolean;
  latestResponseCount: number;
  latestResponseText: string;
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
  } | null;
}

export interface FullSnapshot {
  activeTabId: number | null;
  config: AgentConfig;
  usage: UsageState;
  thinking: ThinkingPref | null;
  availableMcps: string[];
  sessions: Record<number, TabSessionState>;
}

// ==================== Message Protocols ====================

export type ContentToBgMessage =
  | { type: 'CONTENT_HEARTBEAT'; obs: DomObservation }
  | { type: 'CONTENT_THINKING_UPDATE'; pref: ThinkingPref }
  | { type: 'CONTENT_REPORT_WIZ_PREFIX'; prefix: string };

export type BgToContentCommand =
  | { type: 'CMD_GET_OBS' }
  | { type: 'CMD_SWITCH_TASK_MODE' }
  | {
      type: 'CMD_FILL_AND_SEND';
      text: string;
      mcpMention: string;
      autoPickMention: boolean;
    }
  | { type: 'CMD_CLICK_APPROVAL'; decision: 'allow' | 'deny' }
  | { type: 'CMD_CLICK_RETRY' }
  | { type: 'CMD_FETCH_USAGE_FALLBACK'; querySignature: string; prefix?: string }
  | { type: 'CMD_DISCOVER_MCPS' };

export type PanelToBgMessage =
  | { type: 'PANEL_GET_SNAPSHOT' }
  | { type: 'PANEL_UPDATE_CONFIG'; patch: Partial<AgentConfig> }
  | { type: 'PANEL_START_GOAL'; tabId: number }
  | { type: 'PANEL_PAUSE_GOAL'; tabId: number }
  | { type: 'PANEL_RESUME_GOAL'; tabId: number }
  | { type: 'PANEL_STOP_GOAL'; tabId: number; reason?: string }
  | { type: 'PANEL_STOP_ALL' }
  | { type: 'PANEL_SET_STEERING'; tabId: number; text: string }
  | {
      type: 'PANEL_APPROVAL_DECISION';
      tabId: number;
      decision: 'allow_once' | 'allow_session' | 'deny';
      denyFeedback?: string;
    }
  | {
      type: 'PANEL_REVIEW_DECISION';
      tabId: number;
      decision: 'accept' | 'reject';
      feedback?: string;
    }
  | { type: 'PANEL_REFRESH_USAGE' }
  | { type: 'PANEL_SET_USAGE_INTERVAL'; intervalMs: number }
  | { type: 'PANEL_FOCUS_TAB'; tabId: number }
  | { type: 'PANEL_CLEAR_LOGS'; tabId: number }
  | { type: 'PANEL_DISCOVER_MCPS'; tabId?: number }
  | { type: 'PANEL_SET_THINKING'; pref: ThinkingPref | null };

export const DEFAULT_CONFIG: AgentConfig = {
  taskModeOnly: true,
  maxRounds: 8,
  stopKeywords: '[GOAL_DONE]',
  planPauseKeyword: '[PLAN_READY]',
  useRegex: false,
  ignoreCase: true,
  cooldownSec: 4,
  quotaGuardPct: 90,
  autoResumeOnQuotaReset: true,
  mcpMention: '',
  autoPickMention: false,
  initialGoal: '',
  continuePrompt:
    '请继续推进当前目标（第 {round}/{max} 轮）。检查上一步执行结果并继续完成剩余工作；只有在所有目标彻底完成并验证无误后，才在回复末尾输出 {keyword}。',
  reflectionPrompt:
    '【看门狗纠偏】检测到最近几轮输出高度重复或停滞。请先暂停重复尝试：1) 列出导致当前卡点的 3 个根因假设；2) 说明你准备切换的新排查或实现路径；3) 再执行下一步最小验证。',
  verificationGate: true,
  verificationPrompt:
    '【独立子 Agent 交叉验收】请不要自行直接宣告结束。请派发一个独立、干净上下文的只读验收子 Agent（Subagent），仅向其提供原始目标、当前 git diff 与实际构建/测试命令，由它以挑刺评审视角独立核查遗漏、边界 Bug 与报错。若发现任何问题请先修复；确认独立验收全部通过后，贴出关键验证输出，并在末尾输出 {verified_keyword}。',
  verifiedKeyword: '[VERIFIED_DONE]',
  requireHumanReviewOnDone: true,
  planFirstMode: false,
  orchestratorParallelMode: false,
  stepEveryNRounds: 0,
  desktopNotify: true,

  globalAutoApproval: true,
  approvalMode: 'auto_whitelist',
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
    'rm\\s+-rf',
    'rm\\s+-r',
    'del\\s+/[sqf]',
    'rmdir\\s+/s',
    'git\\s+push\\s+.*--force',
    'git\\s+reset\\s+--hard',
    'drop\\s+table',
    'drop\\s+database',
    'truncate\\s+table',
    'format\\s+[a-z]:',
    'shutdown',
    'reboot',
    'sudo\\s+',
    'chmod\\s+777',
    'mkfs',
  ].join('\n'),

  autoLoadProjectDocs: true,
  projectDocFiles: 'AGENTS.md, CLAUDE.md',
  projectDocsScope: 'task_mode',

  longChatPerfOpt: true,

  stallTimeoutSec: 90,
  autoRetryOnError: true,
  maxAutoRetries: 2,
  loopSimilarityThreshold: 0.78,
  maxConsecutiveLoops: 2,
};
