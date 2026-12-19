<script setup lang="ts">
import { UPDATE_REPO } from '../core/update-check';

export interface FooterBadge {
  text: string;
  title?: string;
}

defineProps<{
  tierLabel?: string;
  thinkingLabel?: string;
  modelBadges?: FooterBadge[];
}>();

const repoUrl = `https://github.com/${UPDATE_REPO}`;
</script>

<template>
  <footer
    style="
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 6px 10px;
      margin-top: 10px;
      padding-top: 8px;
      border-top: 1px solid var(--hairline);
      font-size: 11px;
    "
  >
    <div style="display: flex; align-items: center; gap: 4px; flex-wrap: wrap">
      <span v-if="tierLabel" class="badge badge-accent">{{ tierLabel }}</span>
      <span
        v-for="b in modelBadges || []"
        :key="b.text"
        class="badge badge-accent"
        :title="b.title"
      >
        {{ b.text }}
      </span>
      <span v-if="thinkingLabel" class="badge badge-accent" :title="`思考强度：${thinkingLabel}`">
        {{ thinkingLabel }}
      </span>
    </div>
    <a
      :href="repoUrl"
      target="_blank"
      rel="noopener noreferrer"
      :title="repoUrl"
      style="
        display: inline-flex;
        align-items: center;
        gap: 5px;
        margin-left: auto;
        color: var(--muted);
        text-decoration: none;
        white-space: nowrap;
      "
    >
      <svg
        viewBox="0 0 16 16"
        width="13"
        height="13"
        fill="currentColor"
        aria-hidden="true"
        style="flex-shrink: 0"
      >
        <path
          d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z"
        />
      </svg>
      <span>{{ UPDATE_REPO }}</span>
    </a>
  </footer>
</template>
