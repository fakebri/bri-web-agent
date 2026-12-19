<script setup lang="ts">
import { computed, ref } from 'vue';
import VoiceMicButton from './VoiceMicButton.vue';
import SkillCard from './SkillCard.vue';
import { resolveEffectiveTabConfig } from '../core/state-machine';
import {
  DEFAULT_SUBAGENT_TEMPLATES,
  TAB_MODE_OVERRIDE_KEYS,
  type AgentConfig,
  type OrchestratorMode,
  type PinnedAgentRule,
  type SubagentTemplate,
  type TabModeOverrideKey,
  type TabModeOverrides,
} from '../core/types';

const props = defineProps<{
  globalConfig: AgentConfig;
  effectiveConfig: AgentConfig;
  tabOverrides?: TabModeOverrides;
  hasTab: boolean;
  tabTitle?: string;
}>();

const emit = defineEmits<{
  updateGlobal: [patch: Partial<AgentConfig>];
  updateTab: [patch: TabModeOverrides];
  resetTab: [];
}>();

const templatesOpen = ref(false);
const agentSettingsOpen = ref(false);
const editingTplId = ref<string | null>(null);
const savedGlobalToast = ref(false);

const orchModeLabel = computed(() => {
  const m = displayConfig.value.orchestratorMode || 'free';
  if (m === 'template_pool') return '模板按需';
  if (m === 'pinned') return `指定调度 (${pinnedIds.value.length})`;
  return '自主拆分';
});

const displayConfig = computed<AgentConfig>(() =>
  props.hasTab ? props.effectiveConfig : props.globalConfig
);
const tabConfig = computed<AgentConfig>(() =>
  resolveEffectiveTabConfig(props.globalConfig, props.tabOverrides)
);
const selectedSkillIds = computed<string[]>(() =>
  props.hasTab ? tabConfig.value.enabledSkillIds || [] : props.globalConfig.enabledSkillIds || []
);
const overrideKeys = computed<Set<string>>(() => new Set(Object.keys(props.tabOverrides || {})));
const overrideCount = computed<number>(() => overrideKeys.value.size);

function isOverridden(key: TabModeOverrideKey): boolean {
  return props.hasTab && overrideKeys.value.has(key);
}

function setModeField<K extends TabModeOverrideKey>(key: K, value: AgentConfig[K]) {
  if (props.hasTab) {
    emit('updateTab', { [key]: value } as TabModeOverrides);
  } else {
    emit('updateGlobal', { [key]: value });
  }
}

function saveAsGlobalDefault() {
  const patch: Partial<AgentConfig> = {};
  for (const key of TAB_MODE_OVERRIDE_KEYS) {
    const val =
      key === 'enabledSkillIds' ? tabConfig.value.enabledSkillIds : displayConfig.value[key];
    (patch as Record<string, unknown>)[key] = Array.isArray(val) ? [...val] : val;
  }
  emit('updateGlobal', patch);
  if (props.hasTab && overrideCount.value > 0) {
    emit('resetTab');
  }
  savedGlobalToast.value = true;
  window.setTimeout(() => {
    savedGlobalToast.value = false;
  }, 1800);
}

const ORCH_MODE_OPTIONS: { value: OrchestratorMode; label: string }[] = [
  { value: 'free', label: '自主' },
  { value: 'template_pool', label: '模板按需' },
  { value: 'pinned', label: '指定调度' },
];

const PINNED_RULE_OPTIONS: { value: PinnedAgentRule; label: string }[] = [
  { value: 'restrict', label: '仅限所选' },
  { value: 'require', label: '强制调用' },
];

const templates = computed<SubagentTemplate[]>(() =>
  Array.isArray(props.globalConfig.subagentTemplates) &&
  props.globalConfig.subagentTemplates.length > 0
    ? props.globalConfig.subagentTemplates
    : DEFAULT_SUBAGENT_TEMPLATES
);

const pinnedIds = computed<string[]>(() =>
  Array.isArray(displayConfig.value.orchestratorPinnedIds)
    ? displayConfig.value.orchestratorPinnedIds
    : []
);

function togglePinnedTemplate(id: string) {
  const cur = new Set(pinnedIds.value);
  if (cur.has(id)) cur.delete(id);
  else cur.add(id);
  setModeField('orchestratorPinnedIds', Array.from(cur));
}

