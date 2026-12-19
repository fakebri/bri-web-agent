import { accountPath } from '../core/engine/dispatch';
import type { UsageData, UsageState } from '../core/types';
import {
  discoverLatestQuerySignature,
  fetchUsageQuotaRemote,
  parseUsageResponse,
} from '../adapters/usage-api';
import { saveUsageCache, saveUsageSignature } from '../storage/store';

/**
 * Quota (5h / weekly usage) polling, extracted from the background service worker.
 * Fetches run inside an open Gemini tab's MAIN world (same-origin cookies + XSRF), falling
 * back to a direct request when no Gemini tab is open, and self-heal a rotated query signature.
 */
export interface UsageServiceDeps {
  /** Mutable usage state shared with the UI snapshot. */
  usage: UsageState;
  getActiveTabId(): number | null;
  getWizPrefix(): string;
  getSignature(): string;
  setSignature(sig: string): void;
  /** Called whenever usage state changes (loading/error/data). */
  onChange(): void;
}

export function createUsageService(deps: UsageServiceDeps) {
  async function findGeminiTabs(): Promise<chrome.tabs.Tab[]> {
    try {
      const tabs = (await chrome.tabs.query({ url: 'https://gemini.google.com/*' })).filter(
        (t) => !t.discarded && t.id != null
      );
      tabs.sort((a, b) => {
        if (a.id === deps.getActiveTabId()) return -1;
        if (b.id === deps.getActiveTabId()) return 1;
        return Number(Boolean(b.active)) - Number(Boolean(a.active));
      });
      return tabs;
    } catch {
      return [];
    }
  }

  function extractAccountPrefixFromUrl(url?: string): string {
    if (!url) return '';
    try {
      return accountPath(new URL(url).pathname);
    } catch {
      return '';
    }
  }

  async function fetchUsageInTabMainWorld(
    tabId: number,
    querySignature: string,
    fallbackPrefix: string
  ): Promise<{ ok: boolean; status?: number; text?: string; error?: string }> {
    const execPromise = chrome.scripting
      .executeScript({
        target: { tabId },
        world: 'MAIN',
        args: [querySignature, fallbackPrefix],
        func: async (sig: string, pref: string) => {
          const ctrl = new AbortController();
          const timer = setTimeout(() => ctrl.abort(), 8000);
          try {
            const m = location.pathname.match(/^(\/u\/\d+)(?:\/|$)/);
            const cleanPrefix = m?.[1] || '';
            if (cleanPrefix !== pref) throw Error('额度查询期间账号已变化');
            const base = `${cleanPrefix}/_/BardChatUi/graphql`;
            const win = window as unknown as {
              __gwaXsrfCache?: { prefix: string; token: string; at: number };
            };
            const getToken = async (force = false) => {
              const cached = win.__gwaXsrfCache;
              if (
                !force &&
                cached &&
                cached.prefix === cleanPrefix &&
                Date.now() - cached.at < 20 * 60_000
              ) {
                return cached.token;
              }
              const r = await fetch(`${base}/xsrfToken`, {
                credentials: 'include',
                signal: ctrl.signal,
              });
              if (!r.ok) throw new Error(`XSRF HTTP ${r.status}`);
              const raw = (await r.text()).trim().replace(/^\)\]\}'\s*/, '');
              let tok = raw;
              if (raw.startsWith('{')) {
                try {
                  const o = JSON.parse(raw);
                  tok = o.token || o.xsrfToken || raw;
                } catch {}
              }
              win.__gwaXsrfCache = { prefix: cleanPrefix, token: tok, at: Date.now() };
              return tok;
            };
            const run = async (token: string) =>
              fetch(`${base}/schemas/GEMINI_WEB_GRAPHQL/executeQuery`, {
                method: 'POST',
                credentials: 'include',
                signal: ctrl.signal,
                headers: {
                  Accept: 'application/json',
                  'Content-Type': 'application/json',
                  'X-Framework-XSRF-Token': token,
                },
                body: JSON.stringify({
                  querySignature: sig,
                  variables: {
                    includeUsageLimits: true,
                    g1Request: { entrypoints: ['GEMINI_USAGE_SETTINGS_UPGRADE_BANNER'] },
                    workspaceRequest: { recommendationsForSurfaceRequests: [] },
                  },
                }),
              });
            let token = await getToken(false);
            let res = await run(token);
            if (res.status === 400 || res.status === 401 || res.status === 403) {
              token = await getToken(true);
              res = await run(token);
            }
            const text = await res.text();
            return { ok: res.ok, status: res.status, text };
          } catch (err: any) {
            return { ok: false, status: 0, error: err?.message || String(err) };
          } finally {
            clearTimeout(timer);
          }
        },
      })
      .then((results) => results?.[0]?.result || { ok: false, error: '页面脚本无返回' })
      .catch((err) => ({ ok: false, error: err instanceof Error ? err.message : String(err) }));

    let timeout: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<{ ok: boolean; error: string }>((resolve) => {
      timeout = setTimeout(() => resolve({ ok: false, error: '额度查询超时，请重试' }), 10_000);
    });
    return Promise.race([execPromise, timeoutPromise]).finally(() => clearTimeout(timeout));
  }

  // A background Goal can wake while the user is looking at another account.
  // Keep its fresh result separate from the usage card shown for the active account.
  const byAccount = new Map<string, UsageData | null>();
  function usageForPath(pathname: string): UsageData | null {
    const prefix = accountPath(pathname);
    if (byAccount.has(prefix)) return byAccount.get(prefix) ?? null;
    return deps.usage.data?.accountPath === prefix ? deps.usage.data : null;
  }

  const pending = new Map<string, Promise<UsageData | null>>();
  function refreshUsageQuota(target?: { tabId: number; pathname: string }) {
    const key = target ? target.tabId + ':' + target.pathname : 'active';
    const current = pending.get(key);
    if (current) return current;
    const request = refresh(target && { tabId: target.tabId, pathname: target.pathname }).finally(
      () => {
        pending.delete(key);
        deps.usage.loading = pending.size > 0;
        deps.onChange();
      }
    );
    pending.set(key, request);
    return request;
  }

  async function refresh(target?: { tabId: number; pathname: string }): Promise<UsageData | null> {
    deps.usage.loading = true;
    deps.usage.error = null;
    deps.onChange();

    let queriedPrefix: string | undefined;
    try {
      const all = await findGeminiTabs();
      const selected = target ? all.find((t) => t.id === target.tabId) : all[0];
      if (target && (!selected?.url || new URL(selected.url).pathname !== target.pathname))
        throw Error('原对话或账号未就绪');
      const effectivePrefix = selected
        ? extractAccountPrefixFromUrl(selected.url)
        : deps.getWizPrefix();
      queriedPrefix = effectivePrefix;
      const tabs = all.filter((t) =>
        target ? t.id === target.tabId : extractAccountPrefixFromUrl(t.url) === effectivePrefix
      );

      // 1. Execute same-origin fetch directly in an open Gemini tab's MAIN world via chrome.scripting
      //    (works immediately even right after extension reload without refreshing the page,
      //     and carries genuine Sec-Fetch-Site: same-origin + Origin + cookies)
      let lastError: string | null = null;
      for (const tab of tabs) {
        if (tab.id == null) continue;
        let res = await fetchUsageInTabMainWorld(tab.id, deps.getSignature(), effectivePrefix);
        if (!res.ok) {
          lastError = res.error || `HTTP ${res.status || 'ERR'}`;
          continue;
        }

        const tryParse = (raw?: string) => {
          try {
            const cleaned = String(raw || '')
              .trim()
              .replace(/^\)\]\}'\s*/, '');
            return parseUsageResponse(JSON.parse(cleaned));
          } catch {
            return null;
          }
        };

        let parsed = tryParse(res.text);
        if (!parsed) {
          const newSig = await discoverLatestQuerySignature();
          if (newSig && newSig !== deps.getSignature()) {
            deps.setSignature(newSig);
            await saveUsageSignature(newSig);
            res = await fetchUsageInTabMainWorld(tab.id, deps.getSignature(), effectivePrefix);
            if (res.ok) parsed = tryParse(res.text);
          }
        }

        if (parsed) {
          parsed.accountPath = effectivePrefix;
          byAccount.set(effectivePrefix, parsed);
          if (!target || deps.getActiveTabId() === tab.id) {
            deps.usage.data = parsed;
            deps.usage.error = null;
            await saveUsageCache(parsed);
          }
          return parsed;
        }
        lastError = '接口未返回用量数据（请确认已登录 Gemini）';
      }

      if (tabs.length > 0) {
        throw new Error(lastError || '额度查询失败');
      }

      // 2. Fallback when no Gemini tab is open at all
      const data = await fetchUsageQuotaRemote(
        effectivePrefix,
        deps.getSignature(),
        async (newSig) => {
          deps.setSignature(newSig);
          await saveUsageSignature(newSig);
        }
      );
      data.accountPath = effectivePrefix;
      byAccount.set(effectivePrefix, data);
      deps.usage.data = data;
      await saveUsageCache(data);
      return data;
    } catch (err) {
      if (queriedPrefix !== undefined) byAccount.set(queriedPrefix, null);
      if (!target || target.tabId === deps.getActiveTabId())
        deps.usage.error = err instanceof Error ? err.message : '获取失败';
      return null;
    }
  }

  return { refreshUsageQuota, findGeminiTabs, usageForPath };
}
