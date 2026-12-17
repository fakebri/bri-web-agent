# Gemini Web Agent (Chrome / Edge MV3 · WXT + Vue 3 + TS)

将原有的油猴脚本（Goal 自动续跑、任务模式思考等级解锁 & `/devmode`、实时 5h/周额度监控）整合重构为模块化 **MV3 浏览器扩展**（同时支持 Chrome、Edge、Firefox），并补齐无人值守保护与人工介入（Human-in-the-Loop）能力。

## 核心能力一览

1. **网络与协议拦截层 (`main-world.content.ts`)**
   - `document_start` + `world: 'MAIN'` 抢先补丁 `WIZ_global_data` 解锁 `/devmode`（含 `hl=en` 重定向与 `Ctrl+Alt+D` 快捷键）。
   - 拦截 `otAQ7b` 的 `fetch` 与 `XMLHttpRequest` 响应，解锁 Task 模式下的思考等级（低/中/高）。
   - 嗅探 `x-goog-ext-525001261-jspb` 请求头思考等级并通知隔离层防重置，同时被动统计流式 TPS 与上下文 token 估算。
2. **抗休眠调度大脑 (`background.ts` + `src/background/` + `src/core/engine/`)**
   - **每标签页独立配置锁定**：开始 Goal 时冻结目标、轮次、关键词、提示词与编排配置到该会话，修改全局配置不会串扰其他正在运行的标签页；验收打回顺延的轮次也仅作用于当前会话。
   - **真实时间冷却与串行队列**：冷却倒计时按墙钟时间触发（后台标签页不再被浏览器节流拖慢），同一标签页的心跳、定时任务与面板操作严格串行，消除重入竞态。
   - **差量快照推送与 DOM 观测瘦身**：`snapshot-hub` 仅推送变更字段，页内浮窗按标签页订阅；内容脚本采用 `MutationObserver` 脏标记缓存与心跳文本去重。
   - **5h + 周额度双重保护与重置自动唤醒**：任一额度池触达阈值即休眠并按较晚的 `windowRefreshesAt` 注册 `chrome.alarms`，窗口刷新后自动恢复续跑。
3. **P0 无人值守保护 (`permission-guard.ts` + `watchdog.ts`)**
   - **MCP 权限审批与风控**：白名单自动放行、加固高危黑名单拦截（`rm -rf`/`-fr`/`--recursive`、`find -delete`、`git push --force`/`+branch`、`shutil.rmtree`、`curl | bash`、PowerShell 破坏性命令等）；shell 类工具的「本会话白名单」限定到命令开头且拒绝串联符号，可在面板逐条撤销。
   - **桌面通知快捷审批**：待审批通知自带「放行一次」「拒绝」按钮，点击通知主体直接聚焦对应标签页（不支持按钮的浏览器自动降级）。
   - **异常、假死与死循环看门狗**：错误横幅自动点重试、假死自动刷新自愈、n-gram Jaccard 相似度检测死循环并自动注入反思纠偏指令。
4. **人工介入、长任务与可观测性 (`sidepanel/` + `FloatingOverlay.vue`)**
   - **先出计划 / 中途插话 / 步进模式 / 交叉验收**：支持 `[PLAN_READY]` 方案门禁、生成中排队纠偏、每 N 轮暂停、`[GOAL_DONE]` → `[VERIFIED_DONE]` 独立验证与人工验收闸门。
   - **上下文满自动交接（实验，默认关闭）**：达到 token 阈值后自动让模型输出交接摘要（`[HANDOFF_READY]`），开启新对话并注入摘要无缝接力。
   - **Goal 队列**：支持多目标排队、调整顺序与完成后自动接续。
   - **时间线与 Markdown 报告导出**：记录每轮发送、审批、看门狗、交接与停止事件，一键导出 `.md` 执行报告。
   - **页面健康自检**：一键检测输入框、发送键、模式切换、回复节点、主世界脚本通信、网络遥测与额度接口状态，改版后秒定位。
   - **全局快捷键**：`Alt+Shift+P` 暂停、`Alt+Shift+R` 继续、`Alt+Shift+S` 全局急停（可在 `edge://extensions/shortcuts` 或 `chrome://extensions/shortcuts` 自定义）。

