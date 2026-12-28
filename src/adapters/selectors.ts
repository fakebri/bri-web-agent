/**
 * 所有 Gemini 网页版 DOM 选择器集中管理于此。
 * 同时兼容新版 Luminous/Islands (React + Base UI + Lexical) 与旧版 Angular DOM。
 * 若未来 Google 前端改版导致识别失败，优先检查并更新本文件即可。
 */
export const SELECTORS = {
  chatRoot:
    '[data-test-id="chat-container"], [data-chat-container], [data-testid="chat-split-transcript-column"], chat-window-content, infinite-scroller, main',
  taskToggleScope: 'chat-spark-toggle, gem-segmented-button-row, [role="tablist"]',

  taskDomHints: [
    '[data-test-id="remy-plan-pill"]',
    '[data-testid="remy-plan-pill"]',
    '[data-test-id="remy-scheduled-task-chip"]',
    '[data-testid="remy-scheduled-task-chip"]',
    '[data-testid="subagent-browser-collapsed-pill"]',
    '[data-test-id="subagent-browser-collapsed-pill"]',
    '[data-testid="vega-activity-spark"]',
    'remy-task-card',
    '.remy-task-card',
    'remy-plan-pill',
    '.remy-plan-pill',
    'spark-thinking-steps',
    '.spark-thinking-container',
    'spark-waiting-for-user-banner',
    '.final-response-body',
    '.final-response-header',
    '.final-response-footer',
    '.goal-status-container',
    'mat-icon[fonticon="agent_mode_2"]',
    'mat-icon[data-mat-icon-name="agent_mode_2"]',
    '[class*="remy-task"]',
    '[class*="goal-status"]',
    '[class*="oxygen-"]',
    '[class*="spark-turn"]',
  ],

  editors: [
    '[data-test-id="prompt-input"][contenteditable="true"]',
    '[data-test-id="prompt-input"]',
    'rich-textarea .ql-editor[contenteditable="true"]',
    'div.ql-editor[contenteditable="true"]',
    'div[role="textbox"][contenteditable="true"]',
    'rich-textarea textarea',
    'textarea[aria-label]',
  ],
  inputContainers: 'input-area-v2, .input-area-container, [data-test-id="chat-container"] form',

  stopButtons: [
    'button[data-test-id="stop-button"]',
    '[data-test-id="stop-button"]',
    'button.send-button.stop',
    'button[aria-label*="停止"]',
    'button[aria-label*="Stop"]',
  ],

  sendButtons: [
    'button[data-test-id="send-button"]',
    'button.send-button:not(.stop)',
    'button[aria-label*="发送"]',
    'button[aria-label*="Send"]',
  ],

  busyIndicators: [
    '[data-testid="vega-typing-bubble"]',
    '[data-testid="vega-typing-dots"]',
    '[data-test-id="code-block-streaming-indicator"]',
    '[data-testid="code-block-streaming-indicator"]',
    '.skeleton-loading-container',
    'bard-avatar-thinking',
    '[aria-busy="true"]',
    'mat-progress-bar',
    'mat-progress-spinner',
    'mat-spinner',
    '.response-container-header .loading',
    '[class*="thinking-indicator"]',
  ],

  // Subagent / background task cards in Gemini Task Mode
  subagentCards: [
    '[data-testid="subagent-browser-collapsed-pill"]',
    '[data-test-id="subagent-browser-collapsed-pill"]',
    '[data-testid="vega-activity-spark"]',
    'remy-subagents-status-row',
    '.subagents-status-row',
    'remy-task-card',
    '[class*="subagent"]',
    '[class*="sub-agent"]',
    '[class*="background-task"]',
    '[class*="task-card"]',
    '[class*="agent-card"]',
    '[class*="goal-status"]',
  ],

  subagentSpinners: [
    '[data-testid="vega-typing-dots"]',
    '[data-testid="vega-typing-bubble"]',
    'thinking-dots-animation',
    'mat-progress-spinner',
    'mat-spinner',
    'mat-progress-bar',
    '[role="progressbar"]',
    '[aria-busy="true"]',
    '.spinner',
    '.loading',
    '.in-progress',
    '[class*="spinner"]',
    '[class*="loading-indicator"]',
  ],

  modelResponseNodes:
    '[data-test-id="model-response"], [data-testid="vega-assistant-turn-stack"], model-response, .model-response-container, .final-response-body, remy-task-card, message-content, .response-content, .markdown',

  sentQueries:
    'user-query, [data-test-id="user-query"], .user-query-container, [data-test-id="user-prompt-bubble"], [data-testid="vega-user-bubble"]',
  userQueryAncestor:
    'user-query, [data-test-id="user-query"], .user-query-container, .query-content, [data-test-id="user-prompt-bubble"], [data-testid="vega-user-bubble"]',

  mentionContainers:
    '#at-mentions-v2-panel, at-mentions-menu-v2, .cdk-overlay-container, [role="listbox"], [role="menu"]',

  mentionItems:
    '[id^="at-mentions-v2-item-"], [role="option"], [role="menuitem"], mat-option, gem-menu-item, button, li',

  // Thinking level & model selector UI
  modeMenuButton:
    'button[data-test-id="bard-mode-menu-button"], [data-test-id="bard-mode-menu-button"]',
  modePillLabel: '[data-test-id="logo-pill-label-container"]',
  modelOptionItems:
    'gem-menu-item[data-test-id^="bard-mode-option-"], [role="menuitemradio"][data-test-id^="bard-mode-option-"], [data-test-id^="bard-mode-option-"]',
  thinkingSubmenuTrigger:
    'gem-menu-item[value="thinking_level"], gem-menu-item[jslog^="323337;"], [role="menuitem"][value="thinking_level"]',
  thinkingOptionItems:
    'gem-menu-item[role="menuitemradio"][jslog^="323336;"], [role="menuitemradio"][jslog^="323336;"]',

  // Error banners & retry buttons
  errorBanners: [
    '[data-testid="vega-error-bubble"]',
    '[data-test-id="vega-error-bubble"]',
    '.error-message',
    '.response-error',
    '[data-test-id="error-banner"]',
    'mat-snack-bar-container',
    '.snackbar-container',
    '[role="alert"]',
  ],

  // MCP / Tool approval cards (covering dialog modals & inline task confirmation cards)
  approvalContainers: [
    '[role="dialog"]',
    'mat-dialog-container',
    '[data-testid*="elicitation"]',
    '[data-test-id*="elicitation"]',
    '[class*="confirmation"]',
    '[class*="approval"]',
    '[class*="permission"]',
    '[class*="tool-call"]',
    'remy-task-card',
    '[data-test-id="model-response"]',
  ],

  // New chat navigation buttons (used by context handoff)
  newChatButtons: [
    '[data-test-id="new-chat-button"] button',
    '[data-test-id="new-chat-button"]',
    'a[href$="/app"]',
  ],
};
