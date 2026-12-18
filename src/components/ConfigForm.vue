<script setup lang="ts">
import { computed, ref } from 'vue';
import VoiceMicButton from './VoiceMicButton.vue';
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
    <label class="label">目标</label>
    <div class="textarea-voice-wrap">
      <textarea
        class="textarea"
        style="min-height: 54px"
        placeholder="输入目标，留空则接管当前对话…"
        :value="config.initialGoal"
        @input="setField('initialGoal', ($event.target as HTMLTextAreaElement).value)"
      />
      <VoiceMicButton
        :model-value="config.initialGoal"
        @update:model-value="(val) => setField('initialGoal', val)"
      />
    </div>
  </div>

  <!-- 1.5. Goal Guard -->
  <div class="card card-list">
    <div class="inset-row">
      <div class="setting-info">
        <span class="setting-label">仅任务模式</span>
        <span class="setting-desc">启动时自动切换，普通对话暂停提醒</span>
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
