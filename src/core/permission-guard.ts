import type { AgentConfig } from './types';

export interface ApprovalEvaluation {
  action: 'allow' | 'ask_user';
  riskLevel: 'safe' | 'high' | 'unknown';
  matchedRule: string;
}

const MUTATING_TOOL_RE =
  /(?:^|[^a-z0-9])(write_file|write_pdf|write_to_file|edit_block|move_file|delete_file|remove_file|create_directory|set_config_value|kill_process|force_terminate|shutdown|send_message|create_event|delete_event|update_event|apply_sensitive)(?:$|[^a-z0-9])|(?:Write\s+File|Write\/Modify\s+PDF|Edit\s+Block|Move\/Rename\s+File|Create\s+Directory|Set\s+Configuration|Kill\s+Process|Force\s+Terminate)/i;

const SHELL_EXEC_TOOL_RE =
  /(?:^|[^a-z0-9])(start_process|interact_with_process|execute_bash|run_command|run_terminal|run_in_terminal|powershell|bash|cmd|shell|exec_command)(?:$|[^a-z0-9])|(?:Start\s+Terminal\s+Process|Send\s+Input\s+to\s+Process)/i;

const SHELL_CHAIN_OPERATOR_RE =
  /(?:&&|\|\||[;&|<>`]|\$\(|\r?\n\s*(?:rm|del|rmdir|remove-item|git|curl|wget|iwr|iex|powershell|cmd|node|python)\b)/i;

const REGEX_META_RE = /[\\^$.*+?()[\]{}|]/;

function splitPatterns(raw: string): string[] {
  return (raw || '')
    .split(/[\n,，]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

// Regex quantifiers like {1,3} contain commas, so never split such lines on commas.
const REGEX_RANGE_QUANTIFIER_RE = /\{\d*,\d*\}/;

/** Blacklist is one regex per line; comma splitting only applies to lines without {m,n} quantifiers. */
export function splitBlacklistPatterns(raw: string): string[] {
  const out: string[] = [];
  for (const line of (raw || '').split(/\r?\n/)) {
    const clean = line.trim();
    if (!clean) continue;
    if (REGEX_RANGE_QUANTIFIER_RE.test(clean)) {
      out.push(clean);
      continue;
    }
    for (const part of clean.split(/[,，]+/)) {
      const p = part.trim();
      if (p) out.push(p);
    }
  }
  return out;
}

// ==================== Session allow rules ====================

const SHELL_RULE_PREFIX = 'shell:';
const SHELL_RULE_SEP = '::';
const SHELL_RULE_EXACT_MARK = '=';
const EXACT_BODY_MAX = 300;

const SHELL_COMMAND_FIELD_RE =
  /["']?(?:command|cmd|commandline|command_line|script)["']?\s*[:=]\s*(["'`])((?:(?!\1)[^\\]|\\.)+)\1/i;

export function isShellExecTool(toolName: string): boolean {
  return SHELL_EXEC_TOOL_RE.test(toolName || '');
}

