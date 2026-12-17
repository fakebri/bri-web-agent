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
      const prefix = extractWizPrefix(obj);
      if (prefix) {
        postToIsolated('WIZ_PREFIX', prefix);
      }
      return obj;
    }

    // 1. /devmode unlock & locale redirect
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

    function patchWrbChunkArray(arr: any): boolean {
      if (!Array.isArray(arr)) return false;
      let changed = false;
      for (const item of arr) {
        if (!Array.isArray(item)) continue;
        if (item[0] === 'wrb.fr' && item[1] === 'otAQ7b' && typeof item[2] === 'string') {
          try {
            const inner = JSON.parse(item[2]);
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
    const URL_OR_DATA_RE =
      /^(https?:\/\/|\/\/[a-z0-9.-]+\/|\/_\/BardChatUi\/|data:[a-z0-9/+.-]+;base64,)/i;
    const OPAQUE_ID_RE =
      /^(?:(?:c|r|rc|boq)_[A-Za-z0-9_-]{6,}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[A-Z0-9_]{3,48}|(?:zh|en)(?:-[A-Z]{2})?|wrb\.fr)$/i;
    const BASE64_BLOB_RE = /^[A-Za-z0-9+/=_-]{28,}$/;

    function estimateCleanTokens(text: string): number {
      if (!text) return 0;
      let cjk = 0;
      let other = 0;
      for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i);
        if (
          (code >= 0x4e00 && code <= 0x9fff) ||
          (code >= 0x3000 && code <= 0x303f) ||
          (code >= 0xff00 && code <= 0xffef)
        ) {
          cjk++;
        } else if (code > 32) {
          other++;
        }
      }
      return Math.ceil(cjk * 1.0 + other / 3.8);
    }

    function isMeaningfulContentString(s: string): boolean {
      const t = s.trim();
      if (t.length < 2) return false;
      if (URL_OR_DATA_RE.test(t)) return false;
      if (OPAQUE_ID_RE.test(t)) return false;
      if (!/\s/.test(t) && BASE64_BLOB_RE.test(t)) return false;
      if (t.length <= 14 && /^[a-z0-9_./:-]+$/i.test(t) && !/[\u4e00-\u9fff]/.test(t)) return false;
      return true;
    }

    function extractStringsFromJson(root: unknown, out: string[], maxNodes = 22000): void {
      const stack: unknown[] = [root];
      let visited = 0;
      while (stack.length > 0 && visited < maxNodes) {
        const cur = stack.pop();
        visited++;
        if (typeof cur === 'string') {
          const trimmed = cur.trim();
          if (trimmed.length >= 2 && (trimmed[0] === '[' || trimmed[0] === '{')) {
            try {
              const nested = JSON.parse(trimmed);
              if (nested && typeof nested === 'object') {
                stack.push(nested);
                continue;
              }
            } catch {}
          }
          if (isMeaningfulContentString(trimmed)) {
            out.push(trimmed);
          }
        } else if (Array.isArray(cur)) {
          for (let i = cur.length - 1; i >= 0; i--) {
            if (cur[i] != null) stack.push(cur[i]);
          }
        } else if (cur && typeof cur === 'object') {
          const vals = Object.values(cur as Record<string, unknown>);
          for (let i = vals.length - 1; i >= 0; i--) {
            if (vals[i] != null) stack.push(vals[i]);
          }
        }
      }
    }

    function parseLengthPrefixedFrames(raw: string): unknown[] {
      const frames: unknown[] = [];
      const cleaned = raw.replace(/^\)\]\}'\s*/, '');
      const lines = cleaned.split('\n');
      for (const line of lines) {
        const t = line.trim();
        if (!t || (t[0] !== '[' && t[0] !== '{')) continue;
        try {
          frames.push(JSON.parse(t));
        } catch {}
      }
      return frames;
    }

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

    function isStreamEndpoint(url: string): boolean {
      return (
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
        for (const s of uniq) tok += estimateCleanTokens(s);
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
      private segments: { text: string; tokens: number }[] = [];
      private foldedTokens = 0;
      private lastTotalTokens = 0;
      private lastSampleAt = Date.now();
      private parsedOffset = 0;
      private ended = false;

      constructor(pathname: string, promptTokens: number) {
        this.pathname = pathname;
        this.promptTokens = promptTokens;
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
              seg.tokens = estimateCleanTokens(s);
              handled = true;
              break;
            }
          }
          if (!handled) {
            this.segments.push({ text: s, tokens: estimateCleanTokens(s) });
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
        const frames = parseLengthPrefixedFrames(deltaText);
        if (frames.length === 0) return;
        const strs: string[] = [];
        for (const f of frames) extractStringsFromJson(f, strs, 10000);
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
            this.baseTurns + 1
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
        const finalTurns = this.baseTurns + (total > 0 ? 1 : 0);
        if (total > 0) {
          setConvContext(this.pathname, { tokens: finalTokens, turns: finalTurns });
          emitContext(this.pathname, finalTokens, finalTurns);
        }
      }
    }

    function processHistoryResponse(rawText: string, requestPathname?: string) {
      if (!rawText || rawText.length < 1200) return;
      try {
        const frames = parseLengthPrefixedFrames(rawText);
        if (frames.length === 0) return;
        const strs: string[] = [];
        for (const f of frames) extractStringsFromJson(f, strs, 30000);
        if (strs.length === 0) return;
        const uniq = new Set(strs);
        let tokens = 0;
        for (const s of uniq) tokens += estimateCleanTokens(s);
        if (tokens < 20) return;

        // Estimate turn count from unique response IDs (r_xxxx)
        const turnIds = new Set<string>();
        const idRe = /"r_[A-Za-z0-9_-]{8,}"/g;
        let m: RegExpExecArray | null;
        while ((m = idRe.exec(rawText)) !== null) {
          turnIds.add(m[0]);
          if (turnIds.size > 500) break;
        }

        const path = requestPathname || location.pathname;
        const prev = convContextMap.get(path);
        const nextTokens = prev ? Math.max(prev.tokens, tokens) : tokens;
        const nextTurns = Math.max(prev?.turns || 0, turnIds.size);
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
            const tracker = new StreamTelemetryTracker(reqPathname, promptTok);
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

        if (!isOtAQ7bTarget(url, body)) return res;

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
              const tracker = new StreamTelemetryTracker(reqPathname, promptTok);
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

    // 3. Same-origin Usage GraphQL proxy in MAIN world (preserves real Origin/Referer & cookies)
    let cachedMainXsrfToken: string | null = null;
    let cachedMainXsrfPrefix = '';

    async function fetchMainXsrfToken(cleanPrefix: string, forceRefresh: boolean): Promise<string> {
      if (!forceRefresh && cachedMainXsrfToken && cachedMainXsrfPrefix === cleanPrefix) {
        return cachedMainXsrfToken;
      }
      const res = await origFetch(`${cleanPrefix}/_/BardChatUi/graphql/xsrfToken`, {
        credentials: 'include',
      });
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
      cachedMainXsrfToken = token;
      cachedMainXsrfPrefix = cleanPrefix;
      return token;
    }

    async function executeMainUsageQuery(
      cleanPrefix: string,
      token: string,
      querySignature: string
    ): Promise<Response> {
      return origFetch(
        `${cleanPrefix}/_/BardChatUi/graphql/schemas/GEMINI_WEB_GRAPHQL/executeQuery`,
        {
          method: 'POST',
          credentials: 'include',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            'X-Framework-XSRF-Token': token,
          },
          body: JSON.stringify({
            querySignature,
            variables: {
              includeUsageLimits: true,
              g1Request: { entrypoints: ['GEMINI_USAGE_SETTINGS_UPGRADE_BANNER'] },
              workspaceRequest: { recommendationsForSurfaceRequests: [] },
            },
          }),
        }
      );
    }

    window.addEventListener('message', (event) => {
      if (event.source !== window || event.origin !== location.origin) return;
      const data = event.data;
      if (data && data.source === 'GWA_ISOLATED_BRIDGE' && data.kind === 'PING') {
        // Health check: proves the MAIN-world hooks are installed and alive
        postToIsolated('PONG', { at: Date.now() });
        return;
      }
      if (!data || data.source !== 'GWA_ISOLATED_BRIDGE' || data.kind !== 'FETCH_USAGE') return;
      const requestId = String(data.requestId || '');
      const querySignature = String(data.querySignature || '');
      const rawPrefix =
        (typeof data.prefix === 'string' && data.prefix) ||
        extractWizPrefix(win.WIZ_global_data) ||
        (location.pathname.match(/^(\/u\/\d+)/)?.[1] ?? '');
      const cleanPrefix = rawPrefix && rawPrefix.startsWith('/') ? rawPrefix : '';

      (async () => {
        try {
          let token = await fetchMainXsrfToken(cleanPrefix, false);
          let res = await executeMainUsageQuery(cleanPrefix, token, querySignature);
          if (res.status === 400 || res.status === 401 || res.status === 403) {
            token = await fetchMainXsrfToken(cleanPrefix, true);
            res = await executeMainUsageQuery(cleanPrefix, token, querySignature);
          }
          const text = await res.text();
          postToIsolated('FETCH_USAGE_RESULT', {
            requestId,
            ok: res.ok,
            status: res.status,
            text,
          });
        } catch (err) {
          postToIsolated('FETCH_USAGE_RESULT', {
            requestId,
            ok: false,
            status: 0,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      })();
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
