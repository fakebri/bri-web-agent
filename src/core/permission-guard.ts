import { AgentConfig } from './types';

export interface ApprovalEvaluation {
  action: 'allow' | 'ask_user';
  riskLevel: 'safe' | 'high' | 'unknown';
  matchedRule: string;
}

function splitPatterns(raw: string): string[] {
  return (raw || '')
    .split(/[\n,，]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function matchesPattern(haystack: string, pattern: string): boolean {
  try {
    const re = new RegExp(pattern, 'i');
    return re.test(haystack);
  } catch {
    return haystack.toLowerCase().includes(pattern.toLowerCase());
  }
}

export function evaluateToolApproval(
  toolName: string,
  summary: string,
  config: AgentConfig,
  sessionAllowList: string[]
): ApprovalEvaluation {
  const combined = `${toolName}\n${summary}`.trim();

  // 1. Always check high-risk blacklist first — even in auto_safe or sessionAllowList
  const blacklist = splitPatterns(config.approvalBlacklist);
  for (const rule of blacklist) {
    if (matchesPattern(combined, rule)) {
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

  // 3. Session-level allow list (approved by user earlier in this session)
  const normTool = toolName.trim().toLowerCase();
  if (normTool && sessionAllowList.some((item) => item.toLowerCase() === normTool)) {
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

  // 5. Default: auto_whitelist
  const whitelist = splitPatterns(config.approvalWhitelist);
  for (const rule of whitelist) {
    if (matchesPattern(combined, rule)) {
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
