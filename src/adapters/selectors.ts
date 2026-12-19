/**
 * 所有 Gemini 网页版 DOM 选择器集中管理于此。
 * 若未来 Google 前端改版导致识别失败，优先检查并更新本文件即可。
 */
export const SELECTORS = {
  chatRoot: 'chat-window-content, infinite-scroller, main',
  taskToggleScope: 'chat-spark-toggle, gem-segmented-button-row',

  taskDomHints: [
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
    'rich-textarea .ql-editor[contenteditable="true"]',
    'div.ql-editor[contenteditable="true"]',
    'div[role="textbox"][contenteditable="true"]',
    'rich-textarea textarea',
    'textarea[aria-label]',
  ],
  inputContainers: 'input-area-v2, .input-area-container',

  stopButtons: [
    'button.send-button.stop',
    'button[data-test-id="stop-button"]',
    'button[aria-label*="停止"]',
    'button[aria-label*="Stop"]',
  ],

  sendButtons: [
    'button.send-button:not(.stop)',
    'button[data-test-id="send-button"]',
    'button[aria-label*="发送"]',
    'button[aria-label*="Send"]',
  ],

  busyIndicators: [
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
    'model-response, .model-response-container, .final-response-body, remy-task-card, message-content, .response-content, .markdown',

  sentQueries: 'user-query, .user-query-container',
  userQueryAncestor: 'user-query, .user-query-container, .query-content',

  mentionContainers: 'at-mentions-menu-v2, .cdk-overlay-container, [role="listbox"], [role="menu"]',

  mentionItems: '[role="option"], [role="menuitem"], mat-option, gem-menu-item, button, li',

  // Thinking level & model selector UI
  modeMenuButton: 'button[data-test-id="bard-mode-menu-button"]',
  modePillLabel: '[data-test-id="logo-pill-label-container"]',
  modelOptionItems:
    'gem-menu-item[data-test-id^="bard-mode-option-"], [role="menuitemradio"][data-test-id^="bard-mode-option-"]',
  thinkingSubmenuTrigger:
    'gem-menu-item[value="thinking_level"], gem-menu-item[jslog^="323337;"], [role="menuitem"][value="thinking_level"]',
  thinkingOptionItems:
    'gem-menu-item[role="menuitemradio"][jslog^="323336;"], [role="menuitemradio"][jslog^="323336;"]',

  // Error banners & retry buttons
  errorBanners: [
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
    '[class*="confirmation"]',
    '[class*="approval"]',
    '[class*="permission"]',
    '[class*="tool-call"]',
    'remy-task-card',
  ],

  // New chat navigation buttons (used by context handoff)
  newChatButtons: [
    '[data-test-id="new-chat-button"] button',
    '[data-test-id="new-chat-button"]',
    'a[href$="/app"]',
  ],
};
