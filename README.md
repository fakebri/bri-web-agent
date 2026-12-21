# Bri Web Agent

[![GitHub stars](https://img.shields.io/github/stars/fakebri/bri-web-agent?style=social)](https://github.com/fakebri/bri-web-agent)

给 Gemini 网页版（`gemini.google.com`）用的浏览器扩展，支持 **Chrome / Edge / Firefox**。

把多轮 Goal 自动续跑、斜杠命令、多智能体编排、额度监控、MCP 审批风控和任务模式思考等级解锁整合进一个小巧的浮窗和侧边栏里。

> 推荐配合 [Desktop Commander Remote MCP](https://desktopcommander.app/help/getting-started/connect-to-gemini) 使用，以使用网页版额度实现近似本机 Agent 的能力。
>
> 推荐 Skill：[gemini-web-skills](https://github.com/fakebri/gemini-web-skills)

## 界面预览

<table>
  <tr>
    <td align="center" width="33%">
      <img src="docs/images/overlay-usage.png" alt="额度与速度监控" /><br />
      <sub>5h / 7天额度与实时速度</sub>
    </td>
    <td align="center" width="33%">
      <img src="docs/images/overlay-goal.png" alt="Goal Workflow" /><br />
      <sub>Goal 多轮续跑与 Workflow</sub>
    </td>
    <td align="center" width="33%">
      <img src="docs/images/overlay-modes.png" alt="执行模式" /><br />
      <sub>按标签页独立切换执行模式</sub>
    </td>
  </tr>
</table>

<p align="center">
  <img src="docs/images/slash-menu.png" alt="任务模式斜杠命令" width="520" /><br />
  <sub>任务模式输入框输入 <code>/</code> 唤出斜杠命令（支持组合，如 <code>/goal /plan /multi</code>）</sub>
</p>

## 功能

- **Goal Workflow**：设定目标后自动多轮推进，内置「极速直跑 / 标准开发 / 并行攻坚 / 无人值守」四套预设，支持方案确认、交叉验收、人工介入、任务队列与 Markdown 报告导出。
- **模式、斜杠命令与 Skill**：支持按标签页独立配置多智能体并行、独立验收与启用 Skill；支持内置预设及本地 `.md` / `.txt` 自定义 Skill 导入导出；输入框打 `/` 可唤出 `/skill:` 命令，任务模式下还可组合 `/plan`、`/multi`、`/verify`、`/goal`。
- **额度与上下文监控**：悬浮胶囊实时显示 5 小时 / 7 天额度与重置时间、流式输出速度（TPS）和上下文占用；触达阈值自动暂停，刷新后自动恢复。
- **工具审批与项目上下文**：MCP 工具调用支持白名单放行与高危命令拦截（支持桌面通知直接放行/拒绝）；可配置项目地址与规范文件，新对话首轮自动带入。
- **任务模式与模型增强**：支持任务模式与对话模式分别锁定模型、任务模式思考等级同步与防重置、异常自动重试与死循环检测；GitHub 发行版额外支持 `Ctrl+Alt+D` 切换 `/devmode` 与新版本自动检测。

## 安装

### 方式一：下载发布包

前往 [Releases](https://github.com/fakebri/bri-web-agent/releases) 下载对应浏览器的 `.zip` 并解压：

- **Chrome**：打开 `chrome://extensions/` → 开启「开发者模式」→「加载已解压的扩展程序」→ 选择解压目录。
- **Edge**：打开 `edge://extensions/` → 开启「开发人员模式」→「加载解压缩的扩展」→ 选择解压目录。
- **Firefox**：打开 `about:debugging#/runtime/this-firefox` →「临时载入附加组件」→ 选择解压目录中的 `manifest.json`。

### 方式二：从源码构建

需要 Node.js 20+ 与 `pnpm`：

```bash
pnpm install
pnpm build:all          # 构建 Chrome / Edge / Firefox（GitHub 发行版）到 .output/
pnpm zip:all            # 打包三端 .zip（GitHub 发行版）到 .output/
pnpm zip:store:all      # 打包商店版 .zip（关闭自更新与 /devmode 改写）
```

> 说明：商店版（`STORE_BUILD=1`）会移除 GitHub Releases 自更新检测及 `/devmode` 内部开关改写，详见 [PRIVACY.md](PRIVACY.md) 与 [docs/store-submission.md](docs/store-submission.md)。

构建产物位于 `.output/chrome-mv3`、`.output/edge-mv3` 和 `.output/firefox-mv2`，按上面的步骤加载即可。

## 基本用法

1. 打开 [gemini.google.com](https://gemini.google.com)，页面右上角会出现悬浮状态胶囊，点击展开控制面板；点击浏览器工具栏图标可打开侧边栏。
2. **日常对话（任务模式）**：直接在输入框输入 `/` 唤出命令菜单，例如：
   - `/plan 帮我设计缓存层改造方案`（本轮只读出方案，不直接改代码）
   - `/multi 并行排查前端和接口报错`（拆分给子 Agent 并行处理）
   - `/goal /verify 修复登录超时问题并补齐测试`（直接启动多轮 Goal 并开启验收）
3. **长任务（Goal）**：切到「Goal」标签，选一个 Workflow 预设、填好目标点「开始 Goal」即可；支持在侧边栏查看日志、随时插话纠偏或导出执行报告。
4. **项目上下文**：在「工具」标签里填好项目地址和规范文档名（如 `CLAUDE.md`），每次开新对话会自动附带。

### 快捷键

可在 `chrome://extensions/shortcuts` 或 `edge://extensions/shortcuts` 中修改：

| 快捷键            | 作用                              |
| ----------------- | --------------------------------- |
| `Alt + Shift + P` | 暂停当前标签页的 Goal             |
| `Alt + Shift + R` | 继续当前标签页的 Goal             |
| `Alt + Shift + S` | 全局急停（停止所有标签页的 Goal） |
| `Ctrl + Alt + D`  | 切换 Gemini `/devmode`            |

## 开发

```bash
pnpm dev            # Chrome 开发模式
pnpm dev:edge       # Edge 开发模式
pnpm dev:firefox    # Firefox 开发模式
pnpm test           # 运行单元测试
pnpm ci             # lint + format + typecheck + test + build
```

如果 Gemini 网页改版导致按钮或状态识别失效，可以在面板中点击「运行自检」定位，再更新 `src/adapters/selectors.ts`。
