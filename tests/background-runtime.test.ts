import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONFIG, type DomObservation, type TabSessionState } from '../src/core/types';
import { createInitialSession, snapshotGoalSpec } from '../src/core/state-machine';
import { buildGoalReportMarkdown } from '../src/core/report';

const pathname = '/app/A';
const url = 'https://gemini.google.com' + pathname;
const base = {
  ...DEFAULT_CONFIG,
  initialGoal: 'global',
  globalAutoApproval: false,
  desktopNotify: false,
  cooldownSec: 1,
  quotaGuardPct: 0,
  weeklyQuotaGuardPct: 0,
};
const spec = snapshotGoalSpec({
  ...base,
  initialGoal: 'personal',
  planFirstMode: true,
  orchestratorParallelMode: true,
});
const start = { type: 'PANEL_START_GOAL', tabId: 1, pathname };
const queued = { ...start, type: 'PANEL_QUEUE_START_NEXT', itemId: 'q' };
const stop = { type: 'PANEL_STOP_ALL' };
const resume = { type: 'PANEL_RESUME_GOAL', tabId: 1 };

function event() {
  let fn: (...args: any[]) => any;
  return {
    addListener(cb: typeof fn) {
      fn = cb;
    },
    fire(...args: any[]) {
      return fn(...args);
    },
  };
}
let version = 0;
async function harness(
  opts: { state?: Partial<TabSessionState>; config?: Partial<typeof base>; auto?: boolean } = {}
) {
  const initial = {
    ...createInitialSession(1, url, 'mock'),
    isTaskMode: true,
    lockedPath: pathname,
    runId: 'run',
    goalSpec: spec,
    decisionId: 'gate',
    currentRound: 1,
    ...opts.state,
  };
  const data: Record<string, any> = {
    gwa_config_v1: { ...base, ...opts.config },
    gwa_runtime_sessions_v1: opts.state ? { 1: initial } : {},
    gwa_goal_queue_v1: { items: [{ id: 'q', text: 'queued', createdAt: 1 }], autoRun: !!opts.auto },
  };
  const area = {
    async get(k: string) {
      return { [k]: structuredClone(data[k]) };
    },
    async set(p: object) {
      Object.assign(data, structuredClone(p));
    },
  };
  const calls: any[] = [];
  const obs: Partial<DomObservation> = {
    pathname,
    url,
    title: 'mock',
    isTaskMode: true,
    isGenerating: false,
    latestResponseCount: 0,
    latestResponseText: '',
    runningSubagentsCount: 0,
  };
  const env = {
    obs,
    active: 1,
    quota: 0.05,
    otherAccount: false,
    quotaReads: [] as number[],
    failQuota: false,
    disconnected: false,
    send: { ok: true } as { ok: boolean; error?: string },
    approval: true,
    hold: undefined as undefined | ((cmd: any) => Promise<void>),
  };
  const chrome = {
    storage: { local: area, session: area },
    tabs: {
      onActivated: event(),
      onUpdated: event(),
      onRemoved: event(),
      async query() {
        if (env.otherAccount)
          return [
            { id: 2, url: 'https://gemini.google.com/u/2/app', active: true },
            { id: 1, url: obs.url, active: false },
          ];
        return [{ id: env.active, url: obs.url, active: true }];
      },
      async sendMessage(id: number, cmd: any) {
        calls.push({ ...cmd, id });
        await env.hold?.(cmd);
        if (env.disconnected) return null;
        if (cmd.type === 'CMD_GET_OBS') return { ...obs };
        if (cmd.type === 'CMD_FILL_AND_SEND') return env.send;
        if (cmd.type === 'CMD_CLICK_APPROVAL') return { ok: env.approval };
        return { ok: true };
      },
    },
    windows: { onFocusChanged: event() },
    alarms: { onAlarm: event(), create() {}, async clear() {} },
    commands: {
      onCommand: event(),
      async getAll() {
        return [{ name: 'stop-all-goals', shortcut: 'Alt+Shift+S' }];
      },
    },
    notifications: { onButtonClicked: event(), clear() {} },
    runtime: { onConnect: event(), onMessage: event() },
    scripting: {
      async executeScript({ target }: { target: { tabId: number } }) {
        env.quotaReads.push(target.tabId);
        if (env.failQuota) return [{ result: { ok: false, error: 'offline' } }];
        const pools = [
          {
            poolType: 'GXU_FIVE_HOURLY',
            percentageUsed: env.quota,
            gxu: { windowRefreshesAt: new Date(Date.now() + 60000).toISOString() },
          },
        ];
        return [
          {
            result: {
              ok: true,
              text: JSON.stringify({
                data: {
                  viewer: { if_can_see_usage_limits: { rpcs: { getUsageInfo: { pools } } } },
                },
              }),
            },
          },
        ];
      },
    },
  };
  Object.assign(globalThis, { chrome, defineBackground: (fn: () => void) => fn() });
  await import('../src/entrypoints/background.ts?v=' + ++version);
  const rpc = (message: object) =>
    new Promise<any>((resolve) => chrome.runtime.onMessage.fire(message, {}, resolve));
  const snap = () => rpc({ type: 'PANEL_GET_SNAPSHOT' });
  const read = async (): Promise<TabSessionState> => (await snap()).sessions[1];
  const alarm = (name = 'gwa_tick_fallback') => chrome.alarms.onAlarm.fire({ name });
  const flush = () => new Promise<void>((r) => setImmediate(r));
  const sent = () => calls.filter((x) => x.type === 'CMD_FILL_AND_SEND');
  await snap();
  await flush();
  return { rpc, read, snap, calls, sent, env, chrome, alarm, flush, data };
}

