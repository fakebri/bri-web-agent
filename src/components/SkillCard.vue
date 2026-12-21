<script setup lang="ts">
import { computed, ref } from 'vue';
import type { AgentConfig, Skill } from '../core/types';
import { IS_STORE_BUILD } from '../core/build-flags';
import {
  BUILTIN_SKILLS,
  REMOTE_SKILL_RAW_BASE,
  REMOTE_SKILL_SOURCES,
  REMOTE_SKILL_TREE_URL,
  createSkillId,
  decodeSkillFileBytes,
  findNameConflict,
  getSkillLibrary,
  parseRemoteSkillBytes,
  parseRemoteSkillTree,
  parseSkillFile,
  sanitizeCustomSkills,
  serializeSkillMarkdown,
  skillExportFileName,
  uniqueSkillName,
  validateSkillDraft,
  type RemoteSkillSource,
} from '../core/skills';

const props = defineProps<{
  globalConfig: AgentConfig;
  selectedIds: string[];
  overridden: boolean;
}>();

const emit = defineEmits<{
  toggle: [id: string];
  updateGlobal: [patch: Partial<AgentConfig>];
  removed: [id: string];
}>();

interface ImportPreviewItem {
  key: string;
  fileName: string;
  error?: string;
  name: string;
  description: string;
  instructions: string;
  warnings: string[];
  conflictAction: 'overwrite' | 'rename' | 'skip';
  renameTo: string;
}

const manageOpen = ref(false);
const searchQuery = ref('');
const expandedId = ref<string | null>(null);
const creatingNew = ref(false);

const draftName = ref('');
const draftDesc = ref('');
const draftInstructions = ref('');
const draftError = ref<string | null>(null);

const fileInput = ref<HTMLInputElement | null>(null);
const importItems = ref<ImportPreviewItem[]>([]);
const importError = ref<string | null>(null);

const remoteSyncingId = ref<string | null>(null);
const remoteRepoRefreshing = ref(false);
const remoteRepoError = ref<string | null>(null);
const remoteErrorById = ref<Record<string, string>>({});
const discoveredRemoteSources = ref<RemoteSkillSource[]>([...REMOTE_SKILL_SOURCES]);

const remoteSources = computed(() => {
  if (IS_STORE_BUILD) return [];
  const byId = new Map<string, RemoteSkillSource>();
  for (const s of discoveredRemoteSources.value) byId.set(s.id, s);
  for (const c of customSkills.value) {
    if (c.sourceUrl && c.sourceUrl.startsWith(REMOTE_SKILL_RAW_BASE) && !byId.has(c.id)) {
      byId.set(c.id, {
        id: c.id,
        name: c.name,
        description: c.description,
        url: c.sourceUrl,
      });
    }
  }
  return Array.from(byId.values());
});

const filteredRemote = computed(() =>
  remoteSources.value.filter(
    (s) =>
      !normalizedQuery.value ||
      s.name.toLowerCase().includes(normalizedQuery.value) ||
      s.description.toLowerCase().includes(normalizedQuery.value)
  )
);

function isRemoteInstalled(id: string): boolean {
  return customSkills.value.some((s) => s.id === id);
}

async function fetchOneRemoteSkill(source: RemoteSkillSource): Promise<Skill | string> {
  const res = await fetch(source.url, { method: 'GET', cache: 'no-store' });
  if (!res.ok) return `获取失败（HTTP ${res.status}）`;
  const parsed = parseRemoteSkillBytes(source, new Uint8Array(await res.arrayBuffer()));
  if ('error' in parsed) return parsed.error;
  return parsed.skill;
}

async function fetchRemoteSkill(source: RemoteSkillSource) {
  if (remoteSyncingId.value || remoteRepoRefreshing.value) return;
  remoteSyncingId.value = source.id;
  remoteErrorById.value = { ...remoteErrorById.value, [source.id]: '' };
  try {
    const result = await fetchOneRemoteSkill(source);
    if (typeof result === 'string') {
      remoteErrorById.value = { ...remoteErrorById.value, [source.id]: result };
      return;
    }
    const idx = customSkills.value.findIndex((s) => s.id === source.id);
    const nextCustom =
      idx === -1
        ? [...customSkills.value, result]
        : customSkills.value.map((s, i) => (i === idx ? result : s));
    emit('updateGlobal', { customSkills: nextCustom });
  } catch {
    remoteErrorById.value = { ...remoteErrorById.value, [source.id]: '获取失败：网络异常' };
  } finally {
    remoteSyncingId.value = null;
  }
}

