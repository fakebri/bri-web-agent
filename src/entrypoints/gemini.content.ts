import { createApp } from 'vue';
import {
  clickApprovalDecision,
  collectDomObservation,
  collectHeartbeatObservation,
  discoverAvailableMcps,
  fillAndSendPrompt,
  findActiveApprovalCard,
  findRetryButton,
  forceFullTextOnNextHeartbeat,
  getApprovalButtonLabel,
  installGlobalSendInterceptor,
  isInTaskMode,
  openNewChat,
  resolveApprovalAllowButton,
  switchToTaskMode,
  updateNetworkContext,
  updateNetworkTps,
} from '../adapters/gemini-dom';
import { installThinkingLevelGuard } from '../adapters/thinking-guard';
import { installSlashCommandMenu } from '../adapters/slash-menu';
import {
  markMainBridgeSeen,
  markNetworkTelemetrySeen,
  runDomHealthCheck,
} from '../adapters/health';
import { parseUsageResponse } from '../adapters/usage-api';
import FloatingOverlay from '../components/FloatingOverlay.vue';
import baseStyleCss from './sidepanel/style.css?inline';
import overlayStyleCss from '../components/overlay.css?inline';
import {
  AgentConfig,
  BgToContentCommand,
  ContentToBgMessage,
  DEFAULT_CONFIG,
  TabModeOverrides,
} from '../core/types';
import { resolveEffectiveTabConfig } from '../core/state-machine';
import { getSkillLibrary } from '../core/skills';
import { loadConfig } from '../storage/store';

