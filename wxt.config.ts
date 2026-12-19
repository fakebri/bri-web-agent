import { readFileSync } from 'node:fs';
import { defineConfig } from 'wxt';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as {
  version: string;
};

const ICONS = {
  16: 'icon/16.png',
  32: 'icon/32.png',
  48: 'icon/48.png',
  128: 'icon/128.png',
};

function isStoreMode(mode: string): boolean {
  return mode === 'store' || process.env.STORE_BUILD === '1';
}

export default defineConfig({
  srcDir: 'src',
  modules: ['@wxt-dev/module-vue'],
  vite: ({ command, mode }) => ({
    define: {
      __STORE_BUILD__: JSON.stringify(isStoreMode(mode)),
      ...(command === 'build' ? { 'process.env.NODE_ENV': JSON.stringify('production') } : {}),
    },
  }),
  manifest: ({ browser, mode }) => {
    const isFirefox = browser === 'firefox';
    const isStoreBuild = isStoreMode(mode);
    const basePermissions = ['storage', 'alarms', 'notifications', 'tabs', 'scripting'];

    return {
      name: 'Bri Web Agent',
      description:
        'Gemini 网页版 Agent 控制台：多轮 Goal 续跑、任务模式思考等级解锁与防重置、实时 5h/周额度监控与重置自启、MCP 权限风控、看门狗防死循环与侧边栏人工介入 Review。',
      version: pkg.version,
      icons: ICONS,
      permissions: isFirefox ? basePermissions : [...basePermissions, 'sidePanel'],
      host_permissions: ['https://gemini.google.com/*', 'https://www.gstatic.com/*'],
      action: {
        default_title: '打开 Bri Web Agent 侧边栏',
        default_icon: ICONS,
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
              default_title: 'Bri Web Agent',
              default_panel: 'sidepanel.html',
              default_icon: ICONS,
            },
            browser_specific_settings: {
              gecko: {
                id: 'bri-web-agent@local.dev',
                strict_min_version: isStoreBuild ? '140.0' : '128.0',
                data_collection_permissions: {
                  required: ['none'],
                },
              },
              ...(isStoreBuild
                ? {
                    gecko_android: {
                      strict_min_version: '142.0',
                    },
                  }
                : {}),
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