async function refreshRemoteRepo() {
  if (remoteRepoRefreshing.value || remoteSyncingId.value) return;
  remoteRepoRefreshing.value = true;
  remoteRepoError.value = null;
  try {
    let sources = remoteSources.value;
    const treeRes = await fetch(REMOTE_SKILL_TREE_URL, { method: 'GET', cache: 'no-store' });
    if (!treeRes.ok) {
      remoteRepoError.value = `刷新仓库失败（HTTP ${treeRes.status}）`;
      return;
    }
    const discovered = parseRemoteSkillTree(await treeRes.json());
    if (discovered.length === 0) {
      remoteRepoError.value = '仓库中未发现 Skill';
      return;
    }
    discoveredRemoteSources.value = discovered;
    sources = discovered;

    let nextCustom = [...customSkills.value];
    const nextErrors: Record<string, string> = {};
    let changed = false;
    for (const source of sources) {
      try {
        const result = await fetchOneRemoteSkill(source);
        if (typeof result === 'string') {
          nextErrors[source.id] = result;
          continue;
        }
        const idx = nextCustom.findIndex((s) => s.id === source.id);
        if (idx === -1) {
          nextCustom = [...nextCustom, result];
          changed = true;
        } else {
          nextCustom = nextCustom.map((s, i) => (i === idx ? result : s));
          changed = true;
        }
      } catch {
        nextErrors[source.id] = '获取失败：网络异常';
      }
    }
    remoteErrorById.value = nextErrors;
    if (changed) {
      emit('updateGlobal', { customSkills: nextCustom });
    }
  } catch {
    remoteRepoError.value = '刷新仓库失败：网络异常';
  } finally {
    remoteRepoRefreshing.value = false;
  }
}

const customSkills = computed<Skill[]>(() => sanitizeCustomSkills(props.globalConfig.customSkills));
const allSkills = computed<Skill[]>(() => getSkillLibrary(customSkills.value));
const selectedSet = computed<Set<string>>(() => new Set(props.selectedIds));
const selectedCount = computed<number>(
  () => allSkills.value.filter((s) => selectedSet.value.has(s.id)).length
);

function matchesSearch(skill: Skill, q: string): boolean {
  if (!q) return true;
  if (skill.name.toLowerCase().includes(q)) return true;
  if (skill.description.toLowerCase().includes(q)) return true;
  return Boolean(skill.aliases?.some((a) => a.toLowerCase().includes(q)));
}

const normalizedQuery = computed(() => searchQuery.value.trim().toLowerCase());
const filteredCustom = computed(() =>
  customSkills.value.filter((s) => matchesSearch(s, normalizedQuery.value))
);
const filteredBuiltin = computed(() =>
  BUILTIN_SKILLS.filter((s) => matchesSearch(s, normalizedQuery.value))
);

function startCreate() {
  creatingNew.value = true;
  expandedId.value = null;
  draftName.value = '';
  draftDesc.value = '';
  draftInstructions.value = '';
  draftError.value = null;
}

function toggleExpand(skill: Skill) {
  creatingNew.value = false;
  draftError.value = null;
  if (expandedId.value === skill.id) {
    expandedId.value = null;
    return;
  }
  expandedId.value = skill.id;
  if (!skill.builtin) {
    draftName.value = skill.name;
    draftDesc.value = skill.description;
    draftInstructions.value = skill.instructions;
  }
}

function cancelDraft() {
  creatingNew.value = false;
  expandedId.value = null;
  draftError.value = null;
}

function saveDraft(selfId?: string) {
  const err = validateSkillDraft(
    {
      name: draftName.value,
      description: draftDesc.value,
      instructions: draftInstructions.value,
    },
    customSkills.value,
    selfId
  );
  if (err) {
    draftError.value = err;
    return;
  }
  const cleanName = draftName.value.trim();
  const cleanDesc = draftDesc.value.trim();
  const cleanInstructions = draftInstructions.value.trim();

  if (selfId) {
    const next = customSkills.value.map((s) =>
      s.id === selfId
        ? { ...s, name: cleanName, description: cleanDesc, instructions: cleanInstructions }
        : s
    );
    emit('updateGlobal', { customSkills: next });
  } else {
    const nextSkill: Skill = {
      id: createSkillId(),
      name: cleanName,
      description: cleanDesc,
      instructions: cleanInstructions,
      builtin: false,
    };
    emit('updateGlobal', { customSkills: [...customSkills.value, nextSkill] });
  }
  cancelDraft();
}

