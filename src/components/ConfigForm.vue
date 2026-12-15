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
  <!-- 1. Initial Goal Prompt -->
  <div class="card">
    <label class="label">初始目标 Prompt（留空则直接接管当前对话）</label>
    <textarea
      class="textarea"
      style="min-height: 52px"
      placeholder="例如：先给出实施方案并输出 [PLAN_READY] 等我确认，全部测试通过后再输出 [GOAL_DONE]"
      :value="config.initialGoal"
      @input="setField('initialGoal', ($event.target as HTMLTextAreaElement).value)"
    />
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
