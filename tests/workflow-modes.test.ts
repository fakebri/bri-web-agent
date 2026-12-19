import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONFIG } from '../src/core/types';
import {
  buildManualModeDirective,
  detectWorkflowPreset,
  resolveEffectiveTabConfig,
  resolveSessionConfig,
  snapshotGoalSpec,
  WORKFLOW_PRESETS,
} from '../src/core/state-machine';

test('workflow presets: detectWorkflowPreset matches all built-in presets and custom', () => {
  for (const preset of WORKFLOW_PRESETS) {
    const cfg = { ...DEFAULT_CONFIG, ...preset.patch };
    assert.equal(detectWorkflowPreset(cfg), preset.id);
  }
  assert.equal(
    detectWorkflowPreset({
      ...DEFAULT_CONFIG,
      planFirstMode: true,
      orchestratorParallelMode: false,
      verificationGate: false,
      requireHumanReviewOnDone: false,
    }),
    'custom'
  );
});

test('per-tab mode overrides: resolveSessionConfig respects goalSpec > tabOverrides > global', () => {
  const globalCfg = {
    ...DEFAULT_CONFIG,
    planFirstMode: false,
    orchestratorParallelMode: false,
    verificationGate: false,
  };

  // Idle tab with per-tab overrides
  const effectiveIdle = resolveSessionConfig(globalCfg, {
    tabOverrides: { planFirstMode: true, orchestratorParallelMode: true },
    goalSpec: null,
  });
  assert.equal(effectiveIdle.planFirstMode, true);
  assert.equal(effectiveIdle.orchestratorParallelMode, true);
  assert.equal(effectiveIdle.verificationGate, false);

  // Running Goal freezes goalSpec over later tabOverrides changes
  const frozen = snapshotGoalSpec(
    resolveEffectiveTabConfig(globalCfg, { planFirstMode: true, verificationGate: true })
  );
  const effectiveRunning = resolveSessionConfig(globalCfg, {
    tabOverrides: { planFirstMode: false, verificationGate: false },
    goalSpec: frozen,
  });
  assert.equal(effectiveRunning.planFirstMode, true);
  assert.equal(effectiveRunning.verificationGate, true);

  // Idle tab enabledSkillIds overrides global enabledSkillIds
  const withSkills = resolveSessionConfig(
    { ...globalCfg, enabledSkillIds: ['builtin:code-review'] },
    { tabOverrides: { enabledSkillIds: ['builtin:debugging'] }, goalSpec: null }
  );
  assert.deepEqual(withSkills.enabledSkillIds, ['builtin:debugging']);
});

test('buildManualModeDirective: Plan is command-only (forcePlan), Orchestrator and Evaluator auto-trigger', () => {
  const allOff = {
    ...DEFAULT_CONFIG,
    planFirstMode: false,
    orchestratorParallelMode: false,
    verificationGate: false,
  };
  assert.equal(buildManualModeDirective(allOff, 0), '');

  const allOn = {
    ...DEFAULT_CONFIG,
    planFirstMode: true,
    orchestratorParallelMode: true,
    verificationGate: true,
  };
  // Without explicit `/plan` (forcePlan=false), Plan is NOT auto-injected on manual sends
  const turn0NoCmd = buildManualModeDirective(allOn, 0, false);
  assert.doesNotMatch(turn0NoCmd, /【计划模式】/);
  assert.match(turn0NoCmd, /【主从并行/);
  assert.match(turn0NoCmd, /【独立验收要求】/);

  // Explicit `/plan` (forcePlan=true) injects Plan and suppresses Evaluator on that planning turn
  const turn0WithPlanCmd = buildManualModeDirective(allOn, 0, true);
  assert.match(turn0WithPlanCmd, /【计划模式】/);
  assert.match(turn0WithPlanCmd, /【主从并行/);
  assert.doesNotMatch(turn0WithPlanCmd, /【独立验收要求】/);
});

test('buildProjectDocsInstruction: includes projectPath when provided and handles all combinations', async () => {
  const { buildProjectDocsInstruction } = await import('../src/adapters/gemini-dom');
  assert.equal(buildProjectDocsInstruction('', ''), '');
  assert.match(
    buildProjectDocsInstruction('AGENTS.md, CLAUDE.md', 'D:\\Repos\\gemini-web-agent'),
    /本次项目目录：`D:\\Repos\\gemini-web-agent`.*AGENTS\.md、CLAUDE\.md/
  );
  assert.equal(
    buildProjectDocsInstruction('', 'D:\\Repos\\gemini-web-agent'),
    '[Project Context] 本次项目目录：`D:\\Repos\\gemini-web-agent`。'
  );
  assert.match(
    buildProjectDocsInstruction('AGENTS.md', ''),
    /若本次任务涉及本地项目目录.*AGENTS\.md/
  );
});
