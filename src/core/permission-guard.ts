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
  const fullBody = (rawScanText && rawScanText.length >= summary.length ? rawScanText : summary) || '';
  const combinedFull = `${toolName}\n${fullBody}`.trim();

  // 1. Always check high-risk blacklist first against full untruncated payload —
  //    even in auto_safe or sessionAllowList
  const blacklist = splitPatterns(config.approvalBlacklist);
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

  // 3. Session-level allow list (explicitly approved by user earlier in this session)
  const normTool = toolName.trim().toLowerCase();
  if (normTool && sessionAllowList.some((item) => item.trim().toLowerCase() === normTool)) {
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
