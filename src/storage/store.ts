import {
  AgentConfig,
  DEFAULT_CONFIG,
  DEFAULT_SUBAGENT_TEMPLATES,
  TabSessionState,
  ThinkingPref,
  UsageData,
} from '../core/types';

const KEY_CONFIG = 'gwa_config_v1';
const KEY_USAGE_CACHE = 'gwa_usage_cache_v1';
const KEY_USAGE_SIG = 'gwa_usage_sig_v1';
const KEY_USAGE_INTERVAL = 'gwa_usage_interval_v1';
const KEY_THINKING = 'gwa_thinking_pref_v1';
const KEY_WIZ_PREFIX = 'gwa_wiz_prefix_v1';
const KEY_RUNTIME_SESSIONS = 'gwa_runtime_sessions_v1';
const KEY_AVAILABLE_MCPS = 'gwa_available_mcps_v1';

export const CURRENT_CONFIG_SCHEMA_VERSION = 2;
export const DEFAULT_QUERY_SIGNATURE = '2/5lDNmBrHIZkSoin7wYb4bP/STTnKMgWgTsrorauoKeg=';

const LEGACY_VERIFICATION_PROMPT =
  '【验收前强验证】请不要直接宣告结束。请运行必要的构建/测试或核对 git diff，贴出关键验证输出，确认无遗漏和报错后，在末尾输出 {verified_keyword}。';

function getSessionArea(): chrome.storage.StorageArea {
  return chrome.storage?.session ?? chrome.storage.local;
}

export async function loadConfig(): Promise<AgentConfig> {
  const res = await chrome.storage.local.get(KEY_CONFIG);
  const raw = (res[KEY_CONFIG] || {}) as Partial<AgentConfig>;
  const prevSchema = Number(raw.configSchemaVersion) || 1;
  const merged = Object.assign({}, DEFAULT_CONFIG, raw);
  let migrated = false;

  // Run legacy v1 -> v2 defaults upgrade strictly once so users can freely save 90s later
  if (prevSchema < CURRENT_CONFIG_SCHEMA_VERSION) {
    if (merged.verificationPrompt === LEGACY_VERIFICATION_PROMPT) {
      merged.verificationPrompt = DEFAULT_CONFIG.verificationPrompt;
    }
    if (raw.stallTimeoutSec === 90) {
      merged.stallTimeoutSec = DEFAULT_CONFIG.stallTimeoutSec;
    }
    // Upgrade legacy blacklist with Windows PowerShell & destructive Git patterns if untouched
    if (
      typeof raw.approvalBlacklist === 'string' &&
      !raw.approvalBlacklist.includes('remove-item')
    ) {
      const existingLines = raw.approvalBlacklist
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      const seen = new Set(existingLines.map((s) => s.toLowerCase()));
      for (const line of DEFAULT_CONFIG.approvalBlacklist.split(/\r?\n/)) {
        const clean = line.trim();
        if (clean && !seen.has(clean.toLowerCase())) {
          existingLines.push(clean);
          seen.add(clean.toLowerCase());
        }
      }
      merged.approvalBlacklist = existingLines.join('\n');
    }
    merged.configSchemaVersion = CURRENT_CONFIG_SCHEMA_VERSION;
    migrated = true;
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

  if (migrated) {
    try {
      await chrome.storage.local.set({ [KEY_CONFIG]: merged });
    } catch {}
  }
  return merged;
}

export async function saveConfig(cfg: AgentConfig): Promise<void> {
  await chrome.storage.local.set({
    [KEY_CONFIG]: { ...cfg, configSchemaVersion: CURRENT_CONFIG_SCHEMA_VERSION },
  });
}

export async function loadRuntimeSessions(): Promise<Record<number, TabSessionState>> {
  try {
    const area = getSessionArea();
    const res = await area.get(KEY_RUNTIME_SESSIONS);
    const map = res[KEY_RUNTIME_SESSIONS];
    if (map && typeof map === 'object') {
      return map as Record<number, TabSessionState>;
    }
  } catch {}
  return {};
}

export async function saveRuntimeSessions(
  sessions: Record<number, TabSessionState>
): Promise<void> {
  try {
    const area = getSessionArea();
    await area.set({ [KEY_RUNTIME_SESSIONS]: sessions });
  } catch {}
}

export async function loadAvailableMcps(): Promise<string[]> {
  try {
    const area = getSessionArea();
    const res = await area.get(KEY_AVAILABLE_MCPS);
    const list = res[KEY_AVAILABLE_MCPS];
    return Array.isArray(list) ? list.filter((s) => typeof s === 'string') : [];
  } catch {
    return [];
  }
}

export async function saveAvailableMcps(tools: string[]): Promise<void> {
  try {
    const area = getSessionArea();
    await area.set({ [KEY_AVAILABLE_MCPS]: tools });
  } catch {}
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