test('background: active tab follows navigation and health reports missing bindings', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = await harness();
  h.env.active = 2;
  h.chrome.tabs.onUpdated.fire(2, { status: 'complete' }, { active: true });
  await h.flush();
  assert.equal((await h.snap()).activeTabId, 2);
  const res = await h.rpc({ type: 'PANEL_HEALTH_CHECK', tabId: 2 });
  assert.equal(res.report.items.find((i: any) => i.id === 'shortcuts').level, 'warn');
});

test('background: revision stays unapproved and stale decisions do nothing', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = await harness({ state: { status: 'pending_plan' } });
  assert.equal((await h.rpc(resume)).ok, false);
  const revise = { type: 'PANEL_PLAN_DECISION', decision: 'revise', decisionId: 'gate', tabId: 1 };
  await h.rpc(revise);
  assert.equal((await h.read()).planApproved, false);
  assert.equal((await h.rpc({ ...revise, decision: 'approve' })).ok, false);
  assert.equal(h.sent().length, 1);
  assert.match(h.sent()[0].text, /暂勿修改/);
});

test('background: failed/expired approval never grants access or clears the request', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = {
    id: 'now',
    toolName: 'read_file',
    summary: 'read',
    matchedRule: 'manual',
    riskLevel: 'unknown' as const,
    detectedAt: 1,
  };
  const h = await harness({ state: { status: 'waiting_approval', pendingApproval: pending } });
  const msg = {
    type: 'PANEL_APPROVAL_DECISION',
    decision: 'allow_session',
    tabId: 1,
    promptId: 'old',
  };
  h.chrome.notifications.onButtonClicked.fire('gwa-approval:1:old', 0);
  await h.flush();
  assert.equal((await h.rpc(msg)).ok, false);
  assert.ok(!h.calls.some((x) => x.type === 'CMD_CLICK_APPROVAL'));
  h.env.approval = false;
  assert.equal((await h.rpc({ ...msg, promptId: 'now' })).ok, false);
  assert.deepEqual((await h.read()).sessionAllowList, []);
  assert.equal((await h.read()).pendingApproval?.id, 'now');
  h.env.approval = true;
  await h.rpc({ ...msg, promptId: 'now' });
  assert.deepEqual((await h.read()).sessionAllowList, ['read_file']);
});

test('background: conversation identity is checked before approvals or resume', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = await harness({
    state: { status: 'waiting_gen', planApproved: true, sessionAllowList: ['read_file'] },
  });
  h.env.obs.pathname = '/app/B';
  h.env.obs.approvalPrompt = { id: 'new', summary: 'read', toolName: 'read_file' };
  await h.alarm();
  assert.equal((await h.read()).status, 'paused');
  assert.equal((await h.rpc(resume)).ok, false);
  assert.equal((await h.read()).lockedPath, pathname);
  assert.deepEqual((await h.read()).sessionAllowList, []);
  assert.ok(!h.calls.some((x) => x.type === 'CMD_CLICK_APPROVAL'));
});

