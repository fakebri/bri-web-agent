<script setup lang="ts">
import { computed, ref } from 'vue';
import VoiceMicButton from './VoiceMicButton.vue';
import {
  DEFAULT_SUBAGENT_TEMPLATES,
  type AgentConfig,
  type OrchestratorMode,
  type PinnedAgentRule,
  type SubagentTemplate,
} from '../core/types';

const props = defineProps<{
  config: AgentConfig;
}>();

const emit = defineEmits<{
  update: [patch: Partial<AgentConfig>];
}>();

const advancedOpen = ref(false);
const promptsOpen = ref(false);
const templatesOpen = ref(false);
const editingTplId = ref<string | null>(null);

const quickPlanToken = computed(() => (props.config.planPauseKeyword || '[PLAN_READY]').trim());
const quickDoneToken = computed(() => {
  const raw = (props.config.stopKeywords || '').trim();
  if (!raw) return '[GOAL_DONE]';
  const first = raw
    .split(/[\n,，]+/)
    .map((s) => s.trim())
    .filter(Boolean)[0];
  return first || '[GOAL_DONE]';
});

const ORCH_MODE_OPTIONS: { value: OrchestratorMode; label: string }[] = [
  { value: 'free', label: '自主' },
  { value: 'template_pool', label: '模板按需' },
  { value: 'pinned', label: '指定调度' },
];

const PINNED_RULE_OPTIONS: { value: PinnedAgentRule; label: string }[] = [
  { value: 'restrict', label: '仅限所选' },
  { value: 'require', label: '强制调用' },
];

function setField<K extends keyof AgentConfig>(key: K, value: AgentConfig[K]) {
  emit('update', { [key]: value });
}

const templates = computed<SubagentTemplate[]>(() =>
  Array.isArray(props.config.subagentTemplates) && props.config.subagentTemplates.length > 0
    ? props.config.subagentTemplates
    : DEFAULT_SUBAGENT_TEMPLATES
);

const pinnedIds = computed<string[]>(() =>
  Array.isArray(props.config.orchestratorPinnedIds) ? props.config.orchestratorPinnedIds : []
);

function togglePinnedTemplate(id: string) {
  const cur = new Set(pinnedIds.value);
  if (cur.has(id)) {
    cur.delete(id);
  } else {
    cur.add(id);
  }
  setField('orchestratorPinnedIds', Array.from(cur));
}

function updateTemplateField<K extends keyof SubagentTemplate>(
  id: string,
  key: K,
  value: SubagentTemplate[K]
) {
  const next = templates.value.map((t) => (t.id === id ? { ...t, [key]: value } : t));
  setField('subagentTemplates', next);
}

function addCustomTemplate() {
  const id = `custom_${Date.now().toString(36)}`;
  const newTpl: SubagentTemplate = {
    id,
    name: '自定义专员',
    role: 'Custom Specialist',
    access: 'readonly',
    whenToUse: '处理特定领域的调研或核查任务',
    promptSpec: '按主 Agent 分配的目标执行，明确输出结论与文件路径，不越界修改无关文件。',
    builtin: false,
  };
  const next = [...templates.value, newTpl];
  setField('subagentTemplates', next);
  if (props.config.orchestratorMode === 'pinned') {
    setField('orchestratorPinnedIds', [...pinnedIds.value, id]);
  }
  templatesOpen.value = true;
  editingTplId.value = id;
}

function removeTemplate(id: string) {
  if (templates.value.length <= 1) return;
  const next = templates.value.filter((t) => t.id !== id);
  setField('subagentTemplates', next);
  if (pinnedIds.value.includes(id)) {
    setField(
      'orchestratorPinnedIds',
      pinnedIds.value.filter((pid) => pid !== id)
    );
  }
  if (editingTplId.value === id) editingTplId.value = null;
}

function resetDefaultTemplates() {
  const defaults = DEFAULT_SUBAGENT_TEMPLATES.map((t) => ({ ...t }));
  setField('subagentTemplates', defaults);
  setField('orchestratorPinnedIds', ['researcher', 'coder', 'tester']);
  editingTplId.value = null;
}