function duplicateSkill(skill: Skill) {
  const newName = uniqueSkillName(`${skill.name}-副本`, customSkills.value);
  const copy: Skill = {
    id: createSkillId(),
    name: newName,
    description: skill.description,
    instructions: skill.instructions,
    builtin: false,
  };
  emit('updateGlobal', { customSkills: [...customSkills.value, copy] });
  creatingNew.value = false;
  expandedId.value = copy.id;
  draftName.value = copy.name;
  draftDesc.value = copy.description;
  draftInstructions.value = copy.instructions;
  draftError.value = null;
}

function deleteSkill(skill: Skill) {
  if (!window.confirm(`确定删除自定义 Skill「${skill.name}」吗？`)) return;
  const nextCustom = customSkills.value.filter((s) => s.id !== skill.id);
  const nextGlobalEnabled = (props.globalConfig.enabledSkillIds || []).filter(
    (id) => id !== skill.id
  );
  emit('updateGlobal', { customSkills: nextCustom, enabledSkillIds: nextGlobalEnabled });
  emit('removed', skill.id);
  if (expandedId.value === skill.id) cancelDraft();
}

function exportSkill(skill: Skill) {
  const md = serializeSkillMarkdown(skill);
  const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = skillExportFileName(skill);
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function triggerImport() {
  fileInput.value?.click();
}

async function onFilesSelected(ev: Event) {
  const input = ev.target as HTMLInputElement | null;
  const files = input?.files ? Array.from(input.files) : [];
  if (input) input.value = '';
  if (files.length === 0) return;

  importError.value = null;
  const parsed: ImportPreviewItem[] = [];
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    const key = `${file.name}_${i}_${Date.now()}`;
    try {
      const buf = await file.arrayBuffer();
      const decoded = decodeSkillFileBytes(file.name, new Uint8Array(buf));
      if ('error' in decoded) {
        parsed.push({
          key,
          fileName: file.name,
          error: decoded.error,
          name: '',
          description: '',
          instructions: '',
          warnings: [],
          conflictAction: 'skip',
          renameTo: '',
        });
        continue;
      }
      const info = parseSkillFile(file.name, decoded.text);
      const conflict = findNameConflict(info.name, customSkills.value);
      const renameTo = conflict ? uniqueSkillName(info.name || 'skill', customSkills.value) : '';
      parsed.push({
        key,
        fileName: file.name,
        name: info.name,
        description: info.description,
        instructions: info.instructions,
        warnings: info.warnings,
        conflictAction: conflict?.kind === 'builtin' ? 'rename' : conflict ? 'overwrite' : 'rename',
        renameTo,
      });
    } catch {
      parsed.push({
        key,
        fileName: file.name,
        error: '读取文件失败',
        name: '',
        description: '',
        instructions: '',
        warnings: [],
        conflictAction: 'skip',
        renameTo: '',
      });
    }
  }
  importItems.value = parsed;
}

function getImportConflict(item: ImportPreviewItem) {
  if (item.error) return null;
  return findNameConflict(item.name, customSkills.value);
}

function getEffectiveImportName(item: ImportPreviewItem): string {
  const conflict = getImportConflict(item);
  if (conflict && item.conflictAction === 'rename') {
    return item.renameTo.trim();
  }
  return item.name.trim();
}

function getImportItemValidation(item: ImportPreviewItem): string | null {
  if (item.error) return item.error;
  const conflict = getImportConflict(item);
  if (conflict && item.conflictAction === 'skip') return null;
  const effectiveName = getEffectiveImportName(item);
  const selfId =
    conflict?.kind === 'custom' && item.conflictAction === 'overwrite'
      ? conflict.skill.id
      : undefined;
  return validateSkillDraft(
    {
      name: effectiveName,
      description: item.description,
      instructions: item.instructions,
    },
    customSkills.value,
    selfId
  );
}

const importableItems = computed(() =>
  importItems.value.filter((item) => {
    if (item.error) return false;
    const conflict = getImportConflict(item);
    if (conflict && item.conflictAction === 'skip') return false;
    return !getImportItemValidation(item);
  })
);

function cancelImport() {
  importItems.value = [];
  importError.value = null;
}

