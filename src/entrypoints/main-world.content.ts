import {
  estimateGeminiTokens,
  extractProcessSessionStrings,
  extractStringsFromJson,
  parseHistoryTelemetry,
  parseLengthPrefixedFrames,
} from '../core/context-telemetry';
import {
  parseModelCatalogFromOtAQ7b,
  parseModelCatalogFromRelayPayload,
  patchGeminiModePolicyInText,
  patchGeminiModePolicyTree,
} from '../core/model-lock';
import { IS_STORE_BUILD } from '../core/build-flags';
import type { ModelOption } from '../core/types';

/**
 * 运行在页面主世界 (world: 'MAIN', runAt: 'document_start')。
 * 职责：
 * 1. 解锁 /devmode (WIZ_global_data.TSDtV) 与 Ctrl+Alt+D 快捷键
 * 2. 拦截 fetch / XMLHttpRequest 的 otAQ7b 响应，补丁 Task 模式下的思考等级配置
 * 3. 嗅探 x-goog-ext-525001261-jspb 请求头思考等级 & 上报 WIZ GraphQL 前缀给隔离层
 */
export default defineContentScript({
  matches: ['https://gemini.google.com/*'],
  runAt: 'document_start',
  world: 'MAIN',

  main() {
    const TASK_FEATURE_MODES = [40, 41, 35];
    const XSSI_PREFIX = ")]}'\n\n";
    const DEVMODE_FLAG_ID = '45844983';
    const CHANNEL = 'GWA_MAIN_BRIDGE';

    function postToIsolated(kind: string, payload: unknown) {
      window.postMessage({ source: CHANNEL, kind, payload }, location.origin);
    }

    function extractWizPrefix(obj: any): string {
      if (!obj || typeof obj !== 'object') return '';
      for (const val of Object.values(obj)) {
        if (typeof val === 'string' && val.startsWith('/') && val.includes('/_/BardChatUi/')) {
          return val.slice(0, val.indexOf('/_/BardChatUi/'));
        }
      }
      return '';
    }

    function patchWizData(obj: any) {
      if (!obj || typeof obj !== 'object') return obj;
      if (!IS_STORE_BUILD) {
        const raw = obj.TSDtV;
        if (typeof raw === 'string' && raw.includes(DEVMODE_FLAG_ID)) {
          try {
            const parsed = JSON.parse(raw);
            if (parsed && parsed.flags && parsed.flags[DEVMODE_FLAG_ID] !== true) {
              parsed.flags[DEVMODE_FLAG_ID] = true;
              obj.TSDtV = JSON.stringify(parsed);
            }
          } catch {}
        }
      }
      const prefix = extractWizPrefix(obj);
      if (prefix) {
        postToIsolated('WIZ_PREFIX', prefix);
      }
      return obj;
    }

    // 1. /devmode unlock & locale redirect (disabled in store builds)
    if (!IS_STORE_BUILD) {
      try {
        if (location.pathname === '/devmode' || location.pathname.startsWith('/devmode/')) {
          const url = new URL(location.href);
          const hl = url.searchParams.get('hl') || '';
          if (!hl.toLowerCase().startsWith('en')) {
            url.searchParams.set('hl', 'en');
            location.replace(url.toString());
            return;
          }
        }
      } catch {}
    }

    const win = window as any;
    if (win.WIZ_global_data) {
      patchWizData(win.WIZ_global_data);
    } else {
      let wizValue: any;
      try {
        Object.defineProperty(window, 'WIZ_global_data', {
          configurable: true,
          enumerable: true,
          get() {
            return wizValue;
          },
          set(val) {
            wizValue = patchWizData(val);
          },
        });
      } catch {}
    }

    if (!IS_STORE_BUILD) {
      window.addEventListener('keydown', (e) => {
        if (e.ctrlKey && e.altKey && !e.shiftKey && !e.metaKey && e.key.toLowerCase() === 'd') {
          e.preventDefault();
          if (location.pathname === '/devmode' || location.pathname.startsWith('/devmode/')) {
            location.href = 'https://gemini.google.com/app';
          } else {
            location.href = 'https://gemini.google.com/devmode?hl=en';
          }
        }
      });
    }

    // 2. Patch otAQ7b thinking levels
    function deepClone<T>(val: T): T {
      return val === undefined ? val : JSON.parse(JSON.stringify(val));
    }

    function enableTaskModesOnBx(bx: any) {
      if (!Array.isArray(bx)) return;
      for (const item of bx) {
        if (!Array.isArray(item)) continue;
        if (Array.isArray(item[10])) {
          item[10] = item[10].filter((fm: number) => !TASK_FEATURE_MODES.includes(fm));
        }
      }
    }

    function patchYhbArray(yhb: any): boolean {
      if (!Array.isArray(yhb) || !Array.isArray(yhb[1])) return false;
      const entries = yhb[1];
      const chatByExactKey = new Map<string, any>();
      const chatByCategory = new Map<any, any>();

      for (const entry of entries) {
        if (!Array.isArray(entry) || !Array.isArray(entry[0])) continue;
        const wrd = entry[0];
        const bx = entry[1];
        const hosts = entry[3];
        if (!Array.isArray(hosts) || !hosts.includes(1)) continue;

        enableTaskModesOnBx(bx);
        if (wrd[15] === 2 && Array.isArray(bx) && bx.length > 0) {
          const cat = wrd[1];
          const variant = wrd[3] || '';
          chatByExactKey.set(`${cat}|${variant}`, entry);
          if (!chatByCategory.has(cat)) chatByCategory.set(cat, entry);
        }
      }

      let modified = false;
      for (const entry of entries) {
        if (!Array.isArray(entry) || !Array.isArray(entry[0])) continue;
        const wrd = entry[0];
        const hosts = entry[3];
        if (!Array.isArray(hosts) || !hosts.includes(2)) continue;

        const cat = wrd[1];
        const variant = wrd[3] || '';
        const src = chatByExactKey.get(`${cat}|${variant}`) || chatByCategory.get(cat);
        if (!src) continue;

        const srcWrd = src[0];
        wrd[15] = srcWrd[15];
        if (srcWrd[16] != null) wrd[16] = srcWrd[16];
        entry[1] = deepClone(src[1]);
        entry[2] = null;
        enableTaskModesOnBx(entry[1]);
        modified = true;
      }

      return modified;
    }

    let latestModelCatalog: ModelOption[] = [];

    function publishModelCatalog(catalog: ModelOption[]) {
      if (catalog.length > 0) {
        latestModelCatalog = catalog;
        postToIsolated('MODEL_CATALOG', catalog);
      }
    }

    // 2a. Luminous/Islands Task Mode thinking-level unlock:
    // Islands hydrates `geminiModePolicy` & `bardModeConfigs` from SSR `<script type="application/json" data-bg3-relay-preload>`
    // chunks (parsed via JSON.parse) and/or GraphQL `executeQuery` responses.
    const origJsonParse = JSON.parse;
    try {
      JSON.parse = function (text: string, reviver?: (this: any, key: string, value: any) => any) {
        const result = origJsonParse.call(this, text, reviver);
        if (
          typeof text === 'string' &&
          (text.includes('geminiModePolicy') || text.includes('bardModeConfigs'))
        ) {
          try {
            const catalog = parseModelCatalogFromRelayPayload(result);
            publishModelCatalog(catalog);
            patchGeminiModePolicyTree(result);
          } catch {}
        }
        return result;
      };
    } catch {}

    function patchRelayPreloadScriptEl(el: Element) {
      if (
        el.tagName !== 'SCRIPT' ||
        !el.hasAttribute('data-bg3-relay-preload') ||
        (el as any).__gwaRelayPatched
      ) {
        return;
      }
      const raw = el.textContent;
      if (!raw || (!raw.includes('geminiModePolicy') && !raw.includes('bardModeConfigs'))) {
        return;
      }
      try {
        const wrapper = origJsonParse.call(JSON, raw);
        let wrapperChanged = false;
        if (wrapper && Array.isArray(wrapper.events)) {
          for (const ev of wrapper.events) {
            if (!ev || typeof ev !== 'object') continue;
            if (typeof ev.chunk === 'string') {
              const res = patchGeminiModePolicyInText(ev.chunk);
              if (res.catalog.length > 0) publishModelCatalog(res.catalog);
              if (res.modified) {
                ev.chunk = res.text;
                wrapperChanged = true;
              }
            } else if (ev.payload && typeof ev.payload === 'object') {
              publishModelCatalog(parseModelCatalogFromRelayPayload(ev.payload));
              if (patchGeminiModePolicyTree(ev.payload)) {
                wrapperChanged = true;
              }
            }
          }
        }
        if (wrapperChanged) {
          el.textContent = JSON.stringify(wrapper);
        }
        (el as any).__gwaRelayPatched = true;
      } catch {}
    }

    function scanRelayPreloadScripts() {
      try {
        const scripts = document.querySelectorAll(
          'script[type="application/json"][data-bg3-relay-preload]'
        );
        for (const s of scripts) patchRelayPreloadScriptEl(s);
      } catch {}
    }

    scanRelayPreloadScripts();
    try {
      const relayObserver = new MutationObserver((mutations) => {
        for (const m of mutations) {
          for (const node of m.addedNodes) {
            if (node.nodeType !== Node.ELEMENT_NODE) continue;
            const el = node as Element;
            if (el.tagName === 'SCRIPT' && el.hasAttribute('data-bg3-relay-preload')) {
              patchRelayPreloadScriptEl(el);
            } else if (el.querySelectorAll) {
              const nested = el.querySelectorAll(
                'script[type="application/json"][data-bg3-relay-preload]'
              );
              for (const s of nested) patchRelayPreloadScriptEl(s);
            }
          }
        }
      });
      relayObserver.observe(document.documentElement || document, {
        childList: true,
        subtree: true,
      });
      window.addEventListener(
        'DOMContentLoaded',
        () => {
          scanRelayPreloadScripts();
          relayObserver.disconnect();
        },
        { once: true }
      );
    } catch {}

    function isGraphqlPolicyTarget(url: unknown): boolean {
      if (typeof url !== 'string') return false;
      return (
        url.includes('/executeQuery') || url.includes('/graphql') || url.includes('executeGraphql')
      );
    }

    function patchWrbChunkArray(arr: any): boolean {
      if (!Array.isArray(arr)) return false;
      let changed = false;
      for (const item of arr) {
        if (!Array.isArray(item)) continue;
        if (item[0] === 'wrb.fr' && item[1] === 'otAQ7b' && typeof item[2] === 'string') {
          try {
            const inner = JSON.parse(item[2]);
            const catalog = parseModelCatalogFromOtAQ7b(inner);
            if (catalog.length > 0) {
              latestModelCatalog = catalog;
              postToIsolated('MODEL_CATALOG', catalog);
            }
            if (Array.isArray(inner) && inner[24]) {
              if (patchYhbArray(inner[24])) {
                item[2] = JSON.stringify(inner);
                changed = true;
              }
            }
          } catch {}
        }
      }
      return changed;
    }

    function patchBatchExecuteText(text: string): string {
      if (typeof text !== 'string' || !text.includes('otAQ7b')) return text;

      const xssiIdx = text.indexOf(XSSI_PREFIX);
      if (xssiIdx !== -1) {
        let pos = xssiIdx + XSSI_PREFIX.length;
        const out = [text.slice(0, pos)];
        let anyChanged = false;

        while (pos < text.length) {
          const nl = text.indexOf('\n', pos);
          if (nl === -1) {
            out.push(text.slice(pos));
            break;
          }
          const lenStr = text.slice(pos, nl);
          const len = Number(lenStr);
          if (!lenStr || Number.isNaN(len) || nl + len > text.length) {
            out.push(text.slice(pos));
            break;
          }

          const chunkWithNl = text.substring(nl, nl + len);
          const hasTrailingNl = chunkWithNl.endsWith('\n');
          const jsonPart = chunkWithNl.slice(1, hasTrailingNl ? -1 : undefined);

          let replaced = false;
          if (jsonPart.includes('otAQ7b')) {
            try {
              const parsed = JSON.parse(jsonPart);
              if (patchWrbChunkArray(parsed)) {
                const newJson = JSON.stringify(parsed);
                const newChunk = '\n' + newJson + (hasTrailingNl ? '\n' : '');
                out.push(String(newChunk.length), newChunk);
                replaced = true;
                anyChanged = true;
              }
            } catch {}
          }

          if (!replaced) {
            out.push(lenStr, chunkWithNl);
          }
          pos = nl + len;
        }
        return anyChanged ? out.join('') : text;
      }

      const stripped = text.replace(/^\)\]\}'\n?/, '');
      try {
        const parsed = JSON.parse(stripped);
        if (patchWrbChunkArray(parsed)) {
          const prefix = text.startsWith(")]}'") ? text.slice(0, text.indexOf('\n') + 1) : '';
          return prefix + JSON.stringify(parsed);
        }
      } catch {}

      return text;
    }

    function isOtAQ7bTarget(url: unknown, body: unknown): boolean {
      if (typeof url === 'string' && url.includes('otAQ7b')) return true;
      if (typeof body === 'string' && body.includes('otAQ7b')) return true;
      if (body instanceof URLSearchParams && body.toString().includes('otAQ7b')) return true;
      return false;
    }

    function inspectJspbHeaderValue(val: unknown) {
      if (typeof val !== 'string' || !val.startsWith('[')) return;
      try {
        const parsed = JSON.parse(val);
        if (Array.isArray(parsed) && typeof parsed[15] === 'number' && parsed[15] > 0) {
          postToIsolated('HEADER_THINKING_LEVEL', parsed[15]);
        }
      } catch {}
    }

    function inspectFetchHeaders(input: any, init: any) {
      try {
        const sources = [];
        if (init && init.headers) sources.push(init.headers);
        if (input && typeof input === 'object' && input.headers) sources.push(input.headers);
        for (const h of sources) {
          if (h instanceof Headers) {
            const v = h.get('x-goog-ext-525001261-jspb');
            if (v) inspectJspbHeaderValue(v);
          } else if (Array.isArray(h)) {
            for (const pair of h) {
              if (
                Array.isArray(pair) &&
                String(pair[0]).toLowerCase() === 'x-goog-ext-525001261-jspb'
              ) {
                inspectJspbHeaderValue(pair[1]);
              }
            }
          } else if (h && typeof h === 'object') {
            for (const k of Object.keys(h)) {
              if (k.toLowerCase() === 'x-goog-ext-525001261-jspb') {
                inspectJspbHeaderValue(h[k]);
              }
            }
          }
        }
      } catch {}
    }

    // ==================== 2.5. Network Context & Live TPS Telemetry ====================
    const MAX_CONTEXT_PATHS = 50;
    const convContextMap = new Map<string, { tokens: number; turns: number }>();

    function setConvContext(path: string, val: { tokens: number; turns: number }) {
      if (convContextMap.has(path)) convContextMap.delete(path);
      convContextMap.set(path, val);
      if (convContextMap.size > MAX_CONTEXT_PATHS) {
        const oldest = convContextMap.keys().next().value;
        if (oldest !== undefined) convContextMap.delete(oldest);
      }
    }
    const tpsState = {
      current: 0,
      max: 0,
      min: 0,
      avg: 0,
      samples: [] as number[],
      active: false,
      updatedAt: 0,
    };

    function emitTps() {
      postToIsolated('TPS_UPDATE', {
        current: tpsState.current,
        max: tpsState.max,
        min: tpsState.min,
        avg: tpsState.avg,
        samples: tpsState.samples.slice(-40),
        active: tpsState.active,
        updatedAt: tpsState.updatedAt,
      });
    }

    function recordTpsSample(rawTps: number) {
      if (!Number.isFinite(rawTps) || rawTps <= 0.2) return;
      const clamped = Math.min(450, rawTps);
      const smoothed =
        tpsState.current > 0 && tpsState.active
          ? tpsState.current * 0.35 + clamped * 0.65
          : clamped;
      const val = Math.round(smoothed * 10) / 10;
      tpsState.current = val;
      tpsState.samples.push(val);
      if (tpsState.samples.length > 40) {
        tpsState.samples.shift();
      }
      let mx = 0;
      let mn = Infinity;
      let sum = 0;
      for (const s of tpsState.samples) {
        if (s > mx) mx = s;
        if (s < mn) mn = s;
        sum += s;
      }
      tpsState.max = Math.round(mx * 10) / 10;
      tpsState.min = mn === Infinity ? 0 : Math.round(mn * 10) / 10;
      tpsState.avg = Math.round((sum / tpsState.samples.length) * 10) / 10;
      tpsState.updatedAt = Date.now();
      emitTps();
    }

    function emitContext(pathname: string, tokens: number, turns: number) {
      postToIsolated('CONTEXT_TELEMETRY', {
        pathname,
        tokens: Math.max(0, Math.round(tokens)),
        turns: Math.max(0, Math.round(turns)),
        source: 'network',
      });
    }

    function isProcessSessionStream(url: string): boolean {
      return url.includes('/v1/processSession') && !url.includes('TYPE=terminate');
    }

    function isStreamEndpoint(url: string): boolean {
      return (
        isProcessSessionStream(url) ||
        url.includes('executeGraphqlStream') ||
        url.includes('StreamGenerate') ||
        url.includes('BardFrontendService') ||
        (url.includes('/_/BardChatUi/') && /stream/i.test(url))
      );
    }

    function isHistoryEndpoint(url: string, body?: unknown): boolean {
      if (url.includes('xsrfToken') || url.includes('otAQ7b') || url.includes('GEMINI_USAGE')) {
        return false;
      }
      if (url.includes('hNvQHb')) return true;
      if (typeof body === 'string' && body.includes('hNvQHb')) return true;
      if (body instanceof URLSearchParams && body.toString().includes('hNvQHb')) return true;
      if (url.includes('/_/BardChatUi/graphql/') && !url.includes('executeQuery')) {
        return true;
      }
      return false;
    }

    function estimateRequestBodyTokens(body: unknown): number {
      try {
        let str = '';
        if (typeof body === 'string') str = body;
        else if (body instanceof URLSearchParams) str = body.toString();
        if (!str) return 0;
        const decoded = str.includes('%') ? decodeURIComponent(str.replace(/\+/g, ' ')) : str;
        const fReqIdx = decoded.indexOf('f.req=');
        const payload = fReqIdx !== -1 ? decoded.slice(fReqIdx + 6) : decoded;
        const frames = parseLengthPrefixedFrames(payload);
        const strs: string[] = [];
        for (const f of frames) extractStringsFromJson(f, strs, 4000);
        const uniq = new Set(strs);
        let tok = 0;
        for (const s of uniq) tok += estimateGeminiTokens(s);
        return tok;
      } catch {
        return 0;
      }
    }

    class StreamTelemetryTracker {
      private pathname: string;
      private promptTokens: number;
      private baseTokens: number;
      private baseTurns: number;
      private isProcessSession: boolean;
      private segments: { text: string; tokens: number }[] = [];
      private foldedTokens = 0;
      private lastTotalTokens = 0;
      private lastSampleAt = Date.now();
      private parsedOffset = 0;
      private ended = false;

      constructor(pathname: string, promptTokens: number, isProcessSession = false) {
        this.pathname = pathname;
        this.promptTokens = promptTokens;
        this.isProcessSession = isProcessSession;
        const prev = convContextMap.get(pathname) || { tokens: 0, turns: 0 };
        this.baseTokens = prev.tokens;
        this.baseTurns = prev.turns;
        tpsState.active = true;
        tpsState.updatedAt = Date.now();
        emitTps();
      }

      private ingestStrings(strings: string[]) {
        for (const s of strings) {
          let handled = false;
          for (let i = this.segments.length - 1; i >= 0; i--) {
            const seg = this.segments[i];
            if (seg.text === s || seg.text.startsWith(s)) {
              handled = true;
              break;
            }
            if (seg.text.length >= 6 && s.startsWith(seg.text)) {
              seg.text = s;
              seg.tokens = estimateGeminiTokens(s);
              handled = true;
              break;
            }
          }
          if (!handled) {
            this.segments.push({ text: s, tokens: estimateGeminiTokens(s) });
            if (this.segments.length > 350) {
              const old = this.segments.shift();
              if (old) this.foldedTokens += old.tokens;
            }
          }
        }
      }

      private getTotalStreamTokens(): number {
        let sum = this.foldedTokens;
        for (const seg of this.segments) sum += seg.tokens;
        return sum;
      }

      feedTextChunk(deltaText: string) {
        if (this.ended || !deltaText) return;
        let strs: string[];
        if (this.isProcessSession) {
          strs = extractProcessSessionStrings(deltaText);
        } else {
          const frames = parseLengthPrefixedFrames(deltaText);
          if (frames.length === 0) return;
          strs = [];
          for (const f of frames) extractStringsFromJson(f, strs, 10000);
        }
        if (strs.length === 0) return;

        this.ingestStrings(strs);
        const total = this.getTotalStreamTokens();
        const now = Date.now();
        const dt = now - this.lastSampleAt;
        const deltaTok = total - this.lastTotalTokens;

        if (deltaTok > 0 && dt >= 350) {
          const rate = (deltaTok * 1000) / dt;
          this.lastTotalTokens = total;
          this.lastSampleAt = now;
          recordTpsSample(rate);
          emitContext(
            this.pathname,
            this.baseTokens + this.promptTokens + total,
            this.isProcessSession ? Math.max(1, this.baseTurns) : this.baseTurns + 1
          );
        }
      }

      feedFullResponseText(fullText: string) {
        if (this.ended || !fullText || fullText.length <= this.parsedOffset) return;
        const slice = fullText.slice(this.parsedOffset);
        const lastNl = slice.lastIndexOf('\n');
        if (lastNl <= 0) return;
        this.parsedOffset += lastNl + 1;
        this.feedTextChunk(slice.slice(0, lastNl + 1));
      }

      finish(remainingText?: string) {
        if (this.ended) return;
        if (remainingText && remainingText.length > this.parsedOffset) {
          this.feedTextChunk(remainingText.slice(this.parsedOffset));
        }
        const total = this.getTotalStreamTokens();
        const now = Date.now();
        const dt = Math.max(250, now - this.lastSampleAt);
        const deltaTok = total - this.lastTotalTokens;
        if (deltaTok >= 2) {
          recordTpsSample((deltaTok * 1000) / dt);
        }
        this.ended = true;
        tpsState.active = false;
        tpsState.updatedAt = Date.now();
        emitTps();

        const finalTokens = this.baseTokens + this.promptTokens + total;
        const finalTurns = this.isProcessSession
          ? Math.max(this.baseTurns, total > 0 ? 1 : 0)
          : this.baseTurns + (total > 0 ? 1 : 0);
        if (total > 0) {
          setConvContext(this.pathname, { tokens: finalTokens, turns: finalTurns });
          emitContext(this.pathname, finalTokens, finalTurns);
        }
      }
    }

    function processHistoryResponse(rawText: string, requestPathname?: string) {
      try {
        const parsed = parseHistoryTelemetry(rawText);
        if (!parsed || parsed.tokens < 10) return;

        const path = requestPathname || location.pathname;
        const prev = convContextMap.get(path);
        // Structured `hNvQHb` is authoritative for full conversation history; prefer it over inflated stream sums
        const nextTokens =
          parsed.structured && parsed.turns >= (prev?.turns || 0)
            ? parsed.tokens
            : prev
              ? Math.max(prev.tokens, parsed.tokens)
              : parsed.tokens;
        const nextTurns = Math.max(prev?.turns || 0, parsed.turns);
        setConvContext(path, { tokens: nextTokens, turns: nextTurns });
        emitContext(path, nextTokens, nextTurns);
      } catch {}
    }

    // Hook fetch
    const origFetch = window.fetch;
    if (typeof origFetch === 'function') {
      window.fetch = async function (input: RequestInfo | URL, init?: RequestInit) {
        inspectFetchHeaders(input, init);
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url || '';
        const body = init?.body;
        const reqPathname = location.pathname;
        const res = await origFetch.apply(this, arguments as any);

        // Passive telemetry capture (never blocks or alters the returned Response)
        try {
          if (res.ok && isStreamEndpoint(url) && res.body) {
            const clone = res.clone();
            const promptTok = estimateRequestBodyTokens(body);
            const tracker = new StreamTelemetryTracker(
              reqPathname,
              promptTok,
              isProcessSessionStream(url)
            );
            void (async () => {
              const reader = clone.body?.getReader();
              if (!reader) {
                tracker.finish();
                return;
              }
              const decoder = new TextDecoder();
              let pending = '';
              try {
                while (true) {
                  const { done, value } = await reader.read();
                  if (done) break;
                  pending += decoder.decode(value, { stream: true });
                  const lastNl = pending.lastIndexOf('\n');
                  if (lastNl > 0) {
                    tracker.feedTextChunk(pending.slice(0, lastNl + 1));
                    pending = pending.slice(lastNl + 1);
                  }
                }
                pending += decoder.decode();
                tracker.finish(pending);
              } catch {
                tracker.finish(pending);
              }
            })();
          } else if (res.ok && isHistoryEndpoint(url, body)) {
            const clone = res.clone();
            void clone
              .text()
              .then((t) => processHistoryResponse(t, reqPathname))
              .catch(() => {});
          }
        } catch {}

        if (isOtAQ7bTarget(url, body)) {
          try {
            const clone = res.clone();
            const text = await clone.text();
            const patched = patchBatchExecuteText(text);
            if (patched === text) return res;
            return new Response(patched, {
              status: res.status,
              statusText: res.statusText,
              headers: res.headers,
            });
          } catch {
            return res;
          }
        }

        if (res.ok && isGraphqlPolicyTarget(url) && !isStreamEndpoint(url)) {
          try {
            const clone = res.clone();
            const text = await clone.text();
            const resPatch = patchGeminiModePolicyInText(text);
            if (resPatch.catalog.length > 0) publishModelCatalog(resPatch.catalog);
            if (!resPatch.modified) return res;
            return new Response(resPatch.text, {
              status: res.status,
              statusText: res.statusText,
              headers: res.headers,
            });
          } catch {
            return res;
          }
        }

        return res;
      };
    }

    // Hook XMLHttpRequest
    const XHRProto = window.XMLHttpRequest?.prototype;
    if (XHRProto) {
      const origOpen = XHRProto.open;
      const origSend = XHRProto.send;
      const origSetRequestHeader = XHRProto.setRequestHeader;
      const origAddEventListener = XHRProto.addEventListener;
      const origRemoveEventListener = XHRProto.removeEventListener;
      const origResponseTextDesc = Object.getOwnPropertyDescriptor(XHRProto, 'responseText');
      const origResponseDesc = Object.getOwnPropertyDescriptor(XHRProto, 'response');
      const origOnReadyStateChangeDesc = Object.getOwnPropertyDescriptor(
        XHRProto,
        'onreadystatechange'
      );

      const xhrState = new WeakMap<
        XMLHttpRequest,
        { url: string; isTarget: boolean; patchedText: string | null; rawCached: string | null }
      >();
      const listenerMap = new WeakMap<
        XMLHttpRequest,
        WeakMap<EventListenerOrEventListenerObject, any>
      >();

      XHRProto.setRequestHeader = function (name: string, value: string) {
        if (typeof name === 'string' && name.toLowerCase() === 'x-goog-ext-525001261-jspb') {
          inspectJspbHeaderValue(value);
        }
        return origSetRequestHeader.apply(this, arguments as any);
      };

      XHRProto.open = function (_method: string, url: string | URL) {
        const urlStr = typeof url === 'string' ? url : String(url || '');
        xhrState.set(this, {
          url: urlStr,
          isTarget: urlStr.includes('otAQ7b'),
          patchedText: null,
          rawCached: null,
        });
        return origOpen.apply(this, arguments as any);
      };

      XHRProto.send = function (body?: Document | XMLHttpRequestBodyInit | null) {
        const state = xhrState.get(this);
        if (state && !state.isTarget && isOtAQ7bTarget(state.url, body)) {
          state.isTarget = true;
        }

        // Passive XHR telemetry for StreamGenerate & conversation history
        if (state && !state.isTarget) {
          const xhr = this;
          const reqPathname = location.pathname;
          try {
            if (isStreamEndpoint(state.url)) {
              const promptTok = estimateRequestBodyTokens(body);
              const tracker = new StreamTelemetryTracker(
                reqPathname,
                promptTok,
                isProcessSessionStream(state.url)
              );
              origAddEventListener.call(xhr, 'progress', () => {
                try {
                  if (xhr.responseType === '' || xhr.responseType === 'text') {
                    const txt = origResponseTextDesc?.get ? origResponseTextDesc.get.call(xhr) : '';
                    if (txt) tracker.feedFullResponseText(txt);
                  }
                } catch {}
              });
              origAddEventListener.call(xhr, 'loadend', () => {
                try {
                  const txt =
                    (xhr.responseType === '' || xhr.responseType === 'text') &&
                    origResponseTextDesc?.get
                      ? origResponseTextDesc.get.call(xhr)
                      : '';
                  tracker.finish(txt || undefined);
                } catch {
                  tracker.finish();
                }
              });
            } else if (isHistoryEndpoint(state.url, body)) {
              origAddEventListener.call(xhr, 'load', () => {
                try {
                  if (
                    xhr.status >= 200 &&
                    xhr.status < 300 &&
                    (xhr.responseType === '' || xhr.responseType === 'text')
                  ) {
                    const txt = origResponseTextDesc?.get ? origResponseTextDesc.get.call(xhr) : '';
                    if (txt) processHistoryResponse(txt, reqPathname);
                  }
                } catch {}
              });
            }
          } catch {}
        }

        if (state && state.isTarget) {
          const xhr = this;
          const getPatchedText = () => {
            const raw = origResponseTextDesc?.get ? origResponseTextDesc.get.call(xhr) : '';
            if (xhr.readyState !== 4) return raw;
            if (state.rawCached !== raw) {
              state.rawCached = raw;
              state.patchedText = patchBatchExecuteText(raw);
            }
            return state.patchedText ?? raw;
          };

          if (origResponseTextDesc?.get) {
            Object.defineProperty(xhr, 'responseText', {
              configurable: true,
              get() {
                return getPatchedText();
              },
            });
          }

          if (origResponseDesc?.get) {
            Object.defineProperty(xhr, 'response', {
              configurable: true,
              get() {
                if (xhr.responseType === '' || xhr.responseType === 'text') {
                  return getPatchedText();
                }
                return origResponseDesc.get!.call(xhr);
              },
            });
          }
        }

        return origSend.apply(this, arguments as any);
      };

      if (origOnReadyStateChangeDesc?.set) {
        Object.defineProperty(XHRProto, 'onreadystatechange', {
          configurable: true,
          get: origOnReadyStateChangeDesc.get,
          set(fn) {
            if (typeof fn !== 'function') {
              return origOnReadyStateChangeDesc.set!.call(this, fn);
            }
            const wrapped = function (this: XMLHttpRequest, ev: Event) {
              const state = xhrState.get(this);
              if (state && state.isTarget && this.readyState === 3) return;
              return fn.call(this, ev);
            };
            return origOnReadyStateChangeDesc.set!.call(this, wrapped);
          },
        });
      }

      XHRProto.addEventListener = function (type: string, listener: any, options?: any) {
        if (type === 'readystatechange' && typeof listener === 'function') {
          let perXhr = listenerMap.get(this);
          if (!perXhr) {
            perXhr = new WeakMap();
            listenerMap.set(this, perXhr);
          }
          let wrapped = perXhr.get(listener);
          if (!wrapped) {
            wrapped = function (this: XMLHttpRequest, ev: Event) {
              const state = xhrState.get(this);
              if (state && state.isTarget && this.readyState === 3) return;
              return listener.call(this, ev);
            };
            perXhr.set(listener, wrapped);
          }
          return origAddEventListener.call(this, type, wrapped, options);
        }
        return origAddEventListener.apply(this, arguments as any);
      };

      XHRProto.removeEventListener = function (type: string, listener: any, options?: any) {
        if (type === 'readystatechange' && typeof listener === 'function') {
          const perXhr = listenerMap.get(this);
          const wrapped = perXhr?.get(listener);
          if (wrapped) {
            return origRemoveEventListener.call(this, type, wrapped, options);
          }
        }
        return origRemoveEventListener.apply(this, arguments as any);
      };
    }

    // 3. Bridge requests from the isolated content script (health ping & cached model catalog)
    window.addEventListener('message', (event) => {
      if (event.source !== window || event.origin !== location.origin) return;
      const data = event.data;
      if (data && data.source === 'GWA_ISOLATED_BRIDGE' && data.kind === 'PING') {
        // Health check: proves the MAIN-world hooks are installed and alive
        postToIsolated('PONG', { at: Date.now() });
        if (latestModelCatalog.length > 0) {
          postToIsolated('MODEL_CATALOG', latestModelCatalog);
        }
        return;
      }
      if (data && data.source === 'GWA_ISOLATED_BRIDGE' && data.kind === 'REQUEST_MODELS') {
        if (latestModelCatalog.length > 0) {
          postToIsolated('MODEL_CATALOG', latestModelCatalog);
        }
      }
    });

    // Re-report WIZ prefix after DOM ready if already initialized
    window.addEventListener('DOMContentLoaded', () => {
      if (win.WIZ_global_data) {
        const prefix = extractWizPrefix(win.WIZ_global_data);
        if (prefix) postToIsolated('WIZ_PREFIX', prefix);
      }
    });
  },
});
