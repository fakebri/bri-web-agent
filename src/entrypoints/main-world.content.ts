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
              if (Array.isArray(pair) && String(pair[0]).toLowerCase() === 'x-goog-ext-525001261-jspb') {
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

    // Hook fetch
    const origFetch = window.fetch;
    if (typeof origFetch === 'function') {
      window.fetch = async function (input: RequestInfo | URL, init?: RequestInit) {
        inspectFetchHeaders(input, init);
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url || '';
        const body = init?.body;
        const res = await origFetch.apply(this, arguments as any);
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
      const listenerMap = new WeakMap<XMLHttpRequest, WeakMap<EventListenerOrEventListenerObject, any>>();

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
      return origFetch(`${cleanPrefix}/_/BardChatUi/graphql/schemas/GEMINI_WEB_GRAPHQL/executeQuery`, {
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
      });
    }

    window.addEventListener('message', (event) => {
      if (event.source !== window) return;
      const data = event.data;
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
