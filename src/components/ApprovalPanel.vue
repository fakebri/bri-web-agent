<script setup lang="ts">
import { computed, ref } from 'vue';
import type {
  AgentConfig,
  ApprovalClickAction,
  ApprovalMode,
  TabSessionState,
} from '../core/types';
import { getNormalizedMcpList } from '../core/state-machine';
import { describeSessionAllowRule } from '../core/permission-guard';
import AutoReplyPanel from './AutoReplyPanel.vue';

const props = defineProps<{
  config: AgentConfig;
  session: TabSessionState | null;
  availableMcps?: string[];
  discoveringMcps?: boolean;
  discoverMcpError?: string | null;
}>();

const emit = defineEmits<{
  updateConfig: [patch: Partial<AgentConfig>];
  approvalDecision: [decision: 'allow_once' | 'allow_session' | 'deny', denyFeedback?: string];
  discoverMcps: [];
  revokeSessionAllow: [rule: string];
}>();

const denyReason = ref('');
const customMcpInput = ref('');
const rulesOpen = ref(false);

const approvalSummaryDesc = computed(() => {
  if (props.config.approvalMode === 'auto_all') return '已开启完全自动放行，不再拦截任何调用';
  if (props.config.approvalMode === 'manual_all') return '所有工具调用均暂停等待人工确认';
  if (props.config.approvalMode === 'auto_safe') return '自动放行非黑名单操作，拦截高危操作';
  return '自动放行白名单工具，拦截高危操作';
});

function setField<K extends keyof AgentConfig>(key: K, value: AgentConfig[K]) {
  emit('updateConfig', { [key]: value });
}

const selectedMcps = computed(() => getNormalizedMcpList(props.config.mcpMention));

const allMcpOptions = computed(() => {
  const seen = new Set<string>();
  const list: string[] = [];
  for (const name of [...selectedMcps.value, ...(props.availableMcps || [])]) {
    const clean = name.trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    list.push(clean);
  }
  return list;
});

function isSelected(name: string): boolean {
  const target = name.toLowerCase();
  return selectedMcps.value.some((n) => n.toLowerCase() === target);
}

function toggleMcp(name: string) {
  const target = name.toLowerCase();
  const next = isSelected(name)
    ? selectedMcps.value.filter((n) => n.toLowerCase() !== target)
    : [...selectedMcps.value, name];
  setField('mcpMention', next.join(', '));
}

function submitDeny() {
  const reason = denyReason.value.trim();
  denyReason.value = '';
  emit('approvalDecision', 'deny', reason || undefined);
}

function addCustomMcp() {
  const clean = customMcpInput.value.trim().replace(/^@+/, '').trim();
  if (!clean) return;
  if (!isSelected(clean)) {
    setField('mcpMention', [...selectedMcps.value, clean].join(', '));
  }
  customMcpInput.value = '';
}
</script>

