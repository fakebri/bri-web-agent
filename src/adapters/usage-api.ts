import type { UsageData, UsagePool } from '../core/types';

let cachedXsrfToken: string | null = null;
let cachedXsrfPrefix = '';

function getEndpoints(prefix: string) {
  const cleanPrefix = prefix && prefix.startsWith('/') ? prefix : '';
  const base = `https://gemini.google.com${cleanPrefix}/_/BardChatUi/graphql`;
  return {
    xsrfToken: `${base}/xsrfToken`,
    executeQuery: `${base}/schemas/GEMINI_WEB_GRAPHQL/executeQuery`,
  };
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs = 8000
): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function acquireXsrfToken(prefix: string, forceRefresh: boolean): Promise<string> {
  if (!forceRefresh && cachedXsrfToken && cachedXsrfPrefix === prefix) {
    return cachedXsrfToken;
  }
  const endpoints = getEndpoints(prefix);
  const res = await fetchWithTimeout(endpoints.xsrfToken, { credentials: 'include' });
  if (!res.ok) {
    throw new Error(`XSRF HTTP ${res.status}`);
  }
  const raw = (await res.text()).trim();
  const cleaned = raw.replace(/^\)\]\}'\s*/, '');
  let token = cleaned;
  if (cleaned.startsWith('{')) {
    try {
      const obj = JSON.parse(cleaned);
      token = obj.token || obj.xsrfToken || cleaned;
    } catch {}
  }
  cachedXsrfToken = token;
  cachedXsrfPrefix = prefix;
  return token;
}

const USAGE_QUERY_SIG_RE = /id:[`"']([^`"']+)[`"'][\s\S]{0,120}?name:[`"']UsagePageQuery[`"']/;

export function extractUsageQuerySignature(jsSource: string): string | null {
  const match = (jsSource || '').match(USAGE_QUERY_SIG_RE);
  return match?.[1] || null;
}

export async function discoverLatestQuerySignature(): Promise<string | null> {
  try {
    const htmlRes = await fetchWithTimeout('https://gemini.google.com/usage', {
      credentials: 'include',
    });
    if (!htmlRes.ok) return null;
    const html = await htmlRes.text();
    const entryUrls = Array.from(
      new Set([
        ...(html.match(
          /https:\/\/www\.gstatic\.com\/bg3\/boq-bard-web\/islands\/assets\/UsagePageSurface-[A-Za-z0-9_-]+\.js/g
        ) || []),
        ...(html.match(/https:\/\/www\.gstatic\.com\/[^"'\s]+?\/usage-[A-Za-z0-9_-]+\.js/g) || []),
      ])
    );
    for (const usageJsUrl of entryUrls) {
      const baseDir = usageJsUrl.slice(0, usageJsUrl.lastIndexOf('/') + 1);
      const usageJsRes = await fetchWithTimeout(usageJsUrl);
      if (!usageJsRes.ok) continue;
      const usageJs = await usageJsRes.text();
      const direct = extractUsageQuerySignature(usageJs);
      if (direct) return direct;
      const sharedFiles = Array.from(
        new Set(Array.from(usageJs.matchAll(/\.\/(shared-[A-Za-z0-9_-]+\.js)/g)).map((m) => m[1]))
      ).slice(0, 20);
      for (const file of sharedFiles) {
        const chunkRes = await fetchWithTimeout(baseDir + file);
        if (!chunkRes.ok) continue;
        const found = extractUsageQuerySignature(await chunkRes.text());
        if (found) return found;
      }
    }
  } catch {}
  return null;
}

export function parseUsageResponse(json: any): UsageData | null {
  const root = Array.isArray(json) ? json[0] : json;
  const info = root?.data?.viewer?.if_can_see_usage_limits?.rpcs?.getUsageInfo;
  if (!info || !Array.isArray(info.pools)) return null;

  const findPool = (type: string) => info.pools.find((p: any) => p && p.poolType === type) || null;
  const fiveHourly = findPool('GXU_FIVE_HOURLY');
  const weekly = findPool('GXU_WEEKLY');

  const mapPool = (p: any): UsagePool | null => {
    if (!p) return null;
    const pct =
      typeof p.percentageUsed === 'number' ? Math.max(0, Math.min(1, p.percentageUsed)) : null;
    const rem = p.remainingCredits != null ? Number(p.remainingCredits) : null;
    const refreshAt = p.gxu && p.gxu.windowRefreshesAt ? String(p.gxu.windowRefreshesAt) : null;
    return {
      poolType: String(p.poolType || ''),
      percentageUsed: pct,
      remainingCredits: Number.isFinite(rem) ? rem : null,
      windowRefreshesAt: refreshAt,
    };
  };

  return {
    subscriptionTier: String(info.subscriptionTier || ''),
    useOverageAiCredits: Boolean(info.useOverageAiCredits),
    fiveHourly: mapPool(fiveHourly),
    weekly: mapPool(weekly),
    fetchedAt: Date.now(),
  };
}

async function executeQuery(prefix: string, token: string, signature: string): Promise<Response> {
  const endpoints = getEndpoints(prefix);
  return fetchWithTimeout(endpoints.executeQuery, {
    method: 'POST',
    credentials: 'include',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'X-Framework-XSRF-Token': token,
    },
    body: JSON.stringify({
      querySignature: signature,
      variables: {
        includeUsageLimits: true,
        g1Request: { entrypoints: ['GEMINI_USAGE_SETTINGS_UPGRADE_BANNER'] },
        workspaceRequest: { recommendationsForSurfaceRequests: [] },
      },
    }),
  });
}

export async function fetchUsageQuotaRemote(
  prefix: string,
  currentSignature: string,
  onSignatureRotated?: (newSig: string) => Promise<void>
): Promise<UsageData> {
  let token = await acquireXsrfToken(prefix, false);
  let res = await executeQuery(prefix, token, currentSignature);

  if (res.status === 400 || res.status === 401 || res.status === 403) {
    token = await acquireXsrfToken(prefix, true);
    res = await executeQuery(prefix, token, currentSignature);
  }

  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }

  let rawText = (await res.text()).trim().replace(/^\)\]\}'\s*/, '');
  let parsed = parseUsageResponse(JSON.parse(rawText));

  if (!parsed) {
    const newSig = await discoverLatestQuerySignature();
    if (newSig && newSig !== currentSignature) {
      await onSignatureRotated?.(newSig);
      res = await executeQuery(prefix, token, newSig);
      if (res.ok) {
        rawText = (await res.text()).trim().replace(/^\)\]\}'\s*/, '');
        parsed = parseUsageResponse(JSON.parse(rawText));
      }
    }
  }

  if (!parsed) {
    throw new Error('接口未返回用量数据（请确认已登录 Gemini）');
  }

  return parsed;
}
