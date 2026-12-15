import { defineConfig } from 'wxt';

export default defineConfig({
  srcDir: 'src',
  modules: ['@wxt-dev/module-vue'],
  manifest: {
    name: 'Gemini Web Agent',
    description:
      'Gemini 网页版 Agent 控制台：多轮 Goal 续跑、任务模式思考等级解锁与防重置、实时 5h/周额度监控与重置自启、MCP 权限风控、看门狗防死循环与侧边栏人工介入 Review。',
    version: '1.0.0',
    permissions: [
      'storage',
      'alarms',
      'sidePanel',
      'notifications',
      'tabs',
      'scripting',
    ],
    host_permissions: [
      'https://gemini.google.com/*',
      'https://www.gstatic.com/*',
    ],
    action: {
      default_title: '打开 Gemini Web Agent 侧边栏',
    },
    side_panel: {
      default_path: 'sidepanel.html',
    },
  },
});