test('background: stop all cancels delayed advance, preserving the report and queue', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1700000000000 });
  const h = await harness({ state: { status: 'pending_review' }, auto: true });
  await h.rpc({ type: 'PANEL_REVIEW_DECISION', tabId: 1, decision: 'accept', decisionId: 'gate' });
  const s = await h.read();
  assert.equal(s.status, 'completed');
  assert.equal(s.startPending, true);
  assert.match(buildGoalReportMarkdown(s, base), /personal/);
  await h.rpc(stop);
  assert.equal((await h.read()).startPending, false);
  t.mock.timers.tick(4000);
  await h.flush();
  assert.equal(h.sent().length, 0);
  assert.equal((await h.snap()).goalQueue.length, 1);
});

test('background: emergency stop invalidates an awaiting start and queued starts', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = await harness();
  const wait = Promise.withResolvers<void>();
  let n = 0;
  h.env.hold = async (cmd) => {
    if (cmd.type === 'CMD_GET_OBS' && ++n === 2) await wait.promise;
  };
  const starting = h.rpc(start);
  await h.flush();
  assert.equal(n, 2);
  const second = h.rpc(start);
  await h.flush();
  await h.rpc(stop);
  wait.resolve();
  await Promise.all([starting, second]);
  assert.equal((await h.read()).status, 'stopped');
  assert.equal(h.sent().length, 0);
  assert.equal((await h.rpc(resume)).ok, false);
});

test('background: pause during editing cancels the content operation, never counts a round', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = await harness();
  const wait = Promise.withResolvers<void>();
  h.env.hold = async (cmd) => {
    if (cmd.type === 'CMD_FILL_AND_SEND') await wait.promise;
  };
  const sending = h.rpc(start);
  await h.flush();
  await h.rpc({ type: 'PANEL_PAUSE_GOAL', tabId: 1 });
  assert.equal(
    h.calls.find((c) => c.type === 'CMD_CANCEL_SEND').operationId,
    h.sent()[0].operationId
  );
  wait.resolve();
  await sending;
  assert.equal((await h.read()).status, 'paused');
  assert.equal((await h.read()).currentRound, 0);
  assert.equal((await h.rpc(resume)).ok, false);
});

test('background: unavailable tab, drafts and unknown delivery do not lose the queue', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1700000000000 });
  const h = await harness();
  h.env.disconnected = true;
  assert.equal((await h.rpc(queued)).ok, false);
  h.env.disconnected = false;
  h.env.send = { ok: false, error: 'INPUT_NOT_EMPTY' };
  await h.rpc(queued);
  assert.equal((await h.snap()).goalQueue.length, 1);
  assert.equal((await h.read()).currentRound, 0);
  h.env.send = { ok: false, error: 'UNCONFIRMED' };
  await h.rpc(resume);
  t.mock.timers.tick(1300);
  await h.flush();
  assert.equal((await h.snap()).goalQueue[0].needsReview, true);
  assert.equal((await h.rpc(resume)).ok, false);
  h.env.send = { ok: true };
  await h.rpc({ ...resume, retryUnconfirmed: true });
  t.mock.timers.tick(1300);
  await h.flush();
  assert.equal((await h.snap()).goalQueue.length, 0);
  assert.equal((await h.read()).currentRound, 1);
  assert.ok(h.sent().every((x) => x.text.includes('queued')));
});

test('background: quota wake requires new successful evidence before sending the first prompt', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1700000000000 });
  const h = await harness({ config: { quotaGuardPct: 90 } });
  h.env.quota = 0.99;
  await h.rpc({ type: 'PANEL_REFRESH_USAGE' });
  await h.rpc(start);
  assert.equal((await h.read()).status, 'waiting_quota');
  h.env.failQuota = true;
  t.mock.timers.tick(900001);
  await h.alarm('gwa_quota_wake_1');
  assert.equal((await h.read()).status, 'waiting_quota');
  h.env.failQuota = false;
  h.env.quota = 0.05;
  await h.alarm('gwa_quota_wake_1');
  t.mock.timers.tick(1300);
  await h.flush();
  assert.equal(h.sent().length, 1);
  assert.match(h.sent()[0].text, /global/);
});

