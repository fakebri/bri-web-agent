import {
  AgentConfig,
  DEFAULT_CONFIG,
  DEFAULT_SUBAGENT_TEMPLATES,
  ThinkingPref,
  UsageData,
} from '../core/types';

const KEY_CONFIG = 'gwa_config_v1';
const KEY_USAGE_CACHE = 'gwa_usage_cache_v1';
const KEY_USAGE_SIG = 'gwa_usage_sig_v1';
const KEY_USAGE_INTERVAL = 'gwa_usage_interval_v1';
const KEY_THINKING = 'gwa_thinking_pref_v1';
const KEY_WIZ_PREFIX = 'gwa_wiz_prefix_v1';

export const DEFAULT_QUERY_SIGNATURE = '2/5lDNmBrHIZkSoin7wYb4bP/STTnKMgWgTsrorauoKeg=';

const LEGACY_VERIFICATION_PROMPT =
  '【验收前强验证】请不要直接宣告结束。请运行必要的构建/测试或核对 git diff，贴出关键验证输出，确认无遗漏和报错后，在末尾输出 {verified_keyword}。';

export async function loadConfig(): Promise<AgentConfig> {
  const res = await chrome.storage.local.get(KEY_CONFIG);
  const merged = Object.assign({}, DEFAULT_CONFIG, res[KEY_CONFIG] || {});
  if (merged.verificationPrompt === LEGACY_VERIFICATION_PROMPT) {
    merged.verificationPrompt = DEFAULT_CONFIG.verificationPrompt;
  }
  if (merged.stallTimeoutSec === 90) {
    merged.stallTimeoutSec = DEFAULT_CONFIG.stallTimeoutSec;
  }
  if (!Array.isArray(merged.subagentTemplates) || merged.subagentTemplates.length === 0) {
    merged.subagentTemplates = DEFAULT_SUBAGENT_TEMPLATES.map((t) => ({ ...t }));
  }
  if (!Array.isArray(merged.orchestratorPinnedIds)) {
    merged.orchestratorPinnedIds = [...DEFAULT_CONFIG.orchestratorPinnedIds];
  }
  if (!['free', 'template_pool', 'pinned'].includes(merged.orchestratorMode)) {
    merged.orchestratorMode = 'free';
  }
  if (!['restrict', 'require'].includes(merged.orchestratorPinnedRule)) {
    merged.orchestratorPinnedRule = 'restrict';
  }
  return merged;
}

export async function saveConfig(cfg: AgentConfig): Promise<void> {
  await chrome.storage.local.set({ [KEY_CONFIG]: cfg });
}

export async function loadUsageCache(): Promise<UsageData | null> {
  const res = await chrome.storage.local.get(KEY_USAGE_CACHE);
  return (res[KEY_USAGE_CACHE] as UsageData) || null;
}

export async function saveUsageCache(data: UsageData): Promise<void> {
  await chrome.storage.local.set({ [KEY_USAGE_CACHE]: data });
}

export async function loadUsageSignature(): Promise<string> {
  const res = await chrome.storage.local.get(KEY_USAGE_SIG);
  return (res[KEY_USAGE_SIG] as string) || DEFAULT_QUERY_SIGNATURE;
}

export async function saveUsageSignature(sig: string): Promise<void> {
  await chrome.storage.local.set({ [KEY_USAGE_SIG]: sig });
}

const ALLOWED_INTERVALS = [60_000, 180_000, 300_000, 600_000];

export async function loadUsageIntervalMs(): Promise<number> {
  const res = await chrome.storage.local.get(KEY_USAGE_INTERVAL);
  const val = Number(res[KEY_USAGE_INTERVAL]);
  return ALLOWED_INTERVALS.includes(val) ? val : 180_000;
}

export async function saveUsageIntervalMs(ms: number): Promise<void> {
  await chrome.storage.local.set({ [KEY_USAGE_INTERVAL]: ms });
}

export async function loadThinkingPref(): Promise<ThinkingPref | null> {
  const res = await chrome.storage.local.get(KEY_THINKING);
  const pref = res[KEY_THINKING] as ThinkingPref | undefined;
  return pref && typeof pref.level === 'number' && pref.level > 0 ? pref : null;
}

export async function saveThinkingPref(pref: ThinkingPref | null): Promise<void> {
  if (!pref) {
    await chrome.storage.local.remove(KEY_THINKING);
  } else {
    await chrome.storage.local.set({ [KEY_THINKING]: pref });
  }
}

export async function loadWizPrefix(): Promise<string> {
  const res = await chrome.storage.local.get(KEY_WIZ_PREFIX);
  return typeof res[KEY_WIZ_PREFIX] === 'string' ? res[KEY_WIZ_PREFIX] : '';
}

export async function saveWizPrefix(prefix: string): Promise<void> {
  await chrome.storage.local.set({ [KEY_WIZ_PREFIX]: prefix });
}
