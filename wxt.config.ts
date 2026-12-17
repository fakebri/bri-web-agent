import { defineConfig } from 'wxt';

export default defineConfig({
  srcDir: 'src',
  modules: ['@wxt-dev/module-vue'],
  manifest: ({ browser }) => {
    const isFirefox = browser === 'firefox';
    const basePermissions = ['storage', 'alarms', 'notifications', 'tabs', 'scripting'];

    return {
      name: 'Gemini Web Agent',
      description:
        'Gemini 网页版 Agent 控制台：多轮 Goal 续跑、任务模式思考等级解锁与防重置、实时 5h/周额度监控与重置自启、MCP 权限风控、看门狗防死循环与侧边栏人工介入 Review。',
      version: '1.0.0',
      permissions: isFirefox ? basePermissions : [...basePermissions, 'sidePanel'],
      host_permissions: ['https://gemini.google.com/*', 'https://www.gstatic.com/*'],
      action: {
        default_title: '打开 Gemini Web Agent 侧边栏',
      },
      commands: {
        'pause-goal': {
          suggested_key: { default: 'Alt+Shift+P' },
          description: '暂停当前 Gemini 标签页的 Goal',
        },
        'resume-goal': {
          suggested_key: { default: 'Alt+Shift+R' },
          description: '继续当前 Gemini 标签页的 Goal',
        },
        'stop-all-goals': {
          suggested_key: { default: 'Alt+Shift+S' },
          description: '全局急停：停止所有未结束的 Goal',
        },
      },
      ...(isFirefox
        ? {
            sidebar_action: {
              default_title: 'Gemini Web Agent',
              default_panel: 'sidepanel.html',
            },
            browser_specific_settings: {
              gecko: {
                id: 'gemini-web-agent@local.dev',
                strict_min_version: '128.0',
              },
            },
          }
        : {
            side_panel: {
              default_path: 'sidepanel.html',
            },
          }),
    };
  },
});