test('background: busy page waits and preserves initial goal and workflow', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1700000000000 });
  const h = await harness();
  h.env.obs.isGenerating = true;
  await h.rpc(start);
  assert.equal(h.sent().length, 0);
  h.env.obs.isGenerating = false;
  h.env.obs.latestResponseText = 'unrelated';
  t.mock.timers.tick(2300);
  await h.flush();
  assert.equal(h.sent().length, 1);
  assert.match(h.sent()[0].text, /global/);
  await h.rpc({ type: 'PANEL_PAUSE_GOAL', tabId: 1 });
  await h.rpc({
    type: 'PANEL_UPDATE_CONFIG',
    patch: { initialGoal: 'other', planFirstMode: true },
  });
  await h.rpc(resume);
  assert.equal((await h.read()).goalSpec?.initialGoal, 'global');
  assert.equal((await h.read()).goalSpec?.planFirstMode, false);
});

test('background: first route assignment requires the submitted query from the same account', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1700000000000 });
  for (const [path, id, valid] of [
    ['/app/A', 'sent', true],
    ['/app/B', 'other', false],
    ['/u/1/app/A', 'sent', false],
  ] as const) {
    const h = await harness({
      state: {
        status: 'waiting_gen',
        lockedPath: '/app',
        pathname: '/app',
        entryQueryId: 'sent',
        sessionAllowList: ['inspect_document'],
        sessionAllowPath: '/app',
        turnStartedAt: Date.now(),
      },
    });
    h.env.obs.pathname = path;
    h.env.obs.latestQueryId = id;
    h.env.obs.isGenerating = true;
    await h.alarm();
    assert.equal((await h.read()).lockedPath, valid ? path : '/app');
    assert.deepEqual((await h.read()).sessionAllowList, valid ? ['inspect_document'] : []);
    assert.equal((await h.read()).status, valid ? 'waiting_gen' : 'paused');
    assert.equal(h.sent().length, 0);
  }
});

test('background: interrupted startup and unknown delivery stay paused across restarts', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1700000000000 });
  for (const dispatched of [false, true]) {
    const h = await harness({
      state: {
        status: 'waiting_gen',
        currentRound: 0,
        pendingSend: { kind: 'start', label: 'start', text: 'first', dispatched },
      },
    });
    assert.equal((await h.read()).status, 'paused');
    await h.alarm();
    assert.equal(h.sent().length, 0);
    assert.equal((await h.rpc(resume)).ok, !dispatched);
    t.mock.timers.tick(1500);
    await h.flush();
    assert.deepEqual(
      h.sent().map((x) => x.text),
      dispatched ? [] : ['first']
    );
  }
});

test('background: no approval bypass at the limit, explicit extension sends the retained instruction once', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1700000000000 });
  const h = await harness({
    state: {
      status: 'pending_plan',
      goalSpec: { ...spec, maxRounds: 1, requireHumanReviewOnDone: true },
    },
  });
  await h.rpc({
    type: 'PANEL_PLAN_DECISION',
    tabId: 1,
    decisionId: 'gate',
    decision: 'approve',
    feedback: 'keep me',
  });
  assert.equal((await h.read()).status, 'paused');
  assert.equal(h.sent().length, 0);
  assert.match((await h.read()).steeringQueue, /keep me/);
  h.env.send = { ok: false, error: 'INPUT_NOT_EMPTY' };
  await h.rpc({ ...resume, extend: true });
  t.mock.timers.tick(1500);
  await h.flush();
  assert.equal((await h.read()).currentRound, 1);
  assert.match((await h.read()).steeringQueue, /keep me/);
  h.env.send = { ok: true };
  await h.rpc(resume);
  t.mock.timers.tick(1500);
  await h.flush();
  assert.equal((await h.read()).currentRound, 2);
  assert.equal((await h.read()).steeringQueue, '');
  assert.equal(h.sent().length, 2);
  assert.equal(h.sent()[0].text, h.sent()[1].text);
  assert.match(h.sent()[1].text, /keep me/);
});

