import { SELECTORS } from './selectors';
import {
  findTaskModeButtons,
  getEditorElement,
  getSendButton,
  getStopButton,
  isModeButtonSelected,
  isVisible,
} from './gemini-dom';
import type { HealthCheckItem, HealthLevel, HealthReport } from '../core/types';
import { IS_STORE_BUILD } from '../core/build-flags';

export type { HealthCheckItem, HealthLevel, HealthReport };

/**
 * Page health self-check: tells the user exactly which integration point broke after a Gemini
 * redesign (selectors, MAIN-world hooks, network telemetry) instead of silent misbehaviour.
 */

let mainBridgeSeenAt = 0;
let networkTelemetrySeenAt = 0;

/** Call whenever a message from the MAIN-world script arrives. */
export function markMainBridgeSeen(): void {
  mainBridgeSeenAt = Date.now();
}

/** Call whenever network telemetry (TPS / context) arrives from the MAIN-world hooks. */
export function markNetworkTelemetrySeen(): void {
  networkTelemetrySeenAt = Date.now();
}

function ago(ts: number): string {
  if (!ts) return '从未';
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return `${s} 秒前`;
  const m = Math.round(s / 60);
  return m < 60 ? `${m} 分钟前` : `${Math.round(m / 60)} 小时前`;
}

function firstVisibleMatching(selectors: string[]): string | null {
  for (const sel of selectors) {
    const nodes = document.querySelectorAll(sel);
    for (const n of nodes) {
      if (isVisible(n)) return sel;
    }
  }
  return null;
}

export function runDomHealthCheck(): HealthReport {
  const items: HealthCheckItem[] = [];
  const add = (id: string, label: string, level: HealthLevel, detail: string) =>
    items.push({ id, label, level, detail });

  const root = document.querySelector(SELECTORS.chatRoot);
  add(
    'chat_root',
    '聊天区域',
    root ? 'ok' : 'fail',
    root ? `命中 <${root.tagName.toLowerCase()}>` : `未找到：${SELECTORS.chatRoot}`
  );

  const editor = getEditorElement();
  add(
    'editor',
    '输入框',
    editor ? 'ok' : 'fail',
    editor ? '可见且可编辑' : '未找到可见输入框（自动续跑无法填入提示词）'
  );

  const send = getSendButton();
  const stop = getStopButton();
  add(
    'send_button',
    '发送 / 停止按钮',
    send || stop ? 'ok' : editor ? 'warn' : 'fail',
    send
      ? '发送按钮可见'
      : stop
        ? '停止按钮可见（生成中）'
        : '未找到（输入为空时按钮可能隐藏，可输入一个字再测）'
  );

  const { taskBtn, chatBtn } = findTaskModeButtons();
  add(
    'task_toggle',
    '任务 / 对话模式切换',
    taskBtn || chatBtn ? 'ok' : 'warn',
    taskBtn
      ? `任务按钮已找到（${isModeButtonSelected(taskBtn) ? '当前已选中' : '当前未选中'}）`
      : chatBtn
        ? '仅找到对话按钮'
        : '未找到切换按钮（将回退到页面特征判断任务模式）'
  );

  const responses = root
    ? root.querySelectorAll(
        'model-response, [data-test-id="model-response"], [data-testid="vega-assistant-turn-stack"]'
      ).length
    : 0;
  const fallback =
    root && responses === 0 ? root.querySelectorAll(SELECTORS.modelResponseNodes).length : 0;
  add(
    'responses',
    '模型回复节点',
    responses > 0 ? 'ok' : fallback > 0 ? 'warn' : 'warn',
    responses > 0
      ? `模型回复节点 × ${responses}`
      : fallback > 0
        ? `仅命中备用选择器 × ${fallback}`
        : '当前对话没有回复（新对话属正常）'
  );

  const modeBtn = document.querySelector(SELECTORS.modeMenuButton);
  add(
    'mode_menu',
    '模型 / 思考等级菜单',
    modeBtn && isVisible(modeBtn) ? 'ok' : 'warn',
    modeBtn ? '已找到' : `未找到：${SELECTORS.modeMenuButton}（思考等级记忆可能失效）`
  );

  const busy = firstVisibleMatching(SELECTORS.busyIndicators);
  add('busy', '生成状态指示', 'ok', busy ? `当前命中 ${busy}` : '当前空闲');

  add(
    'main_bridge',
    '页面主世界脚本',
    mainBridgeSeenAt ? 'ok' : 'fail',
    mainBridgeSeenAt
      ? `最近通信 ${ago(mainBridgeSeenAt)}`
      : IS_STORE_BUILD
        ? '未收到主世界脚本消息（思考等级同步 / 网络遥测可能失效，请刷新页面）'
        : '未收到主世界脚本消息（devmode / 思考等级解锁 / 网络遥测可能失效，请刷新页面）'
  );

  add(
    'net_telemetry',
    '网络流遥测（TPS / 上下文）',
    networkTelemetrySeenAt ? 'ok' : 'warn',
    networkTelemetrySeenAt
      ? `最近数据 ${ago(networkTelemetrySeenAt)}`
      : '尚未捕获流式响应（发送一条消息后再测；仍无数据说明接口地址可能已变更）'
  );

  return { checkedAt: Date.now(), url: location.href, items };
}
