<script setup lang="ts">
import { computed, ref } from 'vue';
import type { AgentConfig, AutoReplyRule } from '../core/types';

const props = defineProps<{
  config: AgentConfig;
}>();

const emit = defineEmits<{
  updateConfig: [patch: Partial<AgentConfig>];
}>();

const rulesOpen = ref(true);

const rules = computed<AutoReplyRule[]>(() =>
  Array.isArray(props.config.autoReplyRules) ? props.config.autoReplyRules : []
);

const enabledRuleCount = computed(
  () => rules.value.filter((r) => r.enabled && r.pattern.trim() && r.replyText.trim()).length
);

function setField<K extends keyof AgentConfig>(key: K, value: AgentConfig[K]) {
  emit('updateConfig', { [key]: value });
}

function updateRules(next: AutoReplyRule[]) {
  setField('autoReplyRules', next);
}

function patchRule(id: string, patch: Partial<AutoReplyRule>) {
  updateRules(rules.value.map((r) => (r.id === id ? { ...r, ...patch } : r)));
}

function addRule() {
  const id = `rule-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  updateRules([
    ...rules.value,
    {
      id,
      enabled: true,
      pattern: '',
      replyText: '',
      useRegex: false,
      ignoreCase: true,
    },
  ]);
  rulesOpen.value = true;
}

function removeRule(id: string) {
  updateRules(rules.value.filter((r) => r.id !== id));
}
</script>

<template>
  <div class="card">
    <div class="inset-row" style="padding: 0; margin-bottom: 8px">
      <div class="setting-info">
        <span class="setting-label">关键词自动回复</span>
        <span class="setting-desc">
          检测到模型回应包含指定文本后自动发送预设消息（普通对话与 Goal 均生效）
        </span>
      </div>
      <button
        type="button"
        role="switch"
        class="ios-switch"
        :aria-checked="config.autoReplyEnabled"
        aria-label="关键词自动回复"
        @click="setField('autoReplyEnabled', !config.autoReplyEnabled)"
      >
        <span class="ios-switch-thumb" />
      </button>
    </div>

    <div
      class="sub-heading collapse-head"
      :style="{ marginBottom: rulesOpen ? '8px' : '0' }"
      @click="rulesOpen = !rulesOpen"
    >
      <span>自动回复规则 {{ rulesOpen ? '▴' : '▾' }}</span>
      <span class="collapse-meta">已启用 {{ enabledRuleCount }}/{{ rules.length }} 条</span>
    </div>

    <div v-if="rulesOpen">
      <div class="row" style="display: flex; align-items: center; gap: 8px">
        <label class="label" style="margin: 0; white-space: nowrap">回应稳定等待（秒）</label>
        <input
          type="number"
          min="1"
          max="60"
          class="input"
          style="width: 72px"
          :value="config.autoReplyCooldownSec"
          @input="
            setField(
              'autoReplyCooldownSec',
              Math.min(60, Math.max(1, Number(($event.target as HTMLInputElement).value) || 2))
            )
          "
        />
        <span style="font-size: 11px; color: var(--muted)">防流式未完就误触发</span>
      </div>

      <div
        v-for="(rule, idx) in rules"
        :key="rule.id"
        style="
          border: 1px solid var(--border);
          border-radius: 8px;
          padding: 8px;
          margin-bottom: 8px;
          background: rgba(255, 255, 255, 0.02);
        "
      >
        <div style="display: flex; align-items: center; gap: 6px; margin-bottom: 6px">
          <label
            style="display: flex; align-items: center; gap: 5px; font-size: 11.5px; cursor: pointer"
          >
            <input
              type="checkbox"
              :checked="rule.enabled"
              @change="patchRule(rule.id, { enabled: ($event.target as HTMLInputElement).checked })"
            />
            <span>规则 #{{ idx + 1 }}</span>
          </label>
          <label
            style="
              display: flex;
              align-items: center;
              gap: 3px;
              font-size: 11px;
              color: var(--muted);
              margin-left: auto;
              cursor: pointer;
            "
          >
            <input
              type="checkbox"
              :checked="Boolean(rule.useRegex)"
              @change="
                patchRule(rule.id, { useRegex: ($event.target as HTMLInputElement).checked })
              "
            />
            <span>正则</span>
          </label>
          <label
            style="
              display: flex;
              align-items: center;
              gap: 3px;
              font-size: 11px;
              color: var(--muted);
              cursor: pointer;
            "
          >
            <input
              type="checkbox"
              :checked="rule.ignoreCase !== false"
              @change="
                patchRule(rule.id, { ignoreCase: ($event.target as HTMLInputElement).checked })
              "
            />
            <span>忽略大小写</span>
          </label>
          <button
            type="button"
            class="text-action-btn"
            title="删除此规则"
            @click="removeRule(rule.id)"
          >
            ✕
          </button>
        </div>

        <div class="row" style="margin-bottom: 6px">
          <label class="label">当回应包含（触发词）</label>
          <input
            type="text"
            class="input"
            style="font-family: ui-monospace, Consolas, monospace"
            placeholder="例如：REQUESTING_SUBAGENT_QUOTA"
            :value="rule.pattern"
            @input="patchRule(rule.id, { pattern: ($event.target as HTMLInputElement).value })"
          />
        </div>

        <div class="row" style="margin-bottom: 0">
          <label class="label">自动发送的消息</label>
          <textarea
            class="textarea"
            style="min-height: 44px"
            placeholder="命中后自动发送给 Gemini 的内容…"
            :value="rule.replyText"
            @input="patchRule(rule.id, { replyText: ($event.target as HTMLTextAreaElement).value })"
          />
        </div>
      </div>

      <button type="button" class="btn btn-ghost btn-sm" style="width: 100%" @click="addRule">
        + 添加自动回复规则
      </button>
    </div>
  </div>
</template>
