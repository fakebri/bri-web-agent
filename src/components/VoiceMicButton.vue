<script lang="ts">
// Module-level singleton stopper so only one mic session runs at a time
let activeStopper: (() => void) | null = null;
</script>

<script setup lang="ts">
import { onUnmounted, ref } from 'vue';

const props = defineProps<{
  modelValue: string;
  lang?: string;
}>();

const emit = defineEmits<{
  'update:modelValue': [value: string];
}>();

const listening = ref(false);
const errorMsg = ref<string | null>(null);
let recognition: any = null;
let baseText = '';
let finalizedText = '';
let errTimer: number | null = null;

function showError(msg: string) {
  errorMsg.value = msg;
  if (errTimer !== null) window.clearTimeout(errTimer);
  errTimer = window.setTimeout(() => {
    errorMsg.value = null;
  }, 4500);
}

function getSpeechRecognitionCtor(): any {
  const w = window as any;
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

function joinText(prefix: string, addition: string): string {
  const add = addition.trim();
  if (!add) return prefix;
  if (!prefix) return add;
  const needSpace = /[A-Za-z0-9]$/.test(prefix) && /^[A-Za-z0-9]/.test(add);
  return `${prefix}${needSpace ? ' ' : ''}${add}`;
}

function stopListening() {
  if (recognition) {
    try {
      recognition.stop();
    } catch {}
    recognition = null;
  }
  listening.value = false;
  if (activeStopper === stopListening) {
    activeStopper = null;
  }
}

async function toggleListening() {
  if (listening.value) {
    stopListening();
    return;
  }

  const Ctor = getSpeechRecognitionCtor();
  if (!Ctor) {
    showError('当前浏览器不支持语音识别');
    return;
  }

  if (activeStopper && activeStopper !== stopListening) {
    activeStopper();
  }

  errorMsg.value = null;
  baseText = props.modelValue || '';
  finalizedText = '';

  try {
    const rec = new Ctor();
    rec.lang = props.lang || 'zh-CN';
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;

    rec.onstart = () => {
      listening.value = true;
      activeStopper = stopListening;
    };

    rec.onresult = (event: any) => {
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const res = event.results[i];
        const transcript = res?.[0]?.transcript || '';
        if (res.isFinal) {
          finalizedText += transcript;
        } else {
          interim += transcript;
        }
      }
      const combined = finalizedText + interim;
      emit('update:modelValue', joinText(baseText, combined));
    };

    rec.onerror = (event: any) => {
      const code = event?.error || '';
      if (code === 'no-speech' || code === 'aborted') {
        return;
      }
      if (code === 'not-allowed' || code === 'service-not-allowed') {
        showError('麦克风权限被拒绝，请在浏览器地址栏允许麦克风权限');
      } else if (code === 'audio-capture') {
        showError('未检测到可用麦克风设备');
      } else if (code === 'network') {
        showError('语音识别服务网络异常，请检查网络或代理');
      } else {
        showError(`语音识别失败 (${code || 'unknown'})`);
      }
      stopListening();
    };

    rec.onend = () => {
      listening.value = false;
      recognition = null;
      if (activeStopper === stopListening) {
        activeStopper = null;
      }
    };

    recognition = rec;
    rec.start();
  } catch (err) {
    showError(err instanceof Error ? err.message : '无法启动语音识别');
    stopListening();
  }
}

onUnmounted(() => {
  if (errTimer !== null) window.clearTimeout(errTimer);
  if (recognition) {
    try {
      recognition.abort();
    } catch {}
    recognition = null;
  }
  if (activeStopper === stopListening) {
    activeStopper = null;
  }
});
</script>

<template>
  <button
    type="button"
    class="voice-mic-btn"
    :class="{ listening }"
    :title="listening ? '点击停止语音输入' : '点击语音输入（支持中英混说）'"
    :aria-label="listening ? '停止语音输入' : '开始语音输入'"
    @click.stop="toggleListening"
  >
    <svg
      v-if="!listening"
      viewBox="0 0 24 24"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <rect x="9" y="2" width="6" height="12" rx="3" />
      <path d="M5 10a7 7 0 0 0 14 0" />
      <line x1="12" y1="17" x2="12" y2="21" />
      <line x1="8" y1="21" x2="16" y2="21" />
    </svg>
    <svg
      v-else
      viewBox="0 0 24 24"
      width="13"
      height="13"
      fill="currentColor"
    >
      <rect x="6" y="6" width="12" height="12" rx="2.5" />
    </svg>
  </button>
  <div v-if="errorMsg" class="voice-mic-err">{{ errorMsg }}</div>
</template>