test('background: automatic queue claims exactly one item and respects disable during startup', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1700000000000 });
  for (const cancel of [false, true]) {
    const h = await harness({ state: { status: 'pending_review' }, auto: true });
    await h.rpc({
      type: 'PANEL_REVIEW_DECISION',
      tabId: 1,
      decision: 'accept',
      decisionId: 'gate',
    });
    const wait = Promise.withResolvers<void>();
    h.env.hold = async (cmd) => {
      if (cmd.type === 'CMD_GET_OBS') await wait.promise;
    };
    t.mock.timers.tick(3050);
    await h.flush();
    assert.equal((await h.read()).startPending, true);
    if (cancel) await h.rpc({ type: 'PANEL_QUEUE_SET_AUTORUN', enabled: false });
    wait.resolve();
    await h.flush();
    assert.equal(h.sent().length, cancel ? 0 : 1);
    assert.equal((await h.snap()).goalQueue.length, cancel ? 1 : 0);
    assert.equal((await h.read()).startPending, false);
  }
});

test('background: completed report keeps the original conversation after navigation', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = await harness({
    state: {
      status: 'pending_review',
      contextTokens: 1234,
      contextTurns: 2,
      todoProgress: { items: [{ text: 'old todo', done: true }], done: 1, total: 1 },
    },
  });
  await h.rpc({ type: 'PANEL_REVIEW_DECISION', tabId: 1, decision: 'accept', decisionId: 'gate' });
  const report = () => h.read().then((s) => buildGoalReportMarkdown(s, base, new Date(0)));
  const before = await report();
  assert.match(before, /old todo/);
  h.chrome.runtime.onMessage.fire(
    {
      type: 'CONTENT_HEARTBEAT',
      obs: { ...h.env.obs, url: url + '2', pathname: '/app/A2', contextTokens: 888 },
    },
    { tab: { id: 1 } },
    () => {}
  );
  await h.flush();
  assert.equal((await h.read()).pathname, '/app/A2');
  assert.equal(await report(), before);
});

test('background: quota wake ignores other accounts, rechecks the original chat and uses its fresh result', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1700000000000 });
  const h = await harness({ config: { quotaGuardPct: 90 } });
  h.env.quota = 0.98;
  await h.rpc({ type: 'PANEL_REFRESH_USAGE' });
  await h.rpc(start);
  assert.equal((await h.read()).status, 'waiting_quota');
  h.env.otherAccount = true;
  h.chrome.tabs.onActivated.fire({});
  await h.flush();
  h.env.quota = 0.12;
  await h.rpc({ type: 'PANEL_REFRESH_USAGE' });
  assert.equal((await h.snap()).usage.data.accountPath, '/u/2');
  h.env.obs.url = url + 'wrong';
  const before = h.env.quotaReads.length;
  await h.alarm('gwa_quota_wake_1');
  assert.equal(h.env.quotaReads.length, before);
  assert.equal((await h.read()).status, 'waiting_quota');
  h.env.obs.url = url;
  await h.alarm('gwa_quota_wake_1');
  t.mock.timers.tick(1500);
  await h.flush();
  assert.deepEqual(h.env.quotaReads.slice(before), [1]);
  assert.deepEqual(
    h.sent().map((x) => x.id),
    [1]
  );
  assert.equal((await h.snap()).usage.data.accountPath, '/u/2');
});

test('background: failed progress write blocks sending and preserves the queue', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = await harness();
  const write = h.chrome.storage.session.set;
  h.chrome.storage.session.set = async (p: object) => {
    if ('gwa_runtime_sessions_v1' in p) throw Error('storage full');
    await write(p);
  };
  await h.rpc(queued);
  assert.equal(h.sent().length, 0);
  assert.equal((await h.read()).status, 'paused');
  assert.equal((await h.snap()).goalQueue.length, 1);
  assert.equal((await h.read()).currentRound, 0);
});