<template>
  <!-- 1. Active Pending Approval Card -->
  <div
    v-if="session?.pendingApproval"
    class="card"
    :style="{
      borderColor:
        session.pendingApproval.riskLevel === 'high'
          ? 'rgba(242, 139, 130, 0.55)'
          : 'rgba(253, 214, 99, 0.45)',
    }"
  >
    <div class="section-title">
      <span
        :style="{
          color: session.pendingApproval.riskLevel === 'high' ? 'var(--danger)' : 'var(--warn)',
        }"
      >
        {{
          session.pendingApproval.riskLevel === 'high'
            ? '高危调用拦截 · 待审批'
            : 'MCP 工具调用 · 待审批'
        }}
      </span>
      <span
        class="badge"
        :class="session.pendingApproval.riskLevel === 'high' ? 'badge-danger' : 'badge-warn'"
      >
        {{ session.pendingApproval.matchedRule }}
      </span>
    </div>

    <div style="font-weight: 700; margin-bottom: 5px; word-break: break-all">
      {{ session.pendingApproval.toolName }}
    </div>
    <div
      style="
        background: var(--surface-2);
        border-radius: 8px;
        padding: 8px;
        font-size: 11.5px;
        color: var(--muted);
        max-height: 110px;
        overflow-y: auto;
        margin-bottom: 8px;
        word-break: break-word;
      "
    >
      {{ session.pendingApproval.summary }}
    </div>

    <div class="row">
      <input
        v-model="denyReason"
        class="input"
        placeholder="若拒绝，可填原因让模型换安全方案（留空则直接拒绝）"
      />
    </div>

    <div style="display: flex; gap: 6px; flex-wrap: wrap">
      <button
        type="button"
        class="btn btn-ok"
        style="flex: 1"
        @click="emit('approvalDecision', 'allow_once')"
      >
        放行一次
      </button>
      <button
        v-if="session.pendingApproval.riskLevel !== 'high'"
        type="button"
        class="btn btn-primary"
        style="flex: 1"
        @click="emit('approvalDecision', 'allow_session')"
      >
        本会话白名单
      </button>
      <button type="button" class="btn btn-danger" style="flex: 1" @click="submitDeny">拒绝</button>
    </div>
  </div>

  <!-- 2. Auto-Attach @ MCP Tools (Clean Pill Chips) -->
  <div class="card">
    <div class="section-title">
      <span
        >自动附带 @ 工具
        <span style="font-size: 10.5px; font-weight: 400; color: var(--muted)"
          >（仅任务模式）</span
        ></span
      >
      <button
        type="button"
        class="text-action-btn"
        :disabled="discoveringMcps"
        @click="emit('discoverMcps')"
      >
        {{ discoveringMcps ? '获取中…' : '↻ 获取' }}
      </button>
    </div>

    <div v-if="allMcpOptions.length > 0" class="mcp-chip-grid">
      <button
        v-for="tool in allMcpOptions"
        :key="tool"
        type="button"
        class="mcp-chip"
        :class="{ active: isSelected(tool) }"
        :title="isSelected(tool) ? '点击取消附带' : '点击自动附带'"
        @click="toggleMcp(tool)"
      >
        <span class="mcp-chip-text">@{{ tool }}</span>
      </button>
    </div>
    <div v-else style="font-size: 11px; color: var(--muted); padding: 2px 0 4px">
      点「↻ 获取」读取页面工具，或手动添加
    </div>

    <div v-if="discoverMcpError" style="font-size: 11px; color: var(--warn); margin-top: 6px">
      {{ discoverMcpError }}
    </div>

    <div class="mcp-add-row">
      <input
        v-model="customMcpInput"
        type="text"
        class="input"
        style="flex: 1; padding: 5px 8px; font-size: 11.5px"
        placeholder="手动补充工具名，回车添加…"
        @keydown.enter.prevent="addCustomMcp"
      />
      <button
        type="button"
        class="btn btn-ghost"
        style="padding: 5px 10px; font-size: 11.5px"
        @click="addCustomMcp"
      >
        添加
      </button>
    </div>

    <div class="setting-row setting-row-divider">
      <div class="setting-info">
        <span class="setting-label">自动点选 @ 下拉菜单</span>
        <span class="setting-desc">发送时自动点选 @ 菜单</span>
      </div>
      <button
        type="button"
        role="switch"
        class="ios-switch"
        :aria-checked="config.autoPickMention"
        aria-label="自动点选 @ 下拉菜单"
        @click="setField('autoPickMention', !config.autoPickMention)"
      >
        <span class="ios-switch-thumb" />
      </button>
    </div>
  </div>

  <!-- 2.5. Global Project Context & Docs Auto-Load -->
  <div class="card">
    <div class="setting-row">
      <div class="setting-info">
        <span class="setting-label" style="font-size: 12.5px; font-weight: 600"
          >项目上下文与规范</span
        >
        <span class="setting-desc">新对话首轮自动附带项目地址与规范文档</span>
      </div>
      <button
        type="button"
        role="switch"
        class="ios-switch"
        :aria-checked="config.autoLoadProjectDocs"
        aria-label="项目上下文与规范"
        @click="setField('autoLoadProjectDocs', !config.autoLoadProjectDocs)"
      >
        <span class="ios-switch-thumb" />
      </button>
    </div>

    <div v-if="config.autoLoadProjectDocs" class="setting-row-divider">
      <div class="row">
        <label class="label">项目地址（留空则不提供）</label>
        <input
          type="text"
          class="input"
          style="font-family: ui-monospace, Consolas, monospace"
          placeholder="例如 D:\Repos\my-project"
          :value="config.projectPath"
          @input="setField('projectPath', ($event.target as HTMLInputElement).value)"
        />
      </div>
      <div class="grid-2">
        <div>
          <label class="label">自动读取文档</label>
          <input
            type="text"
            class="input"
            placeholder="AGENTS.md, CLAUDE.md"
            :value="config.projectDocFiles"
            @input="setField('projectDocFiles', ($event.target as HTMLInputElement).value)"
          />
        </div>
        <div>
          <label class="label">生效范围</label>
          <select
            class="select"
            :value="config.projectDocsScope"
            @change="
              setField(
                'projectDocsScope',
                ($event.target as HTMLSelectElement).value as 'task_mode' | 'all'
              )
            "
          >
            <option value="task_mode">仅任务模式</option>
            <option value="all">全部对话</option>
          </select>
        </div>
      </div>
    </div>
  </div>

  <!-- 3. Global MCP Auto-Approval Settings -->
  <div class="card">
    <div class="setting-row">
      <div class="setting-info">
        <span class="setting-label" style="font-size: 12.5px; font-weight: 600"
          >MCP 工具调用自动审批</span
        >
        <span class="setting-desc">{{ approvalSummaryDesc }}</span>
      </div>
      <button
        type="button"
        role="switch"
        class="ios-switch"
        :aria-checked="config.globalAutoApproval"
        aria-label="MCP 工具调用自动审批"
        @click="setField('globalAutoApproval', !config.globalAutoApproval)"
      >
        <span class="ios-switch-thumb" />
      </button>
    </div>

    <div class="row setting-row-divider">
      <label class="label">审批策略</label>
      <select
        class="select"
        :value="config.approvalMode"
        @change="
          setField('approvalMode', ($event.target as HTMLSelectElement).value as ApprovalMode)
        "
      >
        <option value="auto_whitelist">白名单自动放行，其余弹窗人工审批（推荐）</option>
        <option value="auto_safe">除黑名单高危操作外，其余全部自动放行</option>
        <option value="auto_all">完全自动放行（跳过黑白名单，慎用）</option>
        <option value="manual_all">全部交由人工审批</option>
      </select>
      <div
        v-if="config.approvalMode === 'auto_all'"
        style="font-size: 11px; color: var(--danger); margin-top: 4px"
      >
        ⚠ 跳过全部黑白名单与计划期拦截，所有工具调用将直接放行
      </div>
    </div>

    <div v-if="config.approvalMode !== 'manual_all'" class="row setting-row-divider">
      <label class="label">自动审批点击按钮</label>
      <select
        class="select"
        :value="config.approvalClickAction"
        @change="
          setField(
            'approvalClickAction',
            ($event.target as HTMLSelectElement).value as ApprovalClickAction
          )
        "
      >
        <option value="allow_once">允许一次（无则点通用允许）</option>
        <option value="allow_session">本会话始终允许（默认，无则退回允许一次）</option>
        <option value="always_allow">始终允许（无则退回会话/一次）</option>
      </select>
      <div
        v-if="config.approvalClickAction === 'always_allow'"
        style="font-size: 11px; color: var(--warn); margin-top: 4px"
      >
        Gemini 会记住永久授权，后续同类调用不再弹窗
      </div>
    </div>

    <div v-if="session && session.sessionAllowList.length > 0" class="row setting-row-divider">
      <label class="label">本会话白名单（点 ✕ 撤销）</label>
      <div
        v-for="rule in session.sessionAllowList"
        :key="rule"
        style="display: flex; align-items: center; gap: 6px; font-size: 11.5px; margin-bottom: 4px"
      >
        <span style="flex: 1; word-break: break-all; color: var(--muted)">
          {{ describeSessionAllowRule(rule) }}
        </span>
        <button
          type="button"
          class="text-action-btn"
          title="撤销这条规则"
          @click="emit('revokeSessionAllow', rule)"
        >
          ✕
        </button>
      </div>
    </div>

    <div
      class="sub-heading collapse-head"
      :style="{ marginBottom: rulesOpen ? '6px' : '0' }"
      @click="rulesOpen = !rulesOpen"
    >
      <span>自定义黑白名单规则 {{ rulesOpen ? '▴' : '▾' }}</span>
      <span class="collapse-meta">白名单放行 · 黑名单拦截</span>
    </div>

    <div v-if="rulesOpen">
      <div class="row">
        <label class="label">自动放行白名单（关键词/正则，逗号或换行分隔）</label>
        <textarea
          class="textarea"
          :value="config.approvalWhitelist"
          @input="setField('approvalWhitelist', ($event.target as HTMLTextAreaElement).value)"
        />
      </div>

      <div class="row" style="margin-bottom: 0">
        <label class="label">高危黑名单（始终拦截，支持正则，每行一条）</label>
        <textarea
          class="textarea"
          style="min-height: 86px; font-family: ui-monospace, Consolas, monospace"
          :value="config.approvalBlacklist"
          @input="setField('approvalBlacklist', ($event.target as HTMLTextAreaElement).value)"
        />
      </div>
    </div>
  </div>

  <!-- 5. Keyword Auto-Reply -->
  <AutoReplyPanel :config="config" @update-config="emit('updateConfig', $event)" />
</template>
