# Privacy Policy — Bri Web Agent

_Last updated: 2026-12-19_

Bri Web Agent is an unofficial browser extension that adds local workflow automation, quota monitoring, skill management, and tool-approval guardrails to `https://gemini.google.com`.

## 中文说明

- **不收集、不上传、不出售个人数据**：开发者没有后端服务器，不接入任何统计/埋点/广告 SDK，不会将你的对话内容、账号信息、本地配置、Skill 或导出报告发送到开发者或任何第三方。
- **仅在本地存储的数据（`chrome.storage`）**：
  - 用户偏好设置（工作流预设、轮次/超时阈值、项目路径与规范文件名、模型/思考等级偏好、审批黑白名单、自定义 Skill）。
  - 当前会话状态与运行日志/任务队列（用于刷新或重启后恢复）。
  - 最近一次从你自己的 Gemini 页面读取到的额度缓存。
- **网络访问范围**：
  - `https://gemini.google.com/*`：仅在你已登录的 Gemini 会话内读取页面状态、额度查询与执行用户主动触发的指令。
  - `https://www.gstatic.com/*`：仅在额度查询签名失效时，只读拉取静态前端资源文本以正则匹配最新的查询签名（**不执行任何远程脚本**）。
  - `https://api.github.com/repos/fakebri/bri-web-agent/releases/latest`：**仅限 GitHub 手动下载版**用于检查新版本；商店构建版（`STORE_BUILD=1`）已完全移除此请求。
  - `https://api.github.com/repos/fakebri/gemini-web-skills/git/trees/main?recursive=1` 与 `https://raw.githubusercontent.com/fakebri/gemini-web-skills/main/*`：**仅限 GitHub 手动下载版**用于动态发现并同步仓库内的 `SKILL.md` 预设文本（**不执行任何远程脚本**）；商店构建版（`STORE_BUILD=1`）已完全移除此请求。
- **权限说明**：
  - `storage`：在浏览器本地保存配置、Skill、队列与会话恢复状态。
  - `alarms`：定时刷新额度、超时巡检与额度重置后唤醒。
  - `notifications`：在任务完成、等待人工验收、权限审批或额度触顶时发送桌面通知。
  - `tabs`：识别并切换到对应的 Gemini 标签页，确保操作作用于正确的对话。
  - `scripting`：在已打开的 Gemini 标签页主世界发起同源额度查询。
  - `sidePanel`（仅 Chrome/Edge）：提供原生侧边栏控制台。
- **数据删除**：卸载扩展或清除浏览器扩展数据即可永久删除全部本地数据；导出报告（Markdown）仅在你点击导出按钮时保存到本机。
- **联系与反馈**：如有隐私或安全疑问，请通过 [GitHub Issues](https://github.com/fakebri/bri-web-agent/issues) 联系。

## English Summary

- **No data collection or sale**: Bri Web Agent has no developer backend, analytics, telemetry, or advertising SDKs. No conversation text, account credentials, settings, custom skills, or exported reports are ever transmitted to the developer or third parties.
- **Local storage only (`chrome.storage`)**: Preferences, workflow presets, custom skills, approval rules, local session recovery state, task queue, logs, and the latest quota cache stay strictly on your device.
- **Network requests**:
  - `https://gemini.google.com/*`: Interacts solely with your authenticated Gemini Web session to display status and run actions you initiate.
  - `https://www.gstatic.com/*`: Read-only static text fetch used only when rotating the quota query signature (`UsagePageQuery`). **No remote code is ever executed** (no `eval`, no `new Function`, no script injection).
  - `https://api.github.com/repos/fakebri/bri-web-agent/releases/latest`: Used **only** in direct GitHub Releases builds for update checks. Completely disabled and compiled out in store builds (`STORE_BUILD=1`).
  - `https://api.github.com/repos/fakebri/gemini-web-skills/git/trees/main?recursive=1` and `https://raw.githubusercontent.com/fakebri/gemini-web-skills/main/*`: Used **only** in direct GitHub Releases builds to dynamically discover and sync `SKILL.md` texts from the repository (**no remote code is ever executed**). Completely disabled and compiled out in store builds (`STORE_BUILD=1`).
- **Permissions**:
  - `storage`: Persist local settings, skills, queue, and session recovery state.
  - `alarms`: Periodic quota refresh, stall watchdog ticks, and quota-reset wake-up.
  - `notifications`: Desktop alerts for goal completion, review gates, approval requests, and quota pauses.
  - `tabs`: Identify and focus Gemini tabs so actions always target the intended conversation.
  - `scripting`: Run the same-origin quota fetch inside an open Gemini tab's main world.
  - `sidePanel` (Chrome/Edge only): Render the native browser side panel UI.
- **Data deletion**: All locally stored data is deleted when you remove the extension or clear extension storage.
- **Contact**: Report privacy or security questions via [GitHub Issues](https://github.com/fakebri/bri-web-agent/issues).