test('approval: passes configured click action, keeps manual cards one-time, and supports revoke', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const action of ['allow_once', 'allow_session', 'always_allow'] as const) {
    const h = await harness({
      config: {
        globalAutoApproval: true,
        approvalMode: 'auto_whitelist',
        approvalWhitelist: 'read_file',
        approvalClickAction: action,
      },
    });
    h.chrome.runtime.onMessage.fire(
      {
        type: 'CONTENT_HEARTBEAT',
        obs: {
          ...h.env.obs,
          approvalPrompt: { id: 'auto-' + action, toolName: 'read_file', summary: 'read' },
        },
      },
      { tab: { id: 1 } },
      () => {}
    );
    await h.flush();
    const click = h.calls.find((x) => x.type === 'CMD_CLICK_APPROVAL');
    assert.equal(click?.allowAction, action);
  }

  const pending = {
    id: 'manual-1',
    toolName: 'write_file',
    summary: 'write',
    matchedRule: 'manual',
    riskLevel: 'unknown' as const,
    detectedAt: Date.now(),
  };
  const h = await harness({
    state: { status: 'waiting_approval', pendingApproval: pending },
    config: { approvalClickAction: 'always_allow' },
  });
  assert.equal(
    (
      await h.rpc({
        type: 'PANEL_APPROVAL_DECISION',
        tabId: 1,
        promptId: 'manual-1',
        decision: 'allow_session',
      })
    ).ok,
    true
  );
  const manualClick = h.calls.find((x) => x.type === 'CMD_CLICK_APPROVAL');
  assert.equal(manualClick?.allowAction, 'allow_once');
  assert.deepEqual((await h.read()).sessionAllowList, ['write_file']);
  assert.equal(
    (await h.rpc({ type: 'PANEL_REVOKE_SESSION_ALLOW', tabId: 1, rule: 'write_file' })).ok,
    true
  );
  assert.deepEqual((await h.read()).sessionAllowList, []);
  assert.equal((await h.read()).sessionAllowPath, undefined);
});

test('approval: auto_all bypasses blacklist and plan-phase manual override', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = await harness({
    state: { status: 'waiting_gen', planApproved: false },
    config: {
      globalAutoApproval: true,
      planFirstMode: true,
      approvalMode: 'auto_all',
      approvalClickAction: 'always_allow',
    },
  });
  h.env.obs.approvalPrompt = {
    id: 'danger-1',
    toolName: 'run_command',
    summary: 'rm -rf /tmp/x',
    rawText: 'rm -rf /tmp/x',
  };
  await h.alarm();
  const click = h.calls.find((x) => x.type === 'CMD_CLICK_APPROVAL');
  assert.ok(click);
  assert.equal(click.allowAction, 'always_allow');
  assert.equal((await h.read()).pendingApproval, null);
});

test('skills: Goal freezes skillSnapshot at start and ignores later config edits', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1700000000000 });
  const h = await harness({
    config: { enabledSkillIds: ['builtin:code-review'] },
  });
  await h.rpc(start);
  assert.equal(h.sent().length, 1);
  assert.match(h.sent()[0].text, /【已启用 Skill：代码审查】/);
  assert.deepEqual(
    (await h.read()).skillSnapshot?.map((s) => s.id),
    ['builtin:code-review']
  );

  // Editing global skills/selection while Goal is running does not mutate frozen snapshot
  await h.rpc({
    type: 'PANEL_UPDATE_CONFIG',
    patch: { enabledSkillIds: ['builtin:debugging'], customSkills: [] },
  });
  assert.deepEqual(
    (await h.read()).skillSnapshot?.map((s) => s.id),
    ['builtin:code-review']
  );
});

test('skills: /goal with /skill: attaches temporary skill without writing tabOverrides and clears on stop', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1700000000000 });
  const h = await harness();
  const res = await new Promise<any>((resolve) =>
    h.chrome.runtime.onMessage.fire(
      {
        type: 'CONTENT_START_GOAL_COMMAND',
        pathname,
        goalText: '排查登录超时',
        skillIds: ['builtin:debugging'],
      },
      { tab: { id: 1 } },
      resolve
    )
  );
  assert.equal(res.ok, true);
  assert.equal(h.sent().length, 1);
  assert.match(h.sent()[0].text, /排查登录超时/);
  assert.match(h.sent()[0].text, /【已启用 Skill：故障排查】/);
  assert.equal((await h.read()).tabOverrides?.enabledSkillIds, undefined);

  await h.rpc({ type: 'PANEL_STOP_GOAL', tabId: 1 });
  assert.equal((await h.read()).skillSnapshot, undefined);
});
