import { DEFAULT_AUTO_REPLY_RULES, type AutoReplyRule } from './types';

function hashShort(text: string): string {
  let h = 2166136261;
  const start = Math.max(0, text.length - 400);
  for (let i = start; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `${text.length}:${(h >>> 0).toString(36)}`;
}

export function sanitizeAutoReplyRules(raw: unknown): AutoReplyRule[] {
  if (!Array.isArray(raw)) {
    return DEFAULT_AUTO_REPLY_RULES.map((r) => ({ ...r }));
  }
  const seen = new Set<string>();
  const out: AutoReplyRule[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!item || typeof item !== 'object') continue;
    const obj = item as Partial<AutoReplyRule>;
    const rawId = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : `rule-${i + 1}`;
    let id = rawId;
    while (seen.has(id)) id = `${rawId}-${out.length + 1}`;
    seen.add(id);
    out.push({
      id,
      enabled: obj.enabled !== false,
      pattern: typeof obj.pattern === 'string' ? obj.pattern : '',
      replyText: typeof obj.replyText === 'string' ? obj.replyText : '',
      useRegex: Boolean(obj.useRegex),
      ignoreCase: obj.ignoreCase !== false,
    });
  }
  return out;
}

export function matchAutoReplyRule(
  responseText: string,
  rules: AutoReplyRule[]
): AutoReplyRule | null {
  if (!responseText || !Array.isArray(rules) || rules.length === 0) return null;
  for (const rule of rules) {
    if (!rule || !rule.enabled) continue;
    const pattern = (rule.pattern || '').trim();
    const replyText = (rule.replyText || '').trim();
    if (!pattern || !replyText) continue;

    if (rule.useRegex) {
      try {
        const re = new RegExp(pattern, rule.ignoreCase !== false ? 'i' : '');
        if (re.test(responseText)) return rule;
      } catch {
        // Ignore invalid user regex so it never breaks the heartbeat loop
      }
    } else if (rule.ignoreCase !== false) {
      if (responseText.toLowerCase().includes(pattern.toLowerCase())) return rule;
    } else if (responseText.includes(pattern)) {
      return rule;
    }
  }
  return null;
}

export function buildAutoReplyKey(
  pathname: string,
  responseCount: number,
  responseText: string,
  ruleId: string
): string {
  return `${pathname}::${responseCount}::${ruleId}::${hashShort(responseText)}`;
}

export interface IdleAutoReplyObservation {
  pathname: string;
  responseCount: number;
  responseText: string;
  isGenerating: boolean;
  hasApproval: boolean;
}

interface TabIdleState {
  pathname: string;
  lastCount: number;
  lastText: string;
  lastChangedAt: number;
  sawActivity: boolean;
  repliedKeys: Set<string>;
}

const MAX_REPLIED_KEYS_PER_TAB = 50;

export interface IdleAutoReplyMatch {
  rule: AutoReplyRule;
  key: string;
}

export function createIdleAutoReplyTracker() {
  const states = new Map<number, TabIdleState>();

  function observe(
    tabId: number,
    obs: IdleAutoReplyObservation,
    rules: AutoReplyRule[],
    cooldownMs: number,
    now = Date.now()
  ): IdleAutoReplyMatch | null {
    const prev = states.get(tabId);
    if (!prev || prev.pathname !== obs.pathname) {
      // First observation on this tab/chat: record baseline so historical messages never trigger.
      states.set(tabId, {
        pathname: obs.pathname,
        lastCount: obs.responseCount,
        lastText: obs.responseText,
        lastChangedAt: now,
        sawActivity: obs.isGenerating,
        repliedKeys: new Set(),
      });
      return null;
    }

    if (obs.isGenerating) {
      prev.sawActivity = true;
      prev.lastCount = obs.responseCount;
      prev.lastText = obs.responseText;
      prev.lastChangedAt = now;
      return null;
    }

    if (obs.responseCount !== prev.lastCount || obs.responseText !== prev.lastText) {
      prev.sawActivity = true;
      prev.lastCount = obs.responseCount;
      prev.lastText = obs.responseText;
      prev.lastChangedAt = now;
      return null;
    }

    if (obs.hasApproval || !prev.sawActivity || !obs.responseText.trim()) {
      return null;
    }

    if (now - prev.lastChangedAt < Math.max(500, cooldownMs)) {
      return null;
    }

    const rule = matchAutoReplyRule(obs.responseText, rules);
    if (!rule) return null;

    const key = buildAutoReplyKey(obs.pathname, obs.responseCount, obs.responseText, rule.id);
    if (prev.repliedKeys.has(key)) return null;

    return { rule, key };
  }

  function markReplied(tabId: number, key: string) {
    const st = states.get(tabId);
    if (!st) return;
    st.repliedKeys.add(key);
    if (st.repliedKeys.size > MAX_REPLIED_KEYS_PER_TAB) {
      const oldest = st.repliedKeys.values().next().value;
      if (oldest !== undefined) st.repliedKeys.delete(oldest);
    }
    st.sawActivity = false;
  }

  function clearTab(tabId: number) {
    states.delete(tabId);
  }

  return { observe, markReplied, clearTab };
}