export default defineContentScript({
  matches: ['https://gemini.google.com/*'],
  runAt: 'document_idle',

  main() {
    let keepalivePort: chrome.runtime.Port | null = null;
    let liveConfig: AgentConfig = { ...DEFAULT_CONFIG };
    let liveTabOverrides: TabModeOverrides = {};
    let liveGoalActive = false;

    const LONG_CHAT_STYLE_ID = 'gwa-long-chat-perf-style';
    function applyLongChatPerfOpt(enabled: boolean) {
      const existing = document.getElementById(LONG_CHAT_STYLE_ID);
      if (enabled) {
        if (!existing) {
          const style = document.createElement('style');
          style.id = LONG_CHAT_STYLE_ID;
          style.textContent = `
            infinite-scroller conversation-container,
            .conversation-container,
            user-query,
            model-response {
              content-visibility: auto !important;
              contain-intrinsic-size: auto 320px !important;
            }
          `;
          (document.head || document.documentElement).appendChild(style);
        }
      } else if (existing) {
        existing.remove();
      }
    }

    loadConfig()
      .then((cfg) => {
        liveConfig = cfg;
        applyLongChatPerfOpt(Boolean(cfg.longChatPerfOpt));
      })
      .catch(() => {});

    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      if (changes.gwa_config_v1?.newValue) {
        liveConfig = Object.assign({}, DEFAULT_CONFIG, changes.gwa_config_v1.newValue);
        applyLongChatPerfOpt(Boolean(liveConfig.longChatPerfOpt));
      }
    });

    const slashMenu = installSlashCommandMenu(() => getSkillLibrary(liveConfig.customSkills));

    installGlobalSendInterceptor(() => resolveEffectiveTabConfig(liveConfig, liveTabOverrides), {
      isGoalActive: () => liveGoalActive,
      isSlashMenuOpen: () => slashMenu.isOpen(),
      onStartGoalCommand: async (goalText, modeOverrides, skillIds) => {
        const result = await chrome.runtime
          .sendMessage({
            type: 'CONTENT_START_GOAL_COMMAND',
            pathname: location.pathname,
            goalText,
            modeOverrides,
            skillIds,
          })
          .catch(() => undefined);
        return Boolean(result?.ok || result?.accepted);
      },
    });

    function sendToBg(msg: ContentToBgMessage) {
      try {
        chrome.runtime.sendMessage(msg).catch(() => {});
      } catch {}
    }

    // Keep background Service Worker warm while Gemini tab is open
    function connectPort() {
      try {
        keepalivePort = chrome.runtime.connect({ name: 'gwa-content-keepalive' });
        // (Re)connected: the service worker may have restarted and lost its text cache
        forceFullTextOnNextHeartbeat();
        keepalivePort.onDisconnect.addListener(() => {
          keepalivePort = null;
          window.setTimeout(connectPort, 3000);
        });
      } catch {}
    }
    connectPort();

    // 1. Thinking level & per-mode model lock guard (with bridge from MAIN world)
    const thinkingGuard = installThinkingLevelGuard({
      onPrefChanged: (pref) => {
        sendToBg({ type: 'CONTENT_THINKING_UPDATE', pref });
      },
      onModelLockChanged: (pref) => {
        sendToBg({ type: 'CONTENT_MODEL_LOCK_UPDATE', pref });
      },
      onModelsChanged: (models) => {
        sendToBg({ type: 'CONTENT_MODEL_CATALOG_UPDATE', models });
      },
    });
    window.postMessage({ source: 'GWA_ISOLATED_BRIDGE', kind: 'REQUEST_MODELS' }, location.origin);

    const pendingUsageRequests = new Map<
      string,
      (payload: { ok: boolean; status: number; text?: string; error?: string }) => void
    >();

    function fetchUsageViaMainWorld(
      querySignature: string,
      prefix?: string
    ): Promise<{ ok: boolean; data?: any; needsSignatureRotation?: boolean; error?: string }> {
      return new Promise((resolve) => {
        const requestId = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        const timer = window.setTimeout(() => {
          pendingUsageRequests.delete(requestId);
          resolve({ ok: false, error: '主世界额度查询超时（请刷新 Gemini 页面）' });
        }, 12_000);

        pendingUsageRequests.set(requestId, (payload) => {
          window.clearTimeout(timer);
          pendingUsageRequests.delete(requestId);
          if (!payload.ok) {
            resolve({
              ok: false,
              error: payload.error || `HTTP ${payload.status || 'ERR'}`,
            });
            return;
          }
          try {
            const rawText = String(payload.text || '')
              .trim()
              .replace(/^\)\]\}'\s*/, '');
            const parsed = parseUsageResponse(JSON.parse(rawText));
            if (parsed) {
              resolve({ ok: true, data: parsed });
            } else {
              resolve({ ok: false, needsSignatureRotation: true, error: '接口未返回用量数据' });
            }
          } catch (err) {
            resolve({
              ok: false,
              needsSignatureRotation: true,
              error: err instanceof Error ? err.message : '解析用量数据失败',
            });
          }
        });

        window.postMessage(
          {
            source: 'GWA_ISOLATED_BRIDGE',
            kind: 'FETCH_USAGE',
            requestId,
            querySignature,
            prefix: prefix || '',
          },
          location.origin
        );
      });
    }

    let lastFastHeartbeatAt = 0;

    window.addEventListener('message', (event) => {
      if (event.source !== window || event.origin !== location.origin) return;
      const data = event.data;
      if (!data || data.source !== 'GWA_MAIN_BRIDGE') return;
      markMainBridgeSeen();
      if (data.kind === 'CONTEXT_TELEMETRY' || data.kind === 'TPS_UPDATE') {
        markNetworkTelemetrySeen();
      }
      if (data.kind === 'HEADER_THINKING_LEVEL' && typeof data.payload === 'number') {
        thinkingGuard.notifyHeaderLevel(data.payload);
      } else if (data.kind === 'MODEL_CATALOG' && Array.isArray(data.payload)) {
        thinkingGuard.updateModelCatalog(data.payload);
      } else if (data.kind === 'WIZ_PREFIX' && typeof data.payload === 'string') {
        sendToBg({ type: 'CONTENT_REPORT_WIZ_PREFIX', prefix: data.payload });
      } else if (data.kind === 'FETCH_USAGE_RESULT' && data.payload?.requestId) {
        const cb = pendingUsageRequests.get(String(data.payload.requestId));
        if (cb) cb(data.payload);
      } else if (data.kind === 'CONTEXT_TELEMETRY' && data.payload) {
        const p = data.payload;
        updateNetworkContext(
          String(p.pathname || location.pathname),
          Number(p.tokens) || 0,
          Number(p.turns) || 0
        );
      } else if (data.kind === 'TPS_UPDATE' && data.payload) {
        updateNetworkTps(data.payload);
        const now = Date.now();
        if (now - lastFastHeartbeatAt >= 450) {
          lastFastHeartbeatAt = now;
          pushHeartbeat();
        }
      }
    });

    // 2. Heartbeat DOM snapshot to background every 1s
    function pushHeartbeat() {
      try {
        const obs = collectHeartbeatObservation();
        sendToBg({ type: 'CONTENT_HEARTBEAT', obs });
      } catch {}
    }

    pushHeartbeat();
    window.setInterval(pushHeartbeat, 1000);

    // Also push ping over keepalive port every 20s
    window.setInterval(() => {
      try {
        keepalivePort?.postMessage({ type: 'PING', ts: Date.now() });
      } catch {}
    }, 20_000);

    let sending: string | null = null;
    // 3. Handle commands from background Service Worker
    chrome.runtime.onMessage.addListener((msg: BgToContentCommand, _sender, sendResponse) => {
      if (!msg || typeof msg !== 'object') return false;

      if ('pathname' in msg && msg.pathname !== location.pathname) {
        sendResponse({ ok: false, error: 'PATH_CHANGED' });
        return false;
      }
      if (msg.type === 'CMD_CANCEL_SEND') {
        if (sending === msg.operationId) sending = null;
        sendResponse({ ok: true });
        return false;
      }
      if (msg.type === 'CMD_GET_OBS') {
        sendResponse(collectDomObservation());
        return false;
      }

      if (msg.type === 'CMD_SWITCH_TASK_MODE') {
        const switched = switchToTaskMode();
        sendResponse({ ok: switched });
        return false;
      }

      if (msg.type === 'CMD_NEW_CHAT') {
        const ok = openNewChat();
        sendResponse({ ok });
        return false;
      }

      if (msg.type === 'CMD_SYNC_TAB_STATE') {
        liveTabOverrides = msg.overrides || {};
        liveGoalActive = Boolean(msg.goalActive);
        sendResponse({ ok: true });
        return false;
      }

      if (msg.type === 'CMD_FILL_AND_SEND') {
        if (sending) {
          sendResponse({ ok: false, error: 'BUSY' });
          return false;
        }
        sending = msg.operationId;
        fillAndSendPrompt(
          msg.text,
          msg.mcpMention,
          msg.autoPickMention,
          () =>
            sending === msg.operationId &&
            location.pathname === msg.pathname &&
            (!msg.taskOnly || isInTaskMode())
        )
          .finally(() => {
            if (sending === msg.operationId) sending = null;
          })
          .then((res) => sendResponse(res))
          .catch((err) =>
            sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) })
          );
        return true; // async
      }

      if (msg.type === 'CMD_CLICK_APPROVAL') {
        const allowAction = msg.allowAction || 'allow_once';
        const card = findActiveApprovalCard();
        const targetBtn =
          card && card.id === msg.promptId
            ? msg.decision === 'allow'
              ? resolveApprovalAllowButton(card, allowAction)
              : card.denyBtn
            : null;
        const clickedLabel = targetBtn ? getApprovalButtonLabel(targetBtn) : undefined;
        clickApprovalDecision(msg.decision, msg.promptId, msg.pathname, allowAction)
          .then((ok) => sendResponse(ok && clickedLabel ? { ok, clickedLabel } : { ok }))
          .catch(() => sendResponse({ ok: false }));
        return true;
      }

      if (msg.type === 'CMD_CLICK_RETRY') {
        const btn = findRetryButton();
        if (btn) {
          btn.click();
          sendResponse({ ok: true });
        } else {
          sendResponse({ ok: false });
        }
        return false;
      }

      if (msg.type === 'CMD_FETCH_USAGE_FALLBACK') {
        fetchUsageViaMainWorld(msg.querySignature, msg.prefix)
          .then((res) => sendResponse(res))
          .catch((err) =>
            sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) })
          );
        return true; // async
      }

      if (msg.type === 'CMD_HEALTH_CHECK') {
        // Ping the MAIN-world script first so the bridge check reflects its current state
        // (its startup messages may predate this content script's listener).
        try {
          window.postMessage({ source: 'GWA_ISOLATED_BRIDGE', kind: 'PING' }, location.origin);
        } catch {}
        window.setTimeout(() => {
          try {
            sendResponse({ ok: true, report: runDomHealthCheck() });
          } catch (err) {
            sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
          }
        }, 400);
        return true; // async
      }

      if (msg.type === 'CMD_DISCOVER_MODELS') {
        thinkingGuard
          .discoverModels()
          .then((models) => sendResponse({ ok: models.length > 0, models }))
          .catch(() => sendResponse({ ok: false, models: [] }));
        return true;
      }

      if (msg.type === 'CMD_DISCOVER_MCPS') {
        discoverAvailableMcps()
          .then((res) => sendResponse(res))
          .catch((err) =>
            sendResponse({
              ok: false,
              tools: [],
              error: err instanceof Error ? err.message : String(err),
            })
          );
        return true; // async
      }

      return false;
    });

    // 4. Mount in-page Shadow DOM floating pill + drawer overlay
    function mountFloatingOverlay() {
      const HOST_ID = 'gwa-floating-overlay-host';
      const existing = document.getElementById(HOST_ID);
      if (existing) existing.remove();

      const host = document.createElement('div');
      host.id = HOST_ID;
      const shadow = host.attachShadow({ mode: 'open' });

      const styleEl = document.createElement('style');
      styleEl.textContent = `${baseStyleCss}\n${overlayStyleCss}`;
      shadow.appendChild(styleEl);

      const mountEl = document.createElement('div');
      shadow.appendChild(mountEl);

      (document.documentElement || document.body).appendChild(host);
      createApp(FloatingOverlay).mount(mountEl);
    }

    // Mount when the page is idle so the overlay never competes with Gemini's own startup work
    // (the drawer itself is only rendered on demand via v-if when expanded).
    const ric = (
      window as Window & {
        requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      }
    ).requestIdleCallback;
    if (typeof ric === 'function') {
      ric(() => mountFloatingOverlay(), { timeout: 2000 });
    } else {
      window.setTimeout(mountFloatingOverlay, 300);
    }
  },
});