function updateTemplateField<K extends keyof SubagentTemplate>(
  id: string,
  key: K,
  value: SubagentTemplate[K]
) {
  const next = templates.value.map((t) => (t.id === id ? { ...t, [key]: value } : t));
  emit('updateGlobal', { subagentTemplates: next });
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
  emit('updateGlobal', { subagentTemplates: next });
  if (displayConfig.value.orchestratorMode === 'pinned') {
    setModeField('orchestratorPinnedIds', [...pinnedIds.value, id]);
  }
  templatesOpen.value = true;
  editingTplId.value = id;
}

function removeTemplate(id: string) {
  if (templates.value.length <= 1) return;
  const next = templates.value.filter((t) => t.id !== id);
  emit('updateGlobal', { subagentTemplates: next });
  if (pinnedIds.value.includes(id)) {
    setModeField(
      'orchestratorPinnedIds',
      pinnedIds.value.filter((pid) => pid !== id)
    );
  }
  if (editingTplId.value === id) editingTplId.value = null;
}

function resetDefaultTemplates() {
  const defaults = DEFAULT_SUBAGENT_TEMPLATES.map((t) => ({ ...t }));
  emit('updateGlobal', { subagentTemplates: defaults });
  setModeField('orchestratorPinnedIds', ['researcher', 'coder', 'tester']);
  editingTplId.value = null;
}

function toggleSkill(id: string) {
  const cur = new Set(selectedSkillIds.value);
  if (cur.has(id)) cur.delete(id);
  else cur.add(id);
  setModeField('enabledSkillIds', Array.from(cur));
}

function onSkillRemoved(id: string) {
  if (props.hasTab && props.tabOverrides?.enabledSkillIds?.includes(id)) {
    emit('updateTab', {
      enabledSkillIds: props.tabOverrides.enabledSkillIds.filter((sid) => sid !== id),
    });
  }
}
</script>

