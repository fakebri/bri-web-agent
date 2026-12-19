# 评审附录 · 本地行为回放

对应 [项目评审与实施计划](./review-2026-12-19.md)，基线 `b57a445`。这是一次性诊断脚本，打印观察值，退出成功只表示回放跑完。它不属于现有的 104 个测试。修复时请把关键观察值改成对预期行为的断言，再并入测试套件。

## 运行

在已安装依赖的仓库根目录，用 PowerShell 7 执行下列命令。脚本在单独的 Node 进程内运行，使用仓库的 TypeScript、模块解析钩子和 happy-dom。模拟的标签页、存储、通知和额度接口都在内存中，未加载浏览器扩展，也不会操作真实会话。

```powershell
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$doc = Get-Content -Raw -Encoding utf8 -LiteralPath docs/review-replay.md
$scriptText = [regex]::Match($doc, '(?s)`{3}js\r?\n(.*?)\r?\n`{3}').Groups[1].Value
$scriptText | node --import ./tests/ts-loader.mjs --input-type=module
```

## 如何读结果

- DOM 样本使用虚构的 `REVIEW_MARKER` 规则。先比较卡片数据和全文的判定，再比较两张卡片的标识及实际被点击的按钮。没有发送监听器的输入框用来区分事件派发和提交成功。
- 纯引擎部分只测结算结果。四次连续出现完成词是构造的输入序列，不代表真实模型的输出频率。
- 字节数使用 UTF-8 JSON。依次打印端口初始全量、单次 RPC 全量、订阅后的降级补丁以及按订阅直接构造的单份快照。最后一项是比较基准。
- 后台以十个互相独立的模拟标签页起步，共享两项队列。1 检查修改方案，2 模拟审批按钮点击失败，3 验收通过后触发延时队列，4 模拟断网和切换对话，5 检查审批顺序，6 模拟失联，7 和 8 检查通用继续，9 处于生成中，10 在发送前的第二次观测处等待急停。输出中的 `CMD_FILL_AND_SEND` 表示后台下发了发送请求。最后重用 6 测试额度正常重置后首条消息的内容。
- 回放直接调用后台事件和 RPC，跳过 Vue 与真实浏览器事件传输。定时器和模拟时间只用于控制先后顺序。它无法验证真实网页的按钮布局、权限提示、网络格式或浏览器调度延迟。

## 脚本