function confirmImport() {
  if (importableItems.value.length === 0) return;
  let nextCustom = [...customSkills.value];
  const errors: string[] = [];

  for (const item of importableItems.value) {
    const conflict = findNameConflict(item.name, nextCustom);
    if (conflict?.kind === 'custom' && item.conflictAction === 'overwrite') {
      nextCustom = nextCustom.map((s) =>
        s.id === conflict.skill.id
          ? {
              ...s,
              name: item.name.trim(),
              description: item.description.trim(),
              instructions: item.instructions.trim(),
            }
          : s
      );
      continue;
    }

    const effectiveName =
      conflict && item.conflictAction === 'rename' ? item.renameTo.trim() : item.name.trim();
    const err = validateSkillDraft(
      {
        name: effectiveName,
        description: item.description,
        instructions: item.instructions,
      },
      nextCustom
    );
    if (err) {
      errors.push(`${item.fileName}：${err}`);
      continue;
    }
    nextCustom.push({
      id: createSkillId(),
      name: effectiveName,
      description: item.description.trim(),
      instructions: item.instructions.trim(),
      builtin: false,
    });
  }

  if (errors.length > 0) {
    importError.value = errors.join('；');
    return;
  }

  emit('updateGlobal', { customSkills: nextCustom });
  cancelImport();
}
</script>