<template>
  <!-- Compact Per-Tab Scope Header -->
  <div class="card">
    <div class="mode-scope-head" style="justify-content: space-between; flex-wrap: nowrap">
      <div style="display: flex; align-items: center; gap: 6px; min-width: 0; white-space: nowrap">
        <span style="font-size: 12.5px; font-weight: 600; white-space: nowrap">
          {{ hasTab ? '本页模式' : '全局默认' }}
        </span>
        <span v-if="hasTab && overrideCount > 0" class="wf-scope-tag custom">
          已改 {{ overrideCount }} 项
        </span>
      </div>
      <div
        style="display: flex; align-items: center; gap: 8px; flex-shrink: 0; white-space: nowrap"
      >
        <button
          v-if="hasTab && overrideCount > 0"
          type="button"
          class="text-action-btn"
          @click="emit('resetTab')"
        >
          恢复全局
        </button>
        <button
          v-if="hasTab"
          type="button"
          class="text-action-btn"
          :style="savedGlobalToast ? { color: 'var(--ok)' } : undefined"
          @click="saveAsGlobalDefault"
        >
          {{ savedGlobalToast ? '已存默认 ✓' : '设为默认' }}
        </button>
      </div>
    </div>
    <div class="mode-scope-hint">仅影响当前页 · 输入框打 <code>/</code> 唤出命令</div>
  </div>

  <!-- 1. Plan Mode (Command-only) -->
  <div class="card card-list">
    <div class="inset-row">
      <div class="setting-info">
        <span class="setting-label">
          计划模式
          <code class="mode-cmd-chip">/plan</code>
        </span>
        <span class="setting-desc">仅命令触发，先只读出方案再执行</span>
      </div>
    </div>
  </div>

  <!-- 2. Multi-Agent (Orchestrator + Subagent Settings) -->
  <div class="card card-list">
    <div class="inset-row">
      <div class="setting-info">
        <span class="setting-label">
          多智能体并行
          <code class="mode-cmd-chip">/multi</code>
          <span v-if="isOverridden('orchestratorParallelMode')" class="mode-override-tag"
            >本页</span
          >
        </span>
        <span class="setting-desc">派发子 Agent 并行处理</span>
      </div>
      <button
        type="button"
        role="switch"
        class="ios-switch"
        :aria-checked="displayConfig.orchestratorParallelMode"
        aria-label="多智能体并行"
        @click="setModeField('orchestratorParallelMode', !displayConfig.orchestratorParallelMode)"
      >
        <span class="ios-switch-thumb" />
      </button>
    </div>

    <div class="inset-row">
      <div class="setting-info">
        <span class="setting-label">等待子 Agent 完成</span>
        <span class="setting-desc">全局生效，子智能体运行中暂不打断</span>
      </div>
      <button
        type="button"
        role="switch"
        class="ios-switch"
        :aria-checked="globalConfig.waitForSubagents !== false"
        aria-label="等待子 Agent 完成"
        @click="emit('updateGlobal', { waitForSubagents: globalConfig.waitForSubagents === false })"
      >
        <span class="ios-switch-thumb" />
      </button>
    </div>

    <!-- Subagent Settings Entry -->
    <div class="inset-row" style="cursor: pointer" @click="agentSettingsOpen = !agentSettingsOpen">
      <div class="setting-info">
        <span class="setting-label">
          智能体设置
          <span v-if="isOverridden('orchestratorMode')" class="mode-override-tag">本页</span>
        </span>
        <span class="setting-desc">{{ orchModeLabel }} · {{ templates.length }} 个模板</span>
      </div>
      <button type="button" class="text-action-btn" style="flex-shrink: 0">
        {{ agentSettingsOpen || displayConfig.orchestratorParallelMode ? '收起 ▴' : '配置 ▾' }}
      </button>
    </div>

    <!-- Orchestrator Mode & Subagent Templates Sub-Panel -->
    <div v-if="agentSettingsOpen || displayConfig.orchestratorParallelMode" class="orch-subpanel">
      <div class="segmented" role="radiogroup" aria-label="主从编排模式">
        <button
          v-for="opt in ORCH_MODE_OPTIONS"
          :key="opt.value"
          type="button"
          class="seg-item"
          :class="{ active: (displayConfig.orchestratorMode || 'free') === opt.value }"
          @click="setModeField('orchestratorMode', opt.value)"
        >
          {{ opt.label }}
        </button>
      </div>

      <div v-if="(displayConfig.orchestratorMode || 'free') === 'free'" class="orch-bar-head">
        <span class="orch-hint">
          主 Agent 自主拆分子任务并动态编写子代理角色与指令（自动附加文件写边界防冲突约束）。
        </span>
        <button
          type="button"
          class="text-action-btn"
          style="flex-shrink: 0"
          @click="templatesOpen = !templatesOpen"
        >
          模板库 {{ templatesOpen ? '▴' : '▾' }}
        </button>
      </div>

      <template v-else-if="displayConfig.orchestratorMode === 'template_pool'">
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

      <template v-else>
        <div class="orch-rule-row">
          <span class="orch-hint">
            {{
              displayConfig.orchestratorPinnedRule === 'require'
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
              :class="{ active: (displayConfig.orchestratorPinnedRule || 'restrict') === r.value }"
              @click="setModeField('orchestratorPinnedRule', r.value)"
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
      <div v-if="templatesOpen" class="orch-tpl-manager">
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
  </div>

  <!-- 3. Independent Evaluator -->
  <div class="card card-list">
    <div class="inset-row">
      <div class="setting-info">
        <span class="setting-label">
          独立交叉验收
          <code class="mode-cmd-chip">/verify</code>
          <span v-if="isOverridden('verificationGate')" class="mode-override-tag">本页</span>
        </span>
        <span class="setting-desc">完工前由独立子 Agent 交叉审查</span>
      </div>
      <button
        type="button"
        role="switch"
        class="ios-switch"
        :aria-checked="displayConfig.verificationGate"
        aria-label="独立交叉验收"
        @click="setModeField('verificationGate', !displayConfig.verificationGate)"
      >
        <span class="ios-switch-thumb" />
      </button>
    </div>
  </div>

  <!-- 4. Skill Library -->
  <SkillCard
    :global-config="globalConfig"
    :selected-ids="selectedSkillIds"
    :overridden="isOverridden('enabledSkillIds')"
    @toggle="toggleSkill"
    @update-global="(patch) => emit('updateGlobal', patch)"
    @removed="onSkillRemoved"
  />
</template>