```js
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
registerHooks({
  load(url, context, next) {
    if (url.endsWith('.ts') && !url.includes('node_modules'))
      return {
        format: 'module',
        shortCircuit: true,
        source: ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
          compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext },
        }).outputText,
      };
    return next(url, context);
  },
});
const { DEFAULT_CONFIG: cfg } = await import('./src/core/types.ts');
const { createInitialSession, snapshotGoalSpec } = await import('./src/core/state-machine.ts');
const { buildGoalReportMarkdown } = await import('./src/core/report.ts');
const { settleTurn } = await import('./src/core/engine/goal-engine.ts');

// DOM 与纯引擎
const dom = (await import('./tests/helpers/dom-env.ts')).installDomEnv();
const { findActiveApprovalCard, clickApprovalDecision, fillAndSendPrompt } =
  await import('./src/adapters/gemini-dom.ts');
const { evaluateToolApproval } = await import('./src/core/permission-guard.ts');
function setCard(txt) {
  dom.setHtml(
    '<div role="dialog"><h2>read_file</h2><div>' +
      txt +
      '</div><button>始终允许</button><button>允许</button><button>拒绝</button></div>'
  );
  return findActiveApprovalCard();
}
const A = setCard('A'.repeat(4100) + ' REVIEW_MARKER');
const policy = { ...cfg, approvalBlacklist: 'REVIEW_MARKER' };
console.log(
  'card',
  A.rawText.length,
  'adapter',
  evaluateToolApproval(A.toolName, A.summary, policy, [], A.rawText).action,
  'full',
  evaluateToolApproval(A.toolName, A.summary, policy, [], document.body.innerText).action
);
const B = setCard('A'.repeat(4100) + ' B');
console.log('id same', A.id === B.id);
document.body.addEventListener('click', (e) => console.log('click', e.target.textContent));
console.log(clickApprovalDecision('allow'));
dom.setHtml('<textarea aria-label="input"></textarea>');
console.log(
  'no listener',
  await fillAndSendPrompt('mock prompt', '', false),
  document.querySelector('textarea').value
);
const s = { ...createInitialSession(1, '', ''), currentRound: 1 };
for (let i = 1; i <= 4; i++) {
  s.currentRound = i;
  console.log(
    'budget',
    i,
    settleTurn(s, { ...cfg, maxRounds: 1 }, '[GOAL_DONE]', '[GOAL_DONE]').kind
  );
}
console.log(
  'no signal',
  settleTurn(
    s,
    { ...cfg, maxRounds: 1, requireHumanReviewOnDone: false },
    'unfinished',
    'unfinished'
  )
);

// 五标签页冷启动的 JSON 体积
{
  const { createSnapshotHub } = await import('./src/background/snapshot-hub.ts');
  const sessions = new Map();
  const g = {
    config: cfg,
    activeTabId: 1,
    usage: {},
    availableMcps: [],
    thinking: null,
    queueAutoRun: false,
    goalQueue: [],
  };
  for (let i = 1; i <= 5; i++)
    sessions.set(i, {
      ...createInitialSession(i, '', 'mock'),
      goalSpec: snapshotGoalSpec(cfg),
      lastModelText: 'x'.repeat(10000),
      timeline: Array.from({ length: 60 }, (_, n) => ({
        ts: n,
        round: n,
        kind: 'send',
        text: 'x'.repeat(180),
      })),
      logs: Array.from({ length: 30 }, () => ({
        ts: '12:34:56',
        level: 'info',
        msg: 'x'.repeat(80),
      })),
      tps: { samples: Array(40).fill(50) },
    });
  const hub = createSnapshotHub(
      () => g,
      () => sessions
    ),
    size = (x) => Buffer.byteLength(JSON.stringify(x)),
    p = { sender: { tab: { id: 1 } }, postMessage: (m) => console.log(m.type, size(m)) };
  hub.addPort(p);
  console.log('rpc', size(hub.buildFullSnapshot()));
  hub.subscribe(p, [1]);
  const { toSessionView, toLiteSessionView } = await import('./src/background/snapshot-hub.ts');
  console.log(
    'scoped',
    size({
      ...g,
      sessions: Object.fromEntries(
        [...sessions].map(([i, s]) => [i, i === 1 ? toSessionView(s) : toLiteSessionView(s)])
      ),
    })
  );
}
// 运行仓库的后台入口，外部依赖换成本地模拟对象。
let percentage = null;
function quotaResponse() {
  if (percentage === null) return [{ result: { ok: false, error: 'offline' } }];
  const pools = [
    {
      poolType: 'GXU_FIVE_HOURLY',
      percentageUsed: percentage,
      gxu: { windowRefreshesAt: new Date(Date.now() + 60000).toISOString() },
    },
  ];
  const data = { viewer: { if_can_see_usage_limits: { rpcs: { getUsageInfo: { pools } } } } };
  return [{ result: { ok: true, text: JSON.stringify({ data }) } }];
}
const pause = (ms) => new Promise((r) => setTimeout(r, ms)),
  obs = (pathname = '/app/A', patch = {}) => ({
    pathname,
    url: 'https://gemini.google.com' + pathname,
    title: 'mock',
    isTaskMode: true,
    isGenerating: false,
    latestResponseCount: 0,
    latestResponseText: '',
    ...patch,
  });
const base = {
  ...cfg,
  desktopNotify: false,
  initialGoal: 'GLOBAL',
  globalAutoApproval: false,
  cooldownSec: 1,
};
const spec = snapshotGoalSpec({
  ...base,
  initialGoal: 'A',
  orchestratorParallelMode: true,
  planFirstMode: true,
});
const pendingApproval = { id: 'first', toolName: 'read_file', summary: 'mock' };
const init = (id, patch) => ({
  ...createInitialSession(id, obs().url, 'mock'),
  status: 'paused',
  goalSpec: { ...spec },
  tabOverrides: { orchestratorParallelMode: true, planFirstMode: true },
  lockedPath: '/app/A',
  verifiedTaskPath: '/app/A',
  isTaskMode: true,
  currentRound: 1,
  ...patch,
});
const sessions = {
  1: init(1, { status: 'pending_plan' }),
  2: init(2, { status: 'waiting_approval', pendingApproval }),
  3: init(3, { status: 'pending_review' }),
  4: init(4, { status: 'waiting_quota' }),
  5: init(5, { status: 'waiting_gen' }),
  6: init(6, { status: 'idle', goalSpec: null }),
  7: init(7, { status: 'pending_plan' }),
  8: init(8, { status: 'stopped', goalSpec: null }),
  9: init(9, { status: 'idle', goalSpec: null }),
  10: init(10, { status: 'idle', goalSpec: null }),
};
const data = {
  gwa_config_v1: base,
  gwa_runtime_sessions_v1: sessions,
  gwa_usage_cache_v1: { fetchedAt: Date.now() - 20 * 60000, fiveHourly: { percentageUsed: 1 } },
  gwa_goal_queue_v1: {
    items: [
      { id: 'a', text: 'NEXT' },
      { id: 'b', text: 'OTHER' },
    ],
    autoRun: true,
  },
};
const area = {
  async get(key) {
    return { [key]: structuredClone(data[key]) };
  },
  async set(p) {
    Object.assign(data, structuredClone(p));
  },
};
const evt = () => ({
  addListener(fn) {
    this.fire = fn;
  },
});
const calls = [];
const targets = Object.keys(sessions).map((k) => ({ id: +k, url: obs().url }));
const tabObs = {
  4: obs('/app/B'),
  5: obs('/app/B', { approvalPrompt: pendingApproval }),
  6: null,
  9: obs('/app/A', { isGenerating: true, latestResponseText: 'unrelated' }),
  10: obs(),
};
let unlock, signal;
const reached = new Promise((r) => (signal = r));
const hold = new Promise((r) => (unlock = r));
globalThis.defineBackground = (f) => f();
globalThis.chrome = {
  storage: { session: area, local: area },
  runtime: { onConnect: evt(), onMessage: evt() },
  tabs: {
    onRemoved: evt(),
    onActivated: evt(),
    query: async () => targets,
    sendMessage: async (id, msg) => {
      calls.push([id, msg.type, msg.text?.slice(0, 25)]);
      if (msg.type === 'CMD_GET_OBS') {
        if (id === 10 && calls.filter(([i, t]) => i === 10 && t === msg.type).length === 2) {
          signal();
          await hold;
        }
        return id in tabObs ? tabObs[id] : obs();
      }
      return { ok: id !== 2 };
    },
  },
  alarms: { onAlarm: evt(), create() {}, clear: async () => true },
  scripting: { executeScript: async () => quotaResponse() },
  notifications: {},
  commands: { onCommand: evt() },
};
globalThis.fetch = () => {
  throw Error('disabled');
};
await import('./src/entrypoints/background.ts');
const rpc = (type, tabId, extra = {}) =>
  new Promise((r) => chrome.runtime.onMessage.fire({ type, tabId, ...extra }, {}, r));
const snap = () => rpc('PANEL_GET_SNAPSHOT');
const get = async (id) => (await snap()).sessions[id];
const beat = async (id) => {
  chrome.runtime.onMessage.fire(
    { type: 'CONTENT_HEARTBEAT', obs: tabObs[id] },
    { tab: { id } },
    () => {}
  );
  await pause(20);
};
await snap();
await pause(20);
await rpc('PANEL_PLAN_DECISION', 1, { decision: 'revise', feedback: 'fix' });
console.log('revise planApproved', (await get(1)).planApproved);
console.log(
  'failed click',
  await rpc('PANEL_APPROVAL_DECISION', 2, { decision: 'allow_session' }),
  (await get(2)).sessionAllowList,
  (await get(2)).pendingApproval,
  (await get(2)).status
);
await chrome.alarms.onAlarm.fire({ name: 'gwa_quota_wake_4' });
console.log(
  'wake offline',
  (await snap()).usage.error,
  (await get(4)).status,
  (await get(4)).lockedPath
);
await beat(5);
console.log(
  'wrong path approval',
  (await get(5)).status,
  calls.filter(([id]) => id === 5)
);
console.log(
  'queue disconnected',
  await rpc('PANEL_QUEUE_START_NEXT', 6),
  (await snap()).goalQueue.map((g) => g.text)
);
await rpc('PANEL_RESUME_GOAL', 7);
console.log(
  'resume pending_plan',
  (await get(7)).goalSpec.initialGoal,
  (await get(7)).goalSpec.orchestratorParallelMode,
  (await get(7)).planApproved
);
await rpc('PANEL_RESUME_GOAL', 8);
console.log('resume stopped', (await get(8)).status);
await rpc('PANEL_START_GOAL', 9);
console.log('busy initial', (await get(9)).currentRound, (await get(9)).status);
await rpc('PANEL_REVIEW_DECISION', 3, { decision: 'accept' });
console.log(
  'report',
  buildGoalReportMarkdown(await get(3), base)
    .split('## 初始目标')[1]
    ?.slice(0, 10)
);
const starting = rpc('PANEL_START_GOAL', 10);
await reached;
await rpc('PANEL_STOP_ALL');
console.log('during stop', (await get(10)).status);
unlock();
await starting;
await pause(3300);
console.log(
  'after stop',
  (await get(10)).status,
  (await get(3)).status,
  calls.filter(([id, t]) => t === 'CMD_FILL_AND_SEND')
);

// 第 6 个模拟标签页重新连接。第一轮先被额度拦下，再返回新额度。
tabObs[6] = obs();
percentage = 0.99;
await rpc('PANEL_REFRESH_USAGE');
await rpc('PANEL_START_GOAL', 6);
console.log('first round', (await get(6)).status, (await get(6)).currentRound);
percentage = 0.05;
const clock = Date.now;
Date.now = () => clock() + 81000;
await chrome.alarms.onAlarm.fire({ name: 'gwa_quota_wake_6' });
await pause(1300);
console.log(
  'first prompt after reset',
  calls.filter(([i, t]) => i === 6 && t === 'CMD_FILL_AND_SEND')
);
process.exit(0);
```