## 快速开始

```bash
# 1. 安装依赖（推荐 pnpm，也可使用 npm）
pnpm install

# 2. 开发模式
pnpm dev            # Chrome
pnpm dev:edge       # Edge

# 3. 构建生产包
pnpm build          # 同时构建 Chrome (.output/chrome-mv3) 与 Edge (.output/edge-mv3)
pnpm build:chrome   # 仅 Chrome
pnpm build:edge     # 仅 Edge

# 4. 质量检查
pnpm lint           # ESLint 检查
pnpm format         # Prettier 格式化
pnpm format:check   # Prettier 格式校验
pnpm typecheck      # vue-tsc 类型检查
pnpm test           # Node 原生单元测试（含 happy-dom DOM fixture 测试）
pnpm ci             # 完整 CI 流水线
```

构建完成后：

- **Edge**：打开 `edge://extensions/` → 开启「开发人员模式」→ 点击「加载解压缩的扩展」→ 选择 `.output/edge-mv3` 目录（更新后点「重新加载」并刷新已打开的 Gemini 页面）。
- **Chrome**：打开 `chrome://extensions/` → 开启「开发者模式」→ 点击「加载已解压的扩展程序」→ 选择 `.output/chrome-mv3` 目录。

点击工具栏上的扩展图标即可在右侧展开原生 Side Panel 控制台，也可直接使用 Gemini 页面右下角悬浮控制条。

## 目录结构

```text
src/
├── adapters/
│   ├── selectors.ts        # 集中收口所有 Gemini 页面 DOM 选择器（唯一易损层）
│   ├── gemini-dom.ts       # 输入框、@MCP点选、新对话导航、状态检测、观测缓存与心跳去重
│   ├── health.ts           # 页面健康自检（选择器 + 主世界桥接 + 遥测）
│   ├── thinking-guard.ts   # 思考等级记忆与静默自动还原
│   └── usage-api.ts        # GraphQL 额度查询与持久化签名自愈
├── background/
│   ├── snapshot-hub.ts     # 差量化、按端口订阅的快照推送中心
│   └── usage-service.ts    # 5h/周额度主世界轮询与签名自愈服务
├── core/
│   ├── engine/
│   │   └── goal-engine.ts  # 纯函数结算引擎（完成/门禁/死循环/上下文交接）
│   ├── types.ts            # 全局强类型与跨上下文消息协议
│   ├── state-machine.ts    # Goal 会话状态、配置锁定、周额度保护、Todo/时间线工具
│   ├── goal-queue.ts       # Goal 队列纯函数操作
│   ├── report.ts           # Goal 执行报告 Markdown 生成器
│   ├── serial-queue.ts     # 按标签页串行任务队列与心跳合并
│   ├── permission-guard.ts # MCP 工具审批白名单/黑名单/会话命令头规则引擎
│   └── watchdog.ts         # 死循环相似度检测
├── storage/
│   └── store.ts            # chrome.storage.local / session 持久化封装
├── composables/
│   └── usePanelController.ts # Side Panel 与浮窗共享的状态订阅、配置防抖与报告导出
├── components/             # Vue 3 子组件（含 GoalQueueCard、HealthCheckCard 等）
└── entrypoints/
    ├── main-world.content.ts
    ├── gemini.content.ts
    ├── background.ts
    └── sidepanel/
tests/
├── fixtures/               # 脱敏 Gemini 页面 HTML 样本（DOM 适配层回归测试用）
├── helpers/                # happy-dom 测试环境封装
└── *.test.ts               # 核心逻辑、风控、并发、推送、队列、报告与 DOM 单元测试
```

## 维护提示

如果后续 Gemini 网页改版导致按钮或卡片识别异常，先在侧边栏或浮窗点「运行自检」定位失效项，再更新 `src/adapters/selectors.ts` 中的选择器配置与 `tests/fixtures/` 样本即可，无需修改状态机和界面代码。
