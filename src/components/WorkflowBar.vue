<script setup lang="ts">
import { computed } from 'vue';
import type {
  AgentConfig,
  TabModeOverrides,
  TabSessionState,
  WorkflowPresetId,
} from '../core/types';
import { detectWorkflowPreset, WORKFLOW_PRESETS } from '../core/state-machine';

const props = defineProps<{
  config: AgentConfig;
  session: TabSessionState | null;
  isActive: boolean;
  tabOverrideCount: number;
}>();

const emit = defineEmits<{
  applyPreset: [id: WorkflowPresetId];
  toggleStage: [patch: TabModeOverrides];
  resetTab: [];
  openModes: [];
}>();

const currentPresetId = computed(() => detectWorkflowPreset(props.config));

type StageState = 'off' | 'idle' | 'active' | 'done';

const stageStates = computed(() => {
  const s = props.session;
  const c = props.config;
  const running =
    s &&
    (s.status === 'waiting_gen' ||
      s.status === 'cooldown' ||
      s.status === 'waiting_approval' ||
      s.status === 'waiting_quota' ||
      s.status === 'pending_plan' ||
      s.status === 'pending_review');

  const plan: StageState = !c.planFirstMode
    ? 'off'
    : !running
      ? 'idle'
      : s.planApproved
        ? 'done'
        : 'active';

  const exec: StageState = !running
    ? 'idle'
    : plan === 'active'
      ? 'idle'
      : s.verificationTriggered || s.status === 'pending_review'
        ? 'done'
        : 'active';

  const verify: StageState = !c.verificationGate
    ? 'off'
    : !running
      ? 'idle'
      : s.status === 'pending_review'
        ? 'done'
        : s.verificationTriggered
          ? 'active'
          : 'idle';

  const review: StageState = !c.requireHumanReviewOnDone
    ? 'off'
    : !running
      ? 'idle'
      : s.status === 'pending_review'
        ? 'active'
        : 'idle';

  return { plan, exec, verify, review };
});
</script>

<template>
  <div class="card wf-card">
    <div class="section-title" style="margin-bottom: 8px">
      <div style="display: flex; align-items: center; gap: 6px">
        <span>Workflow</span>
        <span v-if="isActive" class="wf-scope-tag locked">运行中</span>
        <span v-else-if="tabOverrideCount > 0" class="wf-scope-tag custom">本页</span>
      </div>
      <button
        v-if="!isActive && tabOverrideCount > 0"
        type="button"
        class="text-action-btn"
        @click="emit('resetTab')"
      >
        恢复全局
      </button>
    </div>

    <!-- One-click Workflow Presets -->
    <div class="wf-presets">
      <button
        v-for="preset in WORKFLOW_PRESETS"
        :key="preset.id"
        type="button"
        class="wf-preset-btn"
        :class="{ active: currentPresetId === preset.id }"
        :disabled="isActive"
        :title="preset.desc"
        @click="emit('applyPreset', preset.id)"
      >
        {{ preset.label }}
      </button>
      <span v-if="currentPresetId === 'custom'" class="wf-preset-custom">自定义</span>
    </div>

    <!-- Visual Pipeline Stage Bar -->
    <div class="wf-pipeline" :class="{ locked: isActive }">
      <button
        type="button"
        class="wf-stage"
        :class="stageStates.plan"
        :disabled="isActive"
        title="点击切换「计划模式 (Plan)」"
        @click="emit('toggleStage', { planFirstMode: !config.planFirstMode })"
      >
        <span class="wf-dot" />
        <span>计划</span>
      </button>
      <span class="wf-arrow">→</span>
      <button
        type="button"
        class="wf-stage"
        :class="[stageStates.exec, { parallel: config.orchestratorParallelMode }]"
        :disabled="isActive"
        title="点击切换「多智能体并行 (Orchestrator)」"
        @click="emit('toggleStage', { orchestratorParallelMode: !config.orchestratorParallelMode })"
      >
        <span class="wf-dot" />
        <span>{{ config.orchestratorParallelMode ? '多智能体' : '执行' }}</span>
      </button>
      <span class="wf-arrow">→</span>
      <button
        type="button"
        class="wf-stage"
        :class="stageStates.verify"
        :disabled="isActive"
        title="点击切换「独立交叉验收 (Evaluator)」"
        @click="emit('toggleStage', { verificationGate: !config.verificationGate })"
      >
        <span class="wf-dot" />
        <span>验收</span>
      </button>
      <span class="wf-arrow">→</span>
      <button
        type="button"
        class="wf-stage"
        :class="stageStates.review"
        :disabled="isActive"
        title="点击切换「完工人工确认」"
        @click="emit('toggleStage', { requireHumanReviewOnDone: !config.requireHumanReviewOnDone })"
      >
        <span class="wf-dot" />
        <span>人工</span>
      </button>
    </div>
  </div>
</template>
