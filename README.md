# Gemini Web Agent (Chrome Extension MV3 · WXT + Vue 3 + TS)

将原有的三个油猴脚本（Goal 自动续跑、任务模式思考等级解锁 & `/devmode`、实时 5h/周额度监控）整合重构为模块化 **Chrome MV3 扩展**，并补齐 P0 无人值守与人工介入（Human-in-the-Loop）能力。

## 核心能力一览

1. **网络与协议拦截层 (`main-world.content.ts`)**
   - `document_start` + `world: 'MAIN'` 抢先补丁 `WIZ_global_data` 解锁 `/devmode`（含 `hl=en` 重定向与 `Ctrl+Alt+D` 快捷键）。
   - 拦截 `otAQ7b` 的 `fetch` 与 `XMLHttpRequest` 响应，解锁 Task 模式下的思考等级（低/中/高）。
   - 嗅探 `x-goog-ext-525001261-jspb` 请求头思考等级并通知隔离层防重置。
2. **抗休眠调度大脑 (`background.ts`)**
   - 按 `tabId` 独立托管多个 Gemini 标签页的 Agent 状态机，支持侧边栏总览与一键急停。
   - Content Script 长连接保活 + `chrome.alarms` 兜底，避免后台标签页 `setInterval` 节流。
   - **额度重置自动唤醒**：5h 用量达到阈值进入 `waiting_quota`，自动读取 `windowRefreshesAt` 注册 `chrome.alarms`，窗口刷新后自动恢复续跑。
3. **P0 无人值守保护 (`permission-guard.ts` + `watchdog.ts`)**
   - **MCP 权限审批与风控**：白名单自动放行、高危正则拦截暂停（`rm -rf`、`git push --force`、`DROP` 等）、未知工具按策略交由人工审批（放行一次 / 加入会话白名单 / 拒绝）。
   - **异常与假死看门狗**：检测页面错误横幅自动点重试、检测长时间无输出假死。
   - **死循环熔断（Loop Breaker）**：基于最近多轮回复的 n-gram Jaccard 相似度检测原地打转，自动注入反思纠偏指令；连续超限则自动暂停。
4. **人工介入 Review 工作台 (`sidepanel/`)**
   - **中途插话 / 下轮纠偏（Mid-Flight Steering）**：生成过程中随时填入一次性纠偏指令，本轮结束后优先插队发出。
   - **步进模式（Step Mode）**：每 N 轮暂停或命中 `[PLAN_READY]` 暂停等待人工审查。
   - **二段防偷懒验证 + 人工验收闸门（Review Gate）**：首次命中 `[GOAL_DONE]` 可自动追发验证指令要求贴出测试/diff 证据，完工后进入 `pending_review` 等待确认收工或附意见打回重跑。

## 快速开始

```bash
# 1. 安装依赖（推荐 pnpm，也可使用 npm）
pnpm install

# 2. 开发模式（自动拉起已加载扩展的 Chrome 窗口，支持热更新）
pnpm dev

# 3. 构建生产包（产物在 .output/chrome-mv3/）
pnpm build
```

构建完成后，在主力 Chrome 打开 `chrome://extensions/` → 开启「开发者模式」→ 点击「加载已解压的扩展程序」→ 选择 `.output/chrome-mv3` 目录即可。

点击工具栏上的扩展图标即可在右侧展开原生 Side Panel 控制台。

## 目录结构

```text
src/
├── adapters/
│   ├── selectors.ts        # 集中收口所有 Gemini 页面 DOM 选择器（唯一易损层）
│   ├── gemini-dom.ts       # 输入框、@MCP点选、状态检测、工具确认卡片操作
│   ├── thinking-guard.ts   # 思考等级记忆与静默自动还原
│   └── usage-api.ts        # GraphQL 额度查询与持久化签名自愈
├── core/
│   ├── types.ts            # 全局强类型与跨上下文消息协议
│   ├── permission-guard.ts # MCP 工具审批白名单/黑名单策略引擎
│   ├── watchdog.ts         # 错误横幅、假死超时与死循环相似度检测
│   └── state-machine.ts    # Goal 状态机、步进、纠偏、验证与验收流转
├── storage/
│   └── store.ts            # chrome.storage.local 持久化封装
├── components/             # Side Panel Vue 3 子组件
└── entrypoints/
    ├── main-world.content.ts
    ├── gemini.content.ts
    ├── background.ts
    └── sidepanel/
```

## 维护提示

如果后续 Gemini 网页改版导致按钮或卡片识别异常，只需检查并更新 `src/adapters/selectors.ts` 中的选择器配置，无需修改状态机和界面代码。