const advancedSummary = computed(() => {
  const rounds = props.config.maxRounds > 0 ? `${props.config.maxRounds}轮` : '无限轮';
  return `${rounds} · 超时 ${props.config.stallTimeoutSec}s · 重试 ${props.config.maxAutoRetries}次`;
});
</script>

<template>
  <!-- 1. Initial Goal Prompt -->
  <div class="card">
    <label class="label">目标描述（留空则直接接管当前对话）</label>
    <div class="textarea-voice-wrap">
      <textarea
        class="textarea"
        style="min-height: 56px"
        placeholder="只写你要干什么即可，例如：审查项目性能瓶颈并完成优化（计划/完工标记由扩展自动包裹，无需手写）"
        :value="config.initialGoal"
        @input="setField('initialGoal', ($event.target as HTMLTextAreaElement).value)"
      />
      <VoiceMicButton
        :model-value="config.initialGoal"
        @update:model-value="(val) => setField('initialGoal', val)"
      />
    </div>
    <div
      style="
        margin-top: 6px;
        padding: 5px 8px;
        border-radius: 7px;
        font-size: 11px;
        line-height: 1.4;
      "
      :style="
        config.planFirstMode
          ? { background: 'var(--warn-bg)', color: 'var(--warn)' }
          : { background: 'var(--surface)', color: 'var(--muted)' }
      "
    >
      <template v-if="config.planFirstMode">
        自动包裹：首轮只读出方案 → 输出 <code>{{ quickPlanToken }}</code> 弹窗等你确认 →
        确认后执行，完工输出 <code>{{ quickDoneToken }}</code>
      </template>
      <template v-else>
        自动包裹：直接推进目标，全部完成后自动要求输出
        <code>{{ quickDoneToken }}</code>（无需手写标记）
      </template>
    </div>
  </div>

  <!-- 1.5. Execution Strategy (iOS Grouped Inset List with Switches) -->
  <div class="group-label">执行策略</div>
  <div class="card card-list">
    <div class="inset-row">
      <div class="setting-info">
        <span class="setting-label">先出计划 (Plan)</span>
        <span class="setting-desc">首轮只读调研并输出方案后暂停，等你确认再动手</span>
      </div>
      <button
        type="button"
        role="switch"
        class="ios-switch"
        :aria-checked="config.planFirstMode"
        aria-label="先出计划 (Plan)"
        @click="setField('planFirstMode', !config.planFirstMode)"
      >
        <span class="ios-switch-thumb" />
      </button>
    </div>

    <div class="inset-row">
      <div class="setting-info">
        <span class="setting-label">主从并行 (Orchestrator)</span>
        <span class="setting-desc">主 Agent 拆分子任务，派发多个子 Agent 并行处理</span>
      </div>
      <button
        type="button"
        role="switch"
        class="ios-switch"
        :aria-checked="config.orchestratorParallelMode"
        aria-label="主从并行 (Orchestrator)"
        @click="setField('orchestratorParallelMode', !config.orchestratorParallelMode)"
      >
        <span class="ios-switch-thumb" />
      </button>
    </div>

    <div class="inset-row">
      <div class="setting-info">
        <span class="setting-label">等待子 Agent 运行完成</span>
        <span class="setting-desc">检测到后台子智能体仍在运行时暂不续跑，避免打断并行任务</span>
      </div>
      <button
        type="button"
        role="switch"
        class="ios-switch"
        :aria-checked="config.waitForSubagents !== false"
        aria-label="等待子 Agent 运行完成"
        @click="setField('waitForSubagents', config.waitForSubagents === false)"
      >
        <span class="ios-switch-thumb" />
      </button>
    </div>

    <!-- Orchestrator Mode & Subagent Templates Sub-Panel -->
    <div v-if="config.orchestratorParallelMode" class="orch-subpanel">
      <div class="segmented" role="radiogroup" aria-label="主从编排模式">
        <button
          v-for="opt in ORCH_MODE_OPTIONS"
          :key="opt.value"
          type="button"
          class="seg-item"
          :class="{ active: (config.orchestratorMode || 'free') === opt.value }"
          @click="setField('orchestratorMode', opt.value)"
        >
          {{ opt.label }}
        </button>
      </div>

      <!-- Mode 1: Free -->
      <div v-if="(config.orchestratorMode || 'free') === 'free'" class="orch-hint">
        主 Agent 自主拆分子任务并动态编写子代理角色与指令（自动附加文件写边界防冲突约束）。
      </div>

      <!-- Mode 2: Template Pool (On-demand) -->
      <template v-else-if="config.orchestratorMode === 'template_pool'">
        <div class="orch-bar-head">
          <span class="orch-hint">主 Agent 从以下模板池按需挑选并套用规范：</span>
          <button type="button" class="text-action-btn" @click="templatesOpen = !templatesOpen">
            管理模板 {{ templatesOpen ? '▴' : '▾' }}
          </button>
        </div>
        <div class="mcp-chip-grid">
          <button
            v-for="tpl in templates"
            :key="tpl.id"
            type="button"
            class="mcp-chip"
            :title="tpl.whenToUse"
            @click="
              templatesOpen = true;
              editingTplId = editingTplId === tpl.id ? null : tpl.id;
            "
          >
            <span class="mcp-chip-text">{{ tpl.name }}</span>
            <span class="orch-access-tag" :class="tpl.access === 'readwrite' ? 'rw' : 'ro'">
              {{ tpl.access === 'readwrite' ? '可写' : '只读' }}
            </span>
          </button>
        </div>
      </template>

      <!-- Mode 3: Pinned (Restrict / Require) -->
      <template v-else>
        <div class="orch-rule-row">
          <span class="orch-hint">
            {{
              config.orchestratorPinnedRule === 'require'
                ? '必须调用所选全部角色'
                : '仅限从所选角色中按需调用'
            }}
          </span>
          <div class="segmented orch-rule-seg" role="radiogroup" aria-label="指定角色约束">
            <button
              v-for="r in PINNED_RULE_OPTIONS"
              :key="r.value"
              type="button"
              class="seg-item"
              :class="{ active: (config.orchestratorPinnedRule || 'restrict') === r.value }"
              @click="setField('orchestratorPinnedRule', r.value)"
            >
              {{ r.label }}
            </button>
          </div>
        </div>

        <div class="orch-bar-head">
          <span class="orch-hint">
            已选 {{ pinnedIds.length }}/{{ templates.length }} 个子 Agent（点击多选）：
          </span>
          <button type="button" class="text-action-btn" @click="templatesOpen = !templatesOpen">
            管理模板 {{ templatesOpen ? '▴' : '▾' }}
          </button>
        </div>

        <div class="mcp-chip-grid">
          <button
            v-for="tpl in templates"
            :key="tpl.id"
            type="button"
            class="mcp-chip"
            :class="{ active: pinnedIds.includes(tpl.id) }"
            :title="tpl.whenToUse"
            @click="togglePinnedTemplate(tpl.id)"
          >
            <span v-if="pinnedIds.includes(tpl.id)">✓</span>
            <span class="mcp-chip-text">{{ tpl.name }}</span>
            <span class="orch-access-tag" :class="tpl.access === 'readwrite' ? 'rw' : 'ro'">
              {{ tpl.access === 'readwrite' ? '可写' : '只读' }}
            </span>
          </button>
        </div>

        <div v-if="pinnedIds.length === 0" class="orch-hint" style="color: var(--warn)">
          未勾选任何角色，启动时将自动回退为全部模板。
        </div>
      </template>

      <!-- Collapsible Subagent Template Editor -->
      <div
        v-if="
          templatesOpen &&
          (config.orchestratorMode === 'template_pool' || config.orchestratorMode === 'pinned')
        "
        class="orch-tpl-manager"
      >
        <div v-for="tpl in templates" :key="tpl.id" class="orch-tpl-item">
          <div
            class="orch-tpl-head"
            @click="editingTplId = editingTplId === tpl.id ? null : tpl.id"
          >
            <div style="display: flex; align-items: center; gap: 6px; min-width: 0">
              <span style="font-size: 12px; font-weight: 600">{{ tpl.name }}</span>
              <span class="orch-access-tag" :class="tpl.access === 'readwrite' ? 'rw' : 'ro'">
                {{ tpl.access === 'readwrite' ? '可写' : '只读' }}
              </span>
              <span
                style="
                  font-size: 11px;
                  color: var(--muted);
                  overflow: hidden;
                  text-overflow: ellipsis;
                  white-space: nowrap;
                "
              >
                {{ tpl.role }}
              </span>
            </div>
            <span style="font-size: 11px; color: var(--muted)">
              {{ editingTplId === tpl.id ? '▴' : '▾' }}
            </span>
          </div>

          <div v-if="editingTplId === tpl.id" class="orch-tpl-body">
            <div class="grid-2">
              <div>
                <label class="label">名称</label>
                <input
                  type="text"
                  class="input"
                  :value="tpl.name"
                  @input="
                    updateTemplateField(tpl.id, 'name', ($event.target as HTMLInputElement).value)
                  "
                />
              </div>
              <div>
                <label class="label">角色标识 (Role)</label>
                <input
                  type="text"
                  class="input"
                  :value="tpl.role"
                  @input="
                    updateTemplateField(tpl.id, 'role', ($event.target as HTMLInputElement).value)
                  "
                />
              </div>
            </div>

            <div class="grid-2">
              <div>
                <label class="label">权限边界</label>
                <select
                  class="select"
                  :value="tpl.access"
                  @change="
                    updateTemplateField(
                      tpl.id,
                      'access',
                      ($event.target as HTMLSelectElement).value as 'readonly' | 'readwrite'
                    )
                  "
                >
                  <option value="readonly">只读 (readonly)</option>
                  <option value="readwrite">可写 (readwrite)</option>
                </select>
              </div>
              <div>
                <label class="label">适用场景</label>
                <input
                  type="text"
                  class="input"
                  :value="tpl.whenToUse"
                  @input="
                    updateTemplateField(
                      tpl.id,
                      'whenToUse',
                      ($event.target as HTMLInputElement).value
                    )
                  "
                />
              </div>
            </div>

            <div>
              <label class="label">子 Agent 执行规范 (Prompt Spec)</label>
              <div class="textarea-voice-wrap">
                <textarea
                  class="textarea"
                  style="min-height: 48px"
                  :value="tpl.promptSpec"
                  @input="
                    updateTemplateField(
                      tpl.id,
                      'promptSpec',
                      ($event.target as HTMLTextAreaElement).value
                    )
                  "
                />
                <VoiceMicButton
                  :model-value="tpl.promptSpec"
                  @update:model-value="(val) => updateTemplateField(tpl.id, 'promptSpec', val)"
                />
              </div>
            </div>

            <div v-if="templates.length > 1" style="display: flex; justify-content: flex-end">
              <button
                type="button"
                class="text-action-btn"
                style="color: var(--danger)"
                @click="removeTemplate(tpl.id)"
              >
                删除此模板
              </button>
            </div>
          </div>
        </div>

        <div class="orch-tpl-actions">
          <button
            type="button"
            class="btn btn-ghost"
            style="padding: 4px 9px; font-size: 11px"
            @click="addCustomTemplate"
          >
            + 新增模板
          </button>
          <button type="button" class="text-action-btn" @click="resetDefaultTemplates">
            恢复默认模板
          </button>
        </div>
      </div>
    </div>

    <div class="inset-row">
      <div class="setting-info">
        <span class="setting-label">独立交叉验收 (Evaluator)</span>
        <span class="setting-desc">完工前派发干净上下文的独立子 Agent 交叉审查</span>
      </div>
      <button
        type="button"
        role="switch"
        class="ios-switch"
        :aria-checked="config.verificationGate"
        aria-label="独立交叉验收 (Evaluator)"
        @click="setField('verificationGate', !config.verificationGate)"
      >
        <span class="ios-switch-thumb" />
      </button>
    </div>

    <div class="inset-row">
      <div class="setting-info">
        <span class="setting-label">完工人工验收</span>
        <span class="setting-desc">检测到完成标记后暂停，等待你人工确认或打回</span>
      </div>
      <button
        type="button"
        role="switch"
        class="ios-switch"
        :aria-checked="config.requireHumanReviewOnDone"
        aria-label="完工人工验收"
        @click="setField('requireHumanReviewOnDone', !config.requireHumanReviewOnDone)"
      >
        <span class="ios-switch-thumb" />
      </button>
    </div>

    <div class="inset-row">
      <div class="setting-info">
        <span class="setting-label">仅任务模式</span>
        <span class="setting-desc">仅在 Gemini 任务模式下允许 Goal 自动续跑</span>
      </div>
      <button
        type="button"
        role="switch"
        class="ios-switch"
        :aria-checked="config.taskModeOnly"
        aria-label="仅任务模式"
        @click="setField('taskModeOnly', !config.taskModeOnly)"
      >
        <span class="ios-switch-thumb" />
      </button>
    </div>
  </div>

  <!-- 2. Collapsible Advanced Settings (Flow + Watchdog + Built-in Prompts) -->
  <div class="card">
    <div
      class="section-title collapse-head"
      :style="{ marginBottom: advancedOpen ? '8px' : '0' }"
      @click="advancedOpen = !advancedOpen"
    >
      <span>高级设置 {{ advancedOpen ? '▴' : '▾' }}</span>
      <span class="collapse-meta">{{ advancedSummary }}</span>
    </div>

    <div v-if="advancedOpen">
      <div style="font-size: 11px; color: var(--muted); margin-bottom: 8px">
        提示：目标、轮次、关键词、提示词、编排等 Goal 参数会在「开始 Goal」时锁定到该标签页；
        修改对新 Goal 生效，或对已暂停的 Goal 点「继续」后生效。审批、额度、看门狗设置全局实时生效。
      </div>
      <!-- Flow Parameters -->
      <div class="grid-2 row">
        <div>
          <label class="label">最大轮次（0=无限）</label>
          <input
            type="number"
            min="0"
            max="999"
            class="input"
            :value="config.maxRounds"
            @input="
              setField(
                'maxRounds',
                Math.max(0, Number(($event.target as HTMLInputElement).value) || 0)
              )
            "
          />
        </div>
        <div>
          <label class="label">轮间冷却（秒）</label>
          <input
            type="number"
            min="1"
            max="120"
            class="input"
            :value="config.cooldownSec"
            @input="
              setField(
                'cooldownSec',
                Math.max(1, Number(($event.target as HTMLInputElement).value) || 4)
              )
            "
          />
        </div>
      </div>

      <div class="grid-2 row">
        <div>
          <label class="label">5h 额度保护%（0=关）</label>
          <input
            type="number"
            min="0"
            max="100"
            class="input"
            :value="config.quotaGuardPct"
            @input="
              setField(
                'quotaGuardPct',
                Math.min(100, Math.max(0, Number(($event.target as HTMLInputElement).value) || 0))
              )
            "
          />
        </div>
        <div>
          <label class="label">周额度保护%（0=关）</label>
          <input
            type="number"
            min="0"
            max="100"
            class="input"
            :value="config.weeklyQuotaGuardPct"
            @input="
              setField(
                'weeklyQuotaGuardPct',
                Math.min(100, Math.max(0, Number(($event.target as HTMLInputElement).value) || 0))
              )
            "
          />
        </div>
      </div>

      <div class="grid-2 row">
        <div>
          <label class="label">步进暂停（每 N 轮停）</label>
          <input
            type="number"
            min="0"
            max="50"
            class="input"
            :value="config.stepEveryNRounds"
            @input="
              setField(
                'stepEveryNRounds',
                Math.max(0, Number(($event.target as HTMLInputElement).value) || 0)
              )
            "
          />
        </div>
      </div>

      <div class="grid-2 row">
        <div>
          <label class="label">停止关键词</label>
          <input
            type="text"
            class="input"
            :value="config.stopKeywords"
            @input="setField('stopKeywords', ($event.target as HTMLInputElement).value)"
          />
        </div>
        <div>
          <label class="label">计划停顿词</label>
          <input
            type="text"
            class="input"
            :value="config.planPauseKeyword"
            @input="setField('planPauseKeyword', ($event.target as HTMLInputElement).value)"
          />
        </div>
      </div>

      <div class="setting-row setting-row-divider">
        <div class="setting-info">
          <span class="setting-label">上下文自动交接（实验）</span>
          <span class="setting-desc">达到阈值后让模型写交接摘要并在新对话继续</span>
        </div>
        <button
          type="button"
          role="switch"
          class="ios-switch"
          :aria-checked="config.contextHandoffEnabled"
          aria-label="上下文自动交接"
          @click="setField('contextHandoffEnabled', !config.contextHandoffEnabled)"
        >
          <span class="ios-switch-thumb" />
        </button>
      </div>

      <div v-if="config.contextHandoffEnabled" class="grid-2 row" style="margin-top: 6px">
        <div>
          <label class="label">交接触发阈值（tokens）</label>
          <input
            type="number"
            min="50000"
            step="50000"
            class="input"
            :value="config.contextHandoffTokens"
            @input="
              setField(
                'contextHandoffTokens',
                Math.max(50000, Number(($event.target as HTMLInputElement).value) || 600000)
              )
            "
          />
        </div>
        <div>
          <label class="label">交接标记词</label>
          <input
            type="text"
            class="input"
            :value="config.handoffKeyword"
            @input="setField('handoffKeyword', ($event.target as HTMLInputElement).value)"
          />
        </div>
      </div>

      <div class="setting-row setting-row-divider">
        <div class="setting-info">
          <span class="setting-label">额度重置自动续跑</span>
          <span class="setting-desc">触达 5h 额度保护线后休眠，窗口重置自动唤醒</span>
        </div>
        <button
          type="button"
          role="switch"
          class="ios-switch"
          :aria-checked="config.autoResumeOnQuotaReset"
          aria-label="额度重置自动续跑"
          @click="setField('autoResumeOnQuotaReset', !config.autoResumeOnQuotaReset)"
        >
          <span class="ios-switch-thumb" />
        </button>
      </div>

      <div class="setting-row setting-row-divider" style="margin-bottom: 4px">
        <div class="setting-info">
          <span class="setting-label">系统通知</span>
          <span class="setting-desc">待审批、待验收或异常熔断时弹出桌面提醒</span>
        </div>
        <button
          type="button"
          role="switch"
          class="ios-switch"
          :aria-checked="config.desktopNotify"
          aria-label="系统通知"
          @click="setField('desktopNotify', !config.desktopNotify)"
        >
          <span class="ios-switch-thumb" />
        </button>
      </div>

      <div class="setting-row setting-row-divider" style="margin-bottom: 4px">
        <div class="setting-info">
          <span class="setting-label">独立 Todo 悬浮胶囊</span>
          <span class="setting-desc">检测到任务清单时，顶部显示独立胶囊与悬浮清单卡片</span>
        </div>
        <button
          type="button"
          role="switch"
          class="ios-switch"
          :aria-checked="config.floatingTodoPill"
          aria-label="独立 Todo 悬浮胶囊"
          @click="setField('floatingTodoPill', !config.floatingTodoPill)"
        >
          <span class="ios-switch-thumb" />
        </button>
      </div>

      <!-- Watchdog Parameters -->
      <div class="sub-heading">看门狗与容错</div>
      <div class="setting-row" style="margin-bottom: 8px">
        <div class="setting-info">
          <span class="setting-label">卡思考/假死自动刷新页面</span>
          <span class="setting-desc">超时无输出或页面完全卡死时，自动刷新当前标签页尝试恢复</span>
        </div>
        <button
          type="button"
          role="switch"
          class="ios-switch"
          :aria-checked="config.autoReloadOnStall !== false"
          aria-label="卡思考/假死自动刷新页面"
          @click="setField('autoReloadOnStall', config.autoReloadOnStall === false)"
        >
          <span class="ios-switch-thumb" />
        </button>
      </div>
      <div class="grid-2 row">
        <div>
          <label class="label">生成假死超时（秒）</label>
          <input
            type="number"
            min="30"
            max="1800"
            class="input"
            :value="config.stallTimeoutSec"
            @input="
              setField(
                'stallTimeoutSec',
                Math.max(30, Number(($event.target as HTMLInputElement).value) || 300)
              )
            "
          />
        </div>
        <div>
          <label class="label">报错自动重试次数</label>
          <input
            type="number"
            min="0"
            max="5"
            class="input"
            :value="config.maxAutoRetries"
            @input="
              setField(
                'maxAutoRetries',
                Math.max(0, Number(($event.target as HTMLInputElement).value) || 0)
              )
            "
          />
        </div>
      </div>

      <div class="grid-2 row">
        <div>
          <label class="label">死循环相似度 (0.5~0.95)</label>
          <input
            type="number"
            step="0.02"
            min="0.5"
            max="0.95"
            class="input"
            :value="config.loopSimilarityThreshold"
            @input="
              setField(
                'loopSimilarityThreshold',
                Number(($event.target as HTMLInputElement).value) || 0.78
              )
            "
          />
        </div>
        <div>
          <label class="label">连续重复几次熔断</label>
          <input
            type="number"
            min="1"
            max="5"
            class="input"
            :value="config.maxConsecutiveLoops"
            @input="
              setField(
                'maxConsecutiveLoops',
                Math.max(1, Number(($event.target as HTMLInputElement).value) || 2)
              )
            "
          />
        </div>
      </div>

      <!-- Built-in Prompts (Nested Collapsible) -->
      <div
        class="sub-heading collapse-head"
        style="margin-bottom: 6px"
        @click="promptsOpen = !promptsOpen"
      >
        <span>内置提示词模板 {{ promptsOpen ? '▴' : '▾' }}</span>
        <span class="collapse-meta">续跑 · 纠偏 · 二段验证</span>
      </div>

      <div v-if="promptsOpen">
        <div class="row">
          <label class="label">续跑指令（支持 {round} {max} {keyword}）</label>
          <div class="textarea-voice-wrap">
            <textarea
              class="textarea"
              :value="config.continuePrompt"
              @input="setField('continuePrompt', ($event.target as HTMLTextAreaElement).value)"
            />
            <VoiceMicButton
              :model-value="config.continuePrompt"
              @update:model-value="(val) => setField('continuePrompt', val)"
            />
          </div>
        </div>

        <div class="row">
          <label class="label">死循环反思纠偏指令</label>
          <div class="textarea-voice-wrap">
            <textarea
              class="textarea"
              :value="config.reflectionPrompt"
              @input="setField('reflectionPrompt', ($event.target as HTMLTextAreaElement).value)"
            />
            <VoiceMicButton
              :model-value="config.reflectionPrompt"
              @update:model-value="(val) => setField('reflectionPrompt', val)"
            />
          </div>
        </div>

        <div class="row">
          <label class="label">独立子 Agent 交叉验收指令（占位符 {verified_keyword}）</label>
          <div class="textarea-voice-wrap">
            <textarea
              class="textarea"
              :value="config.verificationPrompt"
              @input="setField('verificationPrompt', ($event.target as HTMLTextAreaElement).value)"
            />
            <VoiceMicButton
              :model-value="config.verificationPrompt"
              @update:model-value="(val) => setField('verificationPrompt', val)"
            />
          </div>
        </div>

        <div class="row" style="margin-bottom: 0">
          <label class="label">最终验收关键词</label>
          <input
            type="text"
            class="input"
            :value="config.verifiedKeyword"
            @input="setField('verifiedKeyword', ($event.target as HTMLInputElement).value)"
          />
        </div>
      </div>
    </div>
  </div>
</template>
