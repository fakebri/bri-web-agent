<script setup lang="ts">
import { computed } from 'vue';
import type { UpdateState } from '../core/types';
import { formatClock } from '../composables/usePanelController';

const props = defineProps<{
  update: UpdateState;
  variant: 'banner' | 'card';
}>();

const emit = defineEmits<{
  check: [];
  dismiss: [];
}>();

const statusText = computed(() => {
  const u = props.update;
  if (u.checking) return '检查中…';
  if (u.error) return u.error;
  if (u.hasUpdate && u.latestVersion) return `发现新版本 v${u.latestVersion}`;
  if (u.checkedAt) return `已是最新 · ${formatClock(u.checkedAt)}`;
  return '每 6 小时自动检测 GitHub Releases';
});
</script>

<template>
  <div
    v-if="variant === 'banner' && update.hasUpdate && update.latestVersion"
    style="
      display: flex;
      align-items: center;
      gap: 6px;
      background: rgba(138, 180, 248, 0.12);
      border: 1px solid rgba(138, 180, 248, 0.35);
      border-radius: 8px;
      padding: 6px 9px;
      font-size: 11.5px;
      margin-bottom: 8px;
    "
  >
    <span style="flex: 1; min-width: 0; overflow-wrap: anywhere">
      发现新版本 <strong>v{{ update.latestVersion }}</strong>
      <span style="color: var(--muted)">（当前 v{{ update.currentVersion }}）</span>
    </span>
    <a
      class="gum-link"
      :href="update.releaseUrl"
      target="_blank"
      rel="noopener noreferrer"
      style="flex-shrink: 0; font-weight: 600"
    >
      下载 ↗
    </a>
    <button
      type="button"
      class="text-action-btn"
      title="忽略此版本提醒"
      aria-label="忽略此版本提醒"
      style="flex-shrink: 0; padding: 0 2px"
      @click="emit('dismiss')"
    >
      ×
    </button>
  </div>

  <div v-else-if="variant === 'card'" class="card">
    <div class="section-title" style="margin-bottom: 4px">
      <span style="display: flex; align-items: center; gap: 6px">
        <span>版本更新</span>
        <span class="badge" :class="update.hasUpdate ? 'badge-ok' : 'badge-muted'">
          v{{ update.currentVersion }}
        </span>
      </span>
      <span style="display: flex; align-items: center; gap: 8px">
        <a
          v-if="update.hasUpdate"
          :href="update.releaseUrl"
          target="_blank"
          rel="noopener noreferrer"
          style="color: var(--accent); font-size: 11px; text-decoration: none; font-weight: 600"
        >
          下载 ↗
        </a>
        <button
          type="button"
          class="text-action-btn"
          :disabled="update.checking"
          @click="emit('check')"
        >
          {{ update.checking ? '检查中…' : '检查更新' }}
        </button>
      </span>
    </div>
    <div
      style="font-size: 11px"
      :style="{
        color: update.error ? 'var(--warn)' : update.hasUpdate ? 'var(--ok)' : 'var(--muted)',
      }"
    >
      {{ statusText }}
    </div>
  </div>
</template>