/** Best-effort extraction of the shell command from an approval card's text (JSON-like args). */
export function extractShellCommand(body: string): string | null {
  const m = (body || '').match(SHELL_COMMAND_FIELD_RE);
  if (!m) return null;
  const cmd = m[2].replace(/\\(["'\\])/g, '$1').trim();
  return cmd || null;
}

function normalizeCommand(cmd: string): string {
  return cmd.replace(/\s+/g, ' ').trim().toLowerCase();
}

/** Command head = executable + first non-flag sub-command (e.g. "npm test", "git status"). */
export function getCommandHead(cmd: string): string {
  const tokens = normalizeCommand(cmd).split(' ').filter(Boolean);
  if (tokens.length === 0) return '';
  let head = tokens[0];
  const sub = tokens[1];
  if (sub && !sub.startsWith('-') && /^[a-z0-9:_.@/-]+$/i.test(sub)) {
    head += ` ${sub}`;
  }
  return head;
}

function normalizeExactBody(body: string): string {
  return (body || '').replace(/\s+/g, ' ').trim().toLowerCase().slice(0, EXACT_BODY_MAX);
}

/**
 * Build the rule stored when the user picks “allow for this session”.
 * - Non-shell tools: the tool name (same as before).
 * - Shell tools: scoped to the command head (e.g. only `npm test …`), or to the exact card
 *   text when the command cannot be extracted. Never the bare shell tool name, which would
 *   auto-approve every future command.
 */
export function buildSessionAllowRule(
  toolName: string,
  body: string
): { rule: string; label: string } {
  const tool = (toolName || '').trim();
  if (!isShellExecTool(tool)) {
    return { rule: tool, label: tool };
  }
  const toolKey = tool.toLowerCase();
  const cmd = extractShellCommand(body);
  if (cmd && !SHELL_CHAIN_OPERATOR_RE.test(cmd)) {
    const head = getCommandHead(cmd);
    if (head) {
      return {
        rule: `${SHELL_RULE_PREFIX}${toolKey}${SHELL_RULE_SEP}${head}`,
        label: `${tool} → ${head} …`,
      };
    }
  }
  const exact = normalizeExactBody(body);
  return {
    rule: `${SHELL_RULE_PREFIX}${toolKey}${SHELL_RULE_SEP}${SHELL_RULE_EXACT_MARK}${exact}`,
    label: `${tool} → 仅此条命令`,
  };
}

/** Human-readable label for a stored session allow rule. */
export function describeSessionAllowRule(rule: string): string {
  if (!rule.startsWith(SHELL_RULE_PREFIX)) return rule;
  const rest = rule.slice(SHELL_RULE_PREFIX.length);
  const idx = rest.indexOf(SHELL_RULE_SEP);
  if (idx < 0) return rule;
  const tool = rest.slice(0, idx);
  const spec = rest.slice(idx + SHELL_RULE_SEP.length);
  if (spec.startsWith(SHELL_RULE_EXACT_MARK)) {
    const body = spec.slice(1);
    return `${tool} → 仅此条：${body.length > 60 ? `${body.slice(0, 60)}…` : body}`;
  }
  return `${tool} → ${spec} …`;
}

function matchesSessionAllowList(toolName: string, body: string, list: string[]): boolean {
  const normTool = toolName.trim().toLowerCase();
  if (!normTool) return false;

  if (!isShellExecTool(toolName)) {
    return list.some((item) => item.trim().toLowerCase() === normTool);
  }

  // Shell tools: only scoped rules apply; legacy bare tool-name entries are ignored.
  const prefix = `${SHELL_RULE_PREFIX}${normTool}${SHELL_RULE_SEP}`;
  let cmd: string | null | undefined;
  for (const item of list) {
    if (!item.startsWith(prefix)) continue;
    const spec = item.slice(prefix.length);
    if (spec.startsWith(SHELL_RULE_EXACT_MARK)) {
      if (normalizeExactBody(body) === spec.slice(1)) return true;
      continue;
    }
    if (cmd === undefined) cmd = extractShellCommand(body);
    if (!cmd || SHELL_CHAIN_OPERATOR_RE.test(cmd)) continue;
    const norm = normalizeCommand(cmd);
    if (norm === spec || norm.startsWith(`${spec} `)) return true;
  }
  return false;
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchesBlacklistPattern(haystack: string, pattern: string): boolean {
  try {
    const re = new RegExp(pattern, 'i');
    return re.test(haystack);
  } catch {
    return haystack.toLowerCase().includes(pattern.toLowerCase());
  }
}

function matchesIdentifierPrefix(target: string, token: string): boolean {
  const escaped = escapeRegExp(token);
  // Match at start of string or after non-alphanumeric delimiter (e.g. _, :, /, space, -)
  const re = new RegExp(`(?:^|[^a-zA-Z0-9])${escaped}`, 'i');
  return re.test(target);
}

function matchesWhitelistRule(
  toolName: string,
  scanBody: string,
  rule: string,
  isMutatingTool: boolean,
  isShellTool: boolean
): boolean {
  const cleanRule = rule.trim();
  if (!cleanRule) return false;

  const isMultiWordCommand = /\s/.test(cleanRule) && !REGEX_META_RE.test(cleanRule);
  const isExplicitRegex = REGEX_META_RE.test(cleanRule);

  // 1. Explicit file/state mutation tools: NEVER match on argument/path body; only match toolName itself
  if (isMutatingTool) {
    if (isExplicitRegex) {
      try {
        return new RegExp(cleanRule, 'i').test(toolName);
      } catch {
        return false;
      }
    }
    return matchesIdentifierPrefix(toolName, cleanRule);
  }

  // 2. Shell / process execution tools:
  //    - Single-word tool prefixes (e.g. 'read', 'test', 'stat', 'list') only check toolName
  //      so file paths like 'src/test/a.ts' or 'update_state.py' never auto-approve shell commands.
  //    - Multi-word safe command rules (e.g. 'git status', 'git diff') may match command body
  //      only when no shell command chaining operators are present.
  if (isShellTool) {
    if (isMultiWordCommand) {
      if (SHELL_CHAIN_OPERATOR_RE.test(scanBody)) return false;
      const cmdRe = new RegExp(`(?:^|[^a-zA-Z0-9_-])${escapeRegExp(cleanRule)}(?:$|\\s|["'])`, 'i');
      return cmdRe.test(scanBody);
    }
    if (isExplicitRegex) {
      try {
        const re = new RegExp(cleanRule, 'i');
        if (re.test(toolName)) return true;
        if (SHELL_CHAIN_OPERATOR_RE.test(scanBody)) return false;
        return cleanRule.startsWith('^') && re.test(scanBody.trim());
      } catch {
        return false;
      }
    }
    return matchesIdentifierPrefix(toolName, cleanRule);
  }

  // 3. Read-only / general tools:
  //    - Plain single-word tokens match against toolName at identifier boundaries (prevents false
  //      positives on arbitrary unknown tools whose arguments mention 'read' or 'test').
  //    - Multi-word rules or explicit regexes match against toolName or full text.
  if (isExplicitRegex) {
    try {
      return new RegExp(cleanRule, 'i').test(`${toolName}\n${scanBody}`);
    } catch {
      return false;
    }
  }
  if (isMultiWordCommand) {
    return `${toolName}\n${scanBody}`.toLowerCase().includes(cleanRule.toLowerCase());
  }
  return matchesIdentifierPrefix(toolName, cleanRule);
}

export function evaluateToolApproval(
  toolName: string,
  summary: string,
  config: AgentConfig,
  sessionAllowList: string[],
  rawScanText?: string
): ApprovalEvaluation {
  const fullBody =
    (rawScanText && rawScanText.length >= summary.length ? rawScanText : summary) || '';
  const combinedFull = `${toolName}\n${fullBody}`.trim();

  // 0. Full auto-allow mode: user explicitly took the wheel, bypassing blacklist & whitelist
  if (config.approvalMode === 'auto_all') {
    return {
      action: 'allow',
      riskLevel: 'safe',
      matchedRule: '完全自动放行模式',
    };
  }

  // 1. Always check high-risk blacklist first against full untruncated payload —
  //    even in auto_safe or sessionAllowList
  const blacklist = splitBlacklistPatterns(config.approvalBlacklist);
  for (const rule of blacklist) {
    if (matchesBlacklistPattern(combinedFull, rule)) {
      return {
        action: 'ask_user',
        riskLevel: 'high',
        matchedRule: `高危黑名单: ${rule}`,
      };
    }
  }

  // 2. Manual-all mode pauses on everything
  if (config.approvalMode === 'manual_all') {
    return {
      action: 'ask_user',
      riskLevel: 'unknown',
      matchedRule: '当前为全人工审批模式',
    };
  }

  // 3. Session-level allow list (explicitly approved by user earlier in this session).
  //    Shell tools are scoped to a command head / exact command, never the bare tool name.
  if (matchesSessionAllowList(toolName, fullBody, sessionAllowList)) {
    return {
      action: 'allow',
      riskLevel: 'safe',
      matchedRule: `本会话白名单: ${toolName}`,
    };
  }

  // 4. Auto-safe mode approves anything not matching blacklist
  if (config.approvalMode === 'auto_safe') {
    return {
      action: 'allow',
      riskLevel: 'safe',
      matchedRule: '非高危自动放行模式',
    };
  }

  // 5. Default: auto_whitelist with strict tool-category & identifier-boundary checks
  const isMutatingTool = MUTATING_TOOL_RE.test(toolName);
  const isShellTool = SHELL_EXEC_TOOL_RE.test(toolName);

  const whitelist = splitPatterns(config.approvalWhitelist);
  for (const rule of whitelist) {
    if (matchesWhitelistRule(toolName, fullBody, rule, isMutatingTool, isShellTool)) {
      return {
        action: 'allow',
        riskLevel: 'safe',
        matchedRule: `白名单规则: ${rule}`,
      };
    }
  }

  return {
    action: 'ask_user',
    riskLevel: 'unknown',
    matchedRule: '未命中白名单，等待人工确认',
  };
}