<template>
  <div class="card card-list">
    <div class="inset-row" style="cursor: pointer" @click="manageOpen = !manageOpen">
      <div class="setting-info">
        <span class="setting-label">
          Skill 技能库
          <span v-if="overridden" class="mode-override-tag">本页</span>
        </span>
        <span class="setting-desc">已启用 {{ selectedCount }} 个 · 输入 /skill 快速调用</span>
      </div>
      <button type="button" class="text-action-btn" style="flex-shrink: 0">
        {{ manageOpen ? '收起 ▴' : '管理 ▾' }}
      </button>
    </div>

    <div class="orch-subpanel">
      <!-- Quick Multi-Select Skill Chips -->
      <div class="mcp-chip-grid">
        <button
          v-for="skill in allSkills"
          :key="skill.id"
          type="button"
          class="mcp-chip"
          :class="{ active: selectedSet.has(skill.id) }"
          :title="skill.description || skill.name"
          @click="emit('toggle', skill.id)"
        >
          <span v-if="selectedSet.has(skill.id)">✓</span>
          <span class="mcp-chip-text">{{ skill.name }}</span>
        </button>
      </div>

      <!-- Expanded Management Area -->
      <div v-if="manageOpen" class="orch-tpl-manager">
        <div class="inset-row" style="padding: 2px 0 4px">
          <div class="setting-info">
            <span class="setting-label">发送时隐藏名称</span>
            <span class="setting-desc">消息中只附加指令正文</span>
          </div>
          <button
            type="button"
            role="switch"
            class="ios-switch"
            :aria-checked="Boolean(globalConfig.hideSkillNames)"
            aria-label="发送时隐藏名称"
            @click="emit('updateGlobal', { hideSkillNames: !globalConfig.hideSkillNames })"
          >
            <span class="ios-switch-thumb" />
          </button>
        </div>

        <div class="orch-tpl-actions" style="justify-content: flex-start; gap: 6px; margin-top: 0">
          <button
            type="button"
            class="btn btn-ghost"
            style="padding: 4px 9px; font-size: 11px"
            @click="startCreate"
          >
            ＋ 新建 Skill
          </button>
          <button
            type="button"
            class="btn btn-ghost"
            style="padding: 4px 9px; font-size: 11px"
            @click="triggerImport"
          >
            ↑ 导入文件
          </button>
          <input
            ref="fileInput"
            type="file"
            multiple
            accept=".md,.markdown,.txt"
            style="display: none"
            @change="onFilesSelected"
          />
        </div>

        <input
          v-model="searchQuery"
          type="text"
          class="input"
          placeholder="搜索名称或描述…"
          aria-label="搜索 Skill"
        />

        <!-- Import Preview Panel -->
        <div v-if="importItems.length > 0" class="skill-import-card">
          <div class="skill-group-label" style="margin-top: 0">
            导入预览（{{ importItems.length }} 个文件）
          </div>
          <div v-for="item in importItems" :key="item.key" class="orch-tpl-item">
            <div class="orch-tpl-body" style="border-top: 0">
              <div style="font-size: 11.5px; font-weight: 600">{{ item.fileName }}</div>
              <div v-if="item.error" class="skill-err">{{ item.error }}</div>
              <template v-else>
                <div>
                  <label class="label">名称</label>
                  <input
                    v-model="item.name"
                    type="text"
                    class="input"
                    placeholder="输入 Skill 名称"
                  />
                </div>
                <div>
                  <label class="label">描述</label>
                  <input
                    v-model="item.description"
                    type="text"
                    class="input"
                    placeholder="简短描述（可选）"
                  />
                </div>
                <div v-if="getImportConflict(item)" class="grid-2">
                  <div>
                    <label class="label">同名处理</label>
                    <select v-model="item.conflictAction" class="select">
                      <option v-if="getImportConflict(item)?.kind === 'custom'" value="overwrite">
                        覆盖已有自定义
                      </option>
                      <option value="rename">重命名</option>
                      <option value="skip">跳过</option>
                    </select>
                  </div>
                  <div v-if="item.conflictAction === 'rename'">
                    <label class="label">新名称</label>
                    <input
                      v-model="item.renameTo"
                      type="text"
                      class="input"
                      :placeholder="uniqueSkillName(item.name || 'skill', customSkills)"
                    />
                  </div>
                </div>
                <div v-for="(w, wi) in item.warnings" :key="wi" class="skill-warn">{{ w }}</div>
                <div v-if="getImportItemValidation(item)" class="skill-err">
                  {{ getImportItemValidation(item) }}
                </div>
              </template>
            </div>
          </div>
          <div v-if="importError" class="skill-err">{{ importError }}</div>
          <div class="orch-tpl-actions">
            <button
              type="button"
              class="btn btn-primary"
              style="padding: 4px 10px; font-size: 11px"
              :disabled="importableItems.length === 0"
              @click="confirmImport"
            >
              导入 {{ importableItems.length }} 个
            </button>
            <button type="button" class="text-action-btn" @click="cancelImport">取消</button>
          </div>
        </div>

        <!-- New Skill Form -->
        <div v-if="creatingNew" class="orch-tpl-item">
          <div class="orch-tpl-body" style="border-top: 0">
            <div style="font-size: 12px; font-weight: 600">新建 Skill</div>
            <div>
              <label class="label">名称</label>
              <input
                v-model="draftName"
                type="text"
                class="input"
                placeholder="例如 vue-developer"
              />
            </div>
            <div>
              <label class="label">描述</label>
              <input
                v-model="draftDesc"
                type="text"
                class="input"
                placeholder="简短用途说明（可选）"
              />
            </div>
            <div>
              <label class="label">指令正文</label>
              <textarea
                v-model="draftInstructions"
                class="textarea"
                style="min-height: 76px"
                placeholder="输入工作步骤与输出要求…"
              />
            </div>
            <div v-if="draftError" class="skill-err">{{ draftError }}</div>
            <div class="orch-tpl-actions">
              <button
                type="button"
                class="btn btn-primary"
                style="padding: 4px 10px; font-size: 11px"
                @click="saveDraft()"
              >
                保存
              </button>
              <button type="button" class="text-action-btn" @click="cancelDraft">取消</button>
            </div>
          </div>
        </div>

        <!-- Custom Skills Group -->
        <template v-if="filteredCustom.length > 0">
          <div class="skill-group-label">自定义</div>
          <div v-for="skill in filteredCustom" :key="skill.id" class="orch-tpl-item">
            <div class="orch-tpl-head" @click="toggleExpand(skill)">
              <div style="display: flex; align-items: center; gap: 6px; min-width: 0">
                <span style="font-size: 12px; font-weight: 600; flex-shrink: 0">{{
                  skill.name
                }}</span>
                <span
                  style="
                    font-size: 11px;
                    color: var(--muted);
                    overflow: hidden;
                    text-overflow: ellipsis;
                    white-space: nowrap;
                  "
                >
                  {{ skill.description }}
                </span>
              </div>
              <span style="font-size: 11px; color: var(--muted); flex-shrink: 0">
                {{ expandedId === skill.id ? '收起 ▴' : '编辑 ▾' }}
              </span>
            </div>

            <div v-if="expandedId === skill.id" class="orch-tpl-body">
              <div>
                <label class="label">名称</label>
                <input v-model="draftName" type="text" class="input" />
              </div>
              <div>
                <label class="label">描述</label>
                <input v-model="draftDesc" type="text" class="input" />
              </div>
              <div>
                <label class="label">指令正文</label>
                <textarea v-model="draftInstructions" class="textarea" style="min-height: 76px" />
              </div>
              <div v-if="draftError" class="skill-err">{{ draftError }}</div>
              <div class="orch-tpl-actions">
                <div style="display: flex; gap: 6px">
                  <button
                    type="button"
                    class="btn btn-primary"
                    style="padding: 4px 10px; font-size: 11px"
                    @click="saveDraft(skill.id)"
                  >
                    保存
                  </button>
                  <button type="button" class="text-action-btn" @click="cancelDraft">取消</button>
                </div>
                <div style="display: flex; gap: 8px">
                  <button type="button" class="text-action-btn" @click="duplicateSkill(skill)">
                    复制
                  </button>
                  <button type="button" class="text-action-btn" @click="exportSkill(skill)">
                    导出
                  </button>
                  <button
                    type="button"
                    class="text-action-btn"
                    style="color: var(--danger)"
                    @click="deleteSkill(skill)"
                  >
                    删除
                  </button>
                </div>
              </div>
            </div>
          </div>
        </template>

        <!-- Builtin Skills Group -->
        <template v-if="filteredBuiltin.length > 0">
          <div class="skill-group-label">内置预设</div>
          <div v-for="skill in filteredBuiltin" :key="skill.id" class="orch-tpl-item">
            <div class="orch-tpl-head" @click="toggleExpand(skill)">
              <div style="display: flex; align-items: center; gap: 6px; min-width: 0">
                <span style="font-size: 12px; font-weight: 600; flex-shrink: 0">{{
                  skill.name
                }}</span>
                <span
                  style="
                    font-size: 11px;
                    color: var(--muted);
                    overflow: hidden;
                    text-overflow: ellipsis;
                    white-space: nowrap;
                  "
                >
                  {{ skill.description }}
                </span>
              </div>
              <span style="font-size: 11px; color: var(--muted); flex-shrink: 0">
                {{ expandedId === skill.id ? '收起 ▴' : '查看 ▾' }}
              </span>
            </div>

            <div v-if="expandedId === skill.id" class="orch-tpl-body">
              <pre class="skill-pre">{{ skill.instructions }}</pre>
              <div class="orch-tpl-actions" style="justify-content: flex-end; gap: 10px">
                <button type="button" class="text-action-btn" @click="duplicateSkill(skill)">
                  复制为自定义
                </button>
                <button type="button" class="text-action-btn" @click="exportSkill(skill)">
                  导出
                </button>
              </div>
            </div>
          </div>
        </template>

        <!-- Remote GitHub Skills Group -->
        <template v-if="remoteSources.length > 0">
          <div
            class="skill-group-label"
            style="display: flex; align-items: center; justify-content: space-between"
          >
            <span>GitHub 远程</span>
            <button
              type="button"
              class="text-action-btn"
              style="font-size: 10.5px"
              :disabled="remoteRepoRefreshing"
              @click="refreshRemoteRepo"
            >
              {{ remoteRepoRefreshing ? '刷新中…' : '↻ 刷新仓库' }}
            </button>
          </div>
          <div v-if="remoteRepoError" class="skill-err" style="padding: 0 2px 4px">
            {{ remoteRepoError }}
          </div>
          <div v-for="source in filteredRemote" :key="source.id" class="orch-tpl-item">
            <div class="orch-tpl-head" style="cursor: default">
              <div style="display: flex; align-items: center; gap: 6px; min-width: 0">
                <span style="font-size: 12px; font-weight: 600; flex-shrink: 0">{{
                  source.name
                }}</span>
                <span
                  style="
                    font-size: 11px;
                    color: var(--muted);
                    overflow: hidden;
                    text-overflow: ellipsis;
                    white-space: nowrap;
                  "
                  :title="source.description"
                >
                  {{ source.description }}
                </span>
              </div>
              <button
                type="button"
                class="text-action-btn"
                style="flex-shrink: 0"
                :disabled="remoteSyncingId === source.id || remoteRepoRefreshing"
                @click="fetchRemoteSkill(source)"
              >
                {{
                  remoteSyncingId === source.id
                    ? '拉取中…'
                    : isRemoteInstalled(source.id)
                      ? '更新'
                      : '获取'
                }}
              </button>
            </div>
            <div v-if="remoteErrorById[source.id]" class="skill-err" style="padding: 0 10px 6px">
              {{ remoteErrorById[source.id] }}
            </div>
          </div>
        </template>

        <div
          v-if="
            filteredCustom.length === 0 &&
            filteredBuiltin.length === 0 &&
            filteredRemote.length === 0
          "
          class="orch-hint"
          style="text-align: center; padding: 6px 0"
        >
          无匹配的 Skill
        </div>
      </div>
    </div>
  </div>
</template>
