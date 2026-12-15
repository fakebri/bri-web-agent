<script setup lang="ts">
import { computed, ref } from 'vue';
import type { AgentConfig } from '../core/types';

const props = defineProps<{
  config: AgentConfig;
}>();

const emit = defineEmits<{
  update: [patch: Partial<AgentConfig>];
}>();

const advancedOpen = ref(false);
const promptsOpen = ref(false);

function setField<K extends keyof AgentConfig>(key: K, value: AgentConfig[K]) {
  emit('update', { [key]: value });
}

const advancedSummary = computed(() => {
  const rounds = props.config.maxRounds > 0 ? `${props.config.maxRounds}轮` : '无限轮';
  return `${rounds} · 超时 ${props.config.stallTimeoutSec}s · 重试 ${props.config.maxAutoRetries}次`;
});
</script>

<template>
  <!-- 1. Compact High-Frequency Goal Controls -->
  <div class="card">
    <div class="row">
      <label class="label">初始目标 Prompt（留空则直接接管当前对话）</label>
      <textarea
        class="textarea"
        style="min-height: 48px"
        placeholder="例如：先给出实施方案并输出 [PLAN_READY] 等我确认，全部测试通过后再输出 [GOAL_DONE]"
        :value="config.initialGoal"
        @input="setField('initialGoal', ($event.target as HTMLTextAreaElement).value)"
      />
    </div>

    <div class="toggle-chip-row">
      <button
        type="button"
        class="mcp-chip"
        :class="{ active: config.planFirstMode }"
        title="首轮只读调研并输出方案后自动暂停，等确认后再动手"
        @click="setField('planFirstMode', !config.planFirstMode)"
      >
        {{ config.planFirstMode ? '✓ ' : '' }}先出计划
      </button>
      <button
        type="button"
        class="mcp-chip"
        :class="{ active: config.orchestratorParallelMode }"
        title="主 Agent 拆分子任务并派发多个并行子 Agent 同时处理"
        @click="setField('orchestratorParallelMode', !config.orchestratorParallelMode)"
      >
        {{ config.orchestratorParallelMode ? '✓ ' : '' }}主从并行
      </button>
      <button
        type="button"
        class="mcp-chip"
        :class="{ active: config.verificationGate }"
        title="完工前强制派发干净上下文的独立子 Agent 交叉验收"
        @click="setField('verificationGate', !config.verificationGate)"
      >
        {{ config.verificationGate ? '✓ ' : '' }}独立交叉验收
      </button>
      <button
        type="button"
        class="mcp-chip"
        :class="{ active: config.requireHumanReviewOnDone }"
        @click="setField('requireHumanReviewOnDone', !config.requireHumanReviewOnDone)"
      >
        {{ config.requireHumanReviewOnDone ? '✓ ' : '' }}完工人工验收
      </button>
      <button
        type="button"
        class="mcp-chip"
        :class="{ active: config.taskModeOnly }"
        @click="setField('taskModeOnly', !config.taskModeOnly)"
      >
        {{ config.taskModeOnly ? '✓ ' : '' }}仅任务模式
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
              setField('maxRounds', Math.max(0, Number(($event.target as HTMLInputElement).value) || 0))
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
              setField('cooldownSec', Math.max(1, Number(($event.target as HTMLInputElement).value) || 4))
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

      <div class="toggle-chip-row row">
        <button
          type="button"
          class="mcp-chip"
          :class="{ active: config.autoResumeOnQuotaReset }"
          @click="setField('autoResumeOnQuotaReset', !config.autoResumeOnQuotaReset)"
        >
          {{ config.autoResumeOnQuotaReset ? '✓ ' : '' }}额度重置自动续跑
        </button>
        <button
          type="button"
          class="mcp-chip"
          :class="{ active: config.desktopNotify }"
          @click="setField('desktopNotify', !config.desktopNotify)"
        >
          {{ config.desktopNotify ? '✓ ' : '' }}系统通知
        </button>
      </div>

      <!-- Watchdog Parameters -->
      <div class="sub-heading">看门狗与容错</div>
      <div class="grid-2 row">
        <div>
          <label class="label">生成假死超时（秒）</label>
          <input
            type="number"
            min="30"
            max="600"
            class="input"
            :value="config.stallTimeoutSec"
            @input="
              setField(
                'stallTimeoutSec',
                Math.max(30, Number(($event.target as HTMLInputElement).value) || 90)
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
          <textarea
            class="textarea"
            :value="config.continuePrompt"
            @input="setField('continuePrompt', ($event.target as HTMLTextAreaElement).value)"
          />
        </div>

        <div class="row">
          <label class="label">死循环反思纠偏指令</label>
          <textarea
            class="textarea"
            :value="config.reflectionPrompt"
            @input="setField('reflectionPrompt', ($event.target as HTMLTextAreaElement).value)"
          />
        </div>

        <div class="row">
          <label class="label">独立子 Agent 交叉验收指令（占位符 {verified_keyword}）</label>
          <textarea
            class="textarea"
            :value="config.verificationPrompt"
            @input="setField('verificationPrompt', ($event.target as HTMLTextAreaElement).value)"
          />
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
