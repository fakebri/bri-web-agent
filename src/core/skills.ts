import type { Skill, SkillSnapshot } from './types';

export const SKILL_FILE_MAX_BYTES = 65_536;
export const SKILL_NAME_MAX_LENGTH = 40;
export const SKILL_DESCRIPTION_MAX_LENGTH = 200;
export const SKILL_NAME_RE = /^[\p{Script=Han}A-Za-z0-9_.-]{1,40}$/u;

export const BUILTIN_SKILLS: readonly Skill[] = [
  {
    id: 'builtin:code-review',
    name: '代码审查',
    aliases: ['code-review'],
    description: '检查改动和回归风险',
    builtin: true,
    instructions: [
      '1. 对照原始需求与当前改动（如 git diff），确认变更范围与意图一致。',
      '2. 沿调用链检查受影响的模块、接口契约、类型定义与状态流转。',
      '3. 重点核查边界条件、空值处理、并发/异步竞态、错误处理与权限安全。',
      '4. 识别潜在回归风险与缺失的测试覆盖，区分阻塞问题与改进建议。',
      '5. 若发现问题，给出最小且可落地的修复建议，不擅自做无关重构。',
      '',
      '输出要求：按严重程度（高/中/低）排列问题清单，每条注明文件路径与位置、具体影响和修复建议。',
    ].join('\n'),
  },
  {
    id: 'builtin:debugging',
    name: '故障排查',
    aliases: ['debug'],
    description: '从复现到回归验证',
    builtin: true,
    instructions: [
      '1. 确认触发条件和复现步骤。',
      '2. 检查相关代码、调用链和错误日志。',
      '3. 根据证据定位根因，采用最小必要修改。',
      '4. 验证原始问题和相关回归场景。',
      '5. 汇报根因、修改内容和验证结果。',
      '',
      '输出要求：清晰列出复现条件、根因证据、具体改动和实际验证结果。',
    ].join('\n'),
  },
  {
    id: 'builtin:test-design',
    name: '测试设计',
    aliases: ['test-design'],
    description: '梳理正常流程、异常路径与边界值',
    builtin: true,
    instructions: [
      '1. 梳理核心需求的正常主流程、异常错误路径和关键边界值。',
      '2. 根据被测对象选择合适的测试层级（单元测试、集成测试或端到端测试）。',
      '3. 设计独立、可重复、不依赖脆弱实现的测试用例与关键断言。',
      '4. 核查现有测试夹具与 Mock 边界，避免覆盖虚假行为。',
      '5. 运行测试并确认新增用例在故障场景下能真实捕获问题。',
      '',
      '输出要求：列出测试用例清单、关键断言、运行结果以及尚未覆盖的风险点。',
    ].join('\n'),
  },
  {
    id: 'builtin:frontend-design',
    name: '前端设计',
    aliases: ['frontend'],
    description: '检查交互流程、布局、响应式与键盘操作',
    builtin: true,
    instructions: [
      '1. 梳理用户核心操作流程与页面状态（空态、加载、错误、成功、禁用）。',
      '2. 检查信息层级、视觉对齐、间距节奏与组件复用，保持界面紧凑清晰。',
      '3. 验证窄屏/响应式布局、文本溢出截断与深浅色主题对比度。',
      '4. 检查键盘导航、焦点管理、表单校验提示与基础无障碍语义（ARIA/label）。',
      '5. 避免引入多余依赖或破坏现有样式体系。',
      '',
      '输出要求：说明界面方案、关键交互状态覆盖情况以及窄屏/键盘验证结果。',
    ].join('\n'),
  },
  {
    id: 'builtin:performance',
    name: '性能优化',
    aliases: ['perf'],
    description: '记录基线、定位瓶颈并对照测量',
    builtin: true,
    instructions: [
      '1. 先明确性能指标与测量条件，记录优化前的真实基线数据。',
      '2. 基于火焰图、日志、网络面板或代码热点定位主要瓶颈（渲染、计算、I/O 或资源体积）。',
      '3. 优先处理收益最高的瓶颈，避免无数据支撑的猜测性微优化。',
      '4. 实施改动后在相同条件下复测，核对性能收益与功能正确性。',
      '5. 说明引入的复杂度或缓存失效等权衡点。',
      '',
      '输出要求：汇报定位到的性能瓶颈、优化前后对照数据、测量条件与权衡说明。',
    ].join('\n'),
  },
  {
    id: 'builtin:refactor',
    name: '架构重构',
    aliases: ['refactor'],
    description: '分析模块职责与依赖，分步安全迁移',
    builtin: true,
    instructions: [
      '1. 梳理现有模块职责、依赖方向与耦合热点，明确重构目标与非目标。',
      '2. 设计清晰的模块边界与接口契约，保持纯逻辑与外部适配层分离。',
      '3. 将改动拆分为可独立验证的小步骤，优先保持向后兼容与持久化数据安全。',
      '4. 每一步改动后执行类型检查与测试，确保行为不发生意外漂移。',
      '5. 明确风险点与回滚方案，避免一次性大爆炸式重写。',
      '',
      '输出要求：说明模块边界调整、分步迁移顺序、兼容性保障措施与回滚方法。',
    ].join('\n'),
  },
  {
    id: 'builtin:docs',
    name: '文档编写',
    aliases: ['docs'],
    description: '核对真实命令与配置，按读者任务组织',
    builtin: true,
    instructions: [
      '1. 明确目标读者与阅读场景，按任务主线组织结构而非堆砌内部实现细节。',
      '2. 对照源码与配置文件核实每一条命令、参数、路径和示例，确保真实可复现。',
      '3. 用简洁直白的语言描述步骤、前提条件、预期结果与常见排错方式。',
      '4. 检查术语统一、标题层级清晰、代码块语言标记完整，避免过时信息。',
      '',
      '输出要求：输出结构清晰、可直接复现的使用说明、接口文档或变更记录。',
    ].join('\n'),
  },
  {
    id: 'builtin:project-analysis',
    name: '项目分析',
    aliases: ['analyze'],
    description: '从目录、入口与配置追踪关键调用链',
    builtin: true,
    instructions: [
      '1. 扫描项目目录结构、构建配置、依赖清单与脚本入口。',
      '2. 识别核心入口点、分层架构、数据流向与关键状态管理方式。',
      '3. 追踪主要业务功能的端到端调用链，记录关键文件与核心符号。',
      '4. 总结开发、测试、构建与部署方式，标注值得注意的约束或坑点。',
      '',
      '输出要求：给出项目结构概览、核心流程调用链、运行方式及对应的关键文件路径。',
    ].join('\n'),
  },
];

export interface RemoteSkillSource {
  id: string;
  name: string;
  description: string;
  url: string;
}

export const REMOTE_SKILL_REPO = 'fakebri/gemini-web-skills';
export const REMOTE_SKILL_BRANCH = 'main';
export const REMOTE_SKILL_TREE_URL = `https://api.github.com/repos/${REMOTE_SKILL_REPO}/git/trees/${REMOTE_SKILL_BRANCH}?recursive=1`;
export const REMOTE_SKILL_RAW_BASE = `https://raw.githubusercontent.com/${REMOTE_SKILL_REPO}/${REMOTE_SKILL_BRANCH}/`;
export const REMOTE_SKILL_REFRESH_INTERVAL_MS = 6 * 60 * 60 * 1000;

const REMOTE_SKILL_PATHS = [
  'grilling/SKILL.md',
  'ponytail-minimalist/SKILL.md',
  'systematic-debugging/SKILL.md',
  'unsafe/neon-rift/SKILL.md',
] as const;

export function buildRemoteSkillSource(repoPath: string): RemoteSkillSource | null {
  const cleanPath = (repoPath || '').trim().replace(/\\/g, '/');
  if (!cleanPath || cleanPath.startsWith('/') || cleanPath.includes('..')) return null;
  if (!/(^|\/)SKILL\.md$/i.test(cleanPath)) return null;
  const parts = cleanPath.split('/').filter(Boolean);
  if (parts.length < 2) return null;
  const slug = parts[parts.length - 2].trim();
  if (!slug) return null;
  const encodedPath = parts.map((seg) => encodeURIComponent(seg)).join('/');
  return {
    id: `remote:${slug.toLowerCase()}`,
    name: slug,
    description: cleanPath,
    url: `${REMOTE_SKILL_RAW_BASE}${encodedPath}`,
  };
}

export const REMOTE_SKILL_SOURCES: readonly RemoteSkillSource[] = REMOTE_SKILL_PATHS.map((p) =>
  buildRemoteSkillSource(p)
).filter((s): s is RemoteSkillSource => s !== null);

export function parseRemoteSkillTree(payload: unknown): RemoteSkillSource[] {
  if (!payload || typeof payload !== 'object') return [];
  const tree = (payload as { tree?: unknown }).tree;
  if (!Array.isArray(tree)) return [];
  const seen = new Set<string>();
  const out: RemoteSkillSource[] = [];
  for (const item of tree) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as { type?: unknown; path?: unknown };
    if (rec.type !== 'blob' || typeof rec.path !== 'string') continue;
    const source = buildRemoteSkillSource(rec.path);
    if (!source || seen.has(source.id)) continue;
    seen.add(source.id);
    out.push(source);
  }
  return out;
}

export type SkillNameMatchTarget = Pick<Skill, 'id' | 'name' | 'aliases'>;

export function sanitizeCustomSkills(raw: unknown): Skill[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const result: Skill[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    if (
      typeof rec.id !== 'string' ||
      !rec.id.trim() ||
      typeof rec.name !== 'string' ||
      !rec.name.trim() ||
      typeof rec.instructions !== 'string'
    ) {
      continue;
    }
    const id = rec.id.trim();
    if (seen.has(id)) continue;
    seen.add(id);
    const sourceUrl =
      typeof rec.sourceUrl === 'string' && /^https:\/\//i.test(rec.sourceUrl.trim())
        ? rec.sourceUrl.trim()
        : undefined;
    result.push({
      id,
      name: rec.name.trim(),
      description: typeof rec.description === 'string' ? rec.description.trim() : '',
      instructions: rec.instructions,
      builtin: false,
      ...(sourceUrl ? { sourceUrl } : {}),
    });
  }
  return result;
}

export function getSkillLibrary(custom?: readonly Skill[]): Skill[] {
  const cleanCustom = sanitizeCustomSkills(custom);
  return [...BUILTIN_SKILLS, ...cleanCustom];
}

export function findSkillByName<T extends SkillNameMatchTarget>(
  lib: readonly T[],
  name: string
): T | undefined {
  const target = (name || '').trim().toLowerCase();
  if (!target) return undefined;
  return lib.find((skill) => {
    if (skill.name.toLowerCase() === target) return true;
    return Boolean(skill.aliases?.some((a) => a.toLowerCase() === target));
  });
}

export function mergeSkillIds(...lists: (readonly string[] | undefined)[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const rawId of list) {
      if (typeof rawId !== 'string') continue;
      const id = rawId.trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

export function resolveSkills(
  ids: readonly string[] | undefined,
  custom?: readonly Skill[]
): Skill[] {
  if (!Array.isArray(ids) || ids.length === 0) return [];
  const lib = getSkillLibrary(custom);
  const byId = new Map<string, Skill>();
  for (const skill of lib) {
    byId.set(skill.id, skill);
  }
  const seen = new Set<string>();
  const resolved: Skill[] = [];
  for (const id of ids) {
    if (seen.has(id)) continue;
    const found = byId.get(id);
    if (!found) continue;
    seen.add(id);
    resolved.push(found);
  }
  return resolved;
}

export function snapshotSkills(skills: readonly Skill[]): SkillSnapshot[] {
  return skills.map((s) => ({
    id: s.id,
    name: s.name,
    instructions: s.instructions,
  }));
}

export const SKILL_BLOCK_MARKERS = ['【已启用 Skill', '【附加工作指令】'] as const;

export function hasSkillBlock(text: string): boolean {
  const s = text || '';
  return SKILL_BLOCK_MARKERS.some((marker) => s.includes(marker));
}

export function buildSkillInstructionBlock(
  skills: readonly Pick<Skill, 'name' | 'instructions'>[],
  opts: { hideNames?: boolean } = {}
): string {
  const valid = skills
    .map((s) => ({ name: s.name.trim(), instructions: s.instructions.trim() }))
    .filter((s) => s.name && s.instructions);
  if (valid.length === 0) return '';
  if (opts.hideNames) {
    if (valid.length === 1) {
      return `【附加工作指令】\n${valid[0].instructions}`;
    }
    const header = '【附加工作指令】\n请按顺序遵循以下指令：';
    const sections = valid.map((s, idx) => `### 指令 ${idx + 1}\n${s.instructions}`);
    return `${header}\n\n${sections.join('\n\n')}`;
  }
  if (valid.length === 1) {
    return `【已启用 Skill：${valid[0].name}】\n${valid[0].instructions}`;
  }
  const header = `【已启用 Skill：${valid.map((s) => s.name).join('、')}】\n请按顺序遵循以下 Skill 指令：`;
  const sections = valid.map((s) => `### ${s.name}\n${s.instructions}`);
  return `${header}\n\n${sections.join('\n\n')}`;
}

export function findNameConflict(
  name: string,
  custom?: readonly Skill[],
  selfId?: string
): { kind: 'custom'; skill: Skill } | { kind: 'builtin' } | null {
  const target = (name || '').trim().toLowerCase();
  if (!target) return null;
  for (const b of BUILTIN_SKILLS) {
    if (b.id === selfId) continue;
    if (b.name.toLowerCase() === target || b.aliases?.some((a) => a.toLowerCase() === target)) {
      return { kind: 'builtin' };
    }
  }
  const cleanCustom = sanitizeCustomSkills(custom);
  for (const c of cleanCustom) {
    if (c.id === selfId) continue;
    if (c.name.toLowerCase() === target) {
      return { kind: 'custom', skill: c };
    }
  }
  return null;
}

export function validateSkillDraft(
  draft: { name: string; description: string; instructions: string },
  existing: readonly Skill[],
  selfId?: string
): string | null {
  const name = (draft.name || '').trim();
  if (!name) return '名称不能为空';
  if (name.length > SKILL_NAME_MAX_LENGTH) {
    return `名称不能超过 ${SKILL_NAME_MAX_LENGTH} 个字符`;
  }
  if (!SKILL_NAME_RE.test(name)) {
    return '名称仅支持中文、英文字母、数字、连字符、下划线和点号（不能含空格）';
  }

  const lower = name.toLowerCase();
  for (const b of BUILTIN_SKILLS) {
    if (b.id === selfId) continue;
    if (b.name.toLowerCase() === lower || b.aliases?.some((a) => a.toLowerCase() === lower)) {
      return `名称「${name}」与内置预设冲突，请更换名称`;
    }
  }
  for (const s of existing) {
    if (s.id === selfId) continue;
    if (s.name.toLowerCase() === lower || s.aliases?.some((a) => a.toLowerCase() === lower)) {
      return `名称「${name}」已存在，请更换名称`;
    }
  }

  const description = (draft.description || '').trim();
  if (description.length > SKILL_DESCRIPTION_MAX_LENGTH) {
    return `描述不能超过 ${SKILL_DESCRIPTION_MAX_LENGTH} 个字符`;
  }

  const instructions = (draft.instructions || '').trim();
  if (!instructions) return '指令正文不能为空';
  const byteLen = new TextEncoder().encode(draft.instructions).byteLength;
  if (byteLen > SKILL_FILE_MAX_BYTES) {
    return '指令正文超过 64 KB 限制';
  }
  return null;
}

const ALLOWED_SKILL_EXT_RE = /\.(md|markdown|txt)$/i;

export function decodeSkillFileBytes(
  fileName: string,
  bytes: Uint8Array
): { text: string } | { error: string } {
  if (!ALLOWED_SKILL_EXT_RE.test((fileName || '').trim())) {
    return { error: '格式不支持（仅支持 .md、.markdown、.txt）' };
  }
  if (bytes.byteLength > SKILL_FILE_MAX_BYTES) {
    return { error: '超过 64 KB 大小限制' };
  }
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return { error: '不是有效的 UTF-8 文本' };
  }
  if (text.includes('\u0000')) {
    return { error: '检测到二进制内容' };
  }
  const withoutBom = text.replace(/^\uFEFF/, '');
  if (!withoutBom.trim()) {
    return { error: '空文件' };
  }
  return { text: withoutBom };
}

function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (typeof parsed === 'string') return parsed;
    } catch {
      return trimmed.slice(1, -1);
    }
  }
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  return trimmed;
}

function parseSimpleYamlFrontmatter(yamlBlock: string): Record<string, string> {
  const fields: Record<string, string> = {};
  const lines = yamlBlock.split('\n');
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim() || line.trim().startsWith('#')) {
      i++;
      continue;
    }
    const kv = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (!kv) {
      i++;
      continue;
    }
    const key = kv[1].toLowerCase();
    const rawVal = kv[2].trim();
    if (/^[|>][+-]?$/.test(rawVal)) {
      const folded = rawVal.startsWith('>');
      i++;
      const blockLines: string[] = [];
      let baseIndent: number | null = null;
      while (i < lines.length) {
        const nextLine = lines[i];
        if (!nextLine.trim()) {
          blockLines.push('');
          i++;
          continue;
        }
        const indentMatch = nextLine.match(/^([ \t]+)/);
        if (!indentMatch) break;
        const indent = indentMatch[1].length;
        if (baseIndent === null) baseIndent = indent;
        if (indent < baseIndent) break;
        blockLines.push(nextLine.slice(baseIndent));
        i++;
      }
      while (blockLines.length > 0 && blockLines[blockLines.length - 1] === '') {
        blockLines.pop();
      }
      fields[key] = folded
        ? blockLines
            .join('\n')
            .replace(/([^\n])\n([^\n])/g, '$1 $2')
            .trim()
        : blockLines.join('\n').trim();
    } else {
      fields[key] = unquoteYamlScalar(rawVal);
      i++;
    }
  }
  return fields;
}

const RELATIVE_REF_PATTERNS = [
  /\]\(\s*\.\.?\//,
  /\]\(\s*(?:references|scripts|templates|assets)\//i,
  /(?:^|[\s(`'"])(?:\.\/)?(?:references|scripts|templates)\/[A-Za-z0-9_./-]+/m,
];

export interface ParsedSkillFile {
  name: string;
  description: string;
  instructions: string;
  warnings: string[];
}

export function parseSkillFile(fileName: string, text: string): ParsedSkillFile {
  const normalized = (text || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  let name = '';
  let description = '';
  let body = normalized;

  if (normalized.startsWith('---\n') || normalized.startsWith('--- \n')) {
    const firstNl = normalized.indexOf('\n');
    const rest = normalized.slice(firstNl + 1);
    const lines = rest.split('\n');
    const closeIdx = lines.findIndex((l) => /^---[ \t]*$/.test(l));
    if (closeIdx !== -1) {
      const yamlBlock = lines.slice(0, closeIdx).join('\n');
      const fm = parseSimpleYamlFrontmatter(yamlBlock);
      if (fm.name) name = fm.name.trim();
      if (fm.description) description = fm.description.trim();
      body = lines.slice(closeIdx + 1).join('\n');
    }
  }

  if (!name) {
    const baseName = (fileName || '').replace(/^.*[\\/]/, '').trim();
    if (baseName && baseName.toLowerCase() !== 'skill.md') {
      name = baseName.replace(ALLOWED_SKILL_EXT_RE, '').trim();
    }
  }

  const instructions = body.trim();
  const warnings: string[] = [];
  if (RELATIVE_REF_PATTERNS.some((re) => re.test(instructions))) {
    warnings.push('引用的同目录文件不会一并导入');
  }

  return { name, description, instructions, warnings };
}

function formatYamlScalar(value: string): string {
  const v = value ?? '';
  if (!v) return '""';
  const needsQuote = /[:#'"\n\r]/.test(v) || /^\s|\s$/.test(v) || /^[-?:,[\]{}#&*!|>'"%@`]/.test(v);
  return needsQuote ? JSON.stringify(v) : v;
}

export function serializeSkillMarkdown(
  skill: Pick<Skill, 'name' | 'description' | 'instructions'>
): string {
  const name = formatYamlScalar((skill.name || '').trim());
  const description = formatYamlScalar((skill.description || '').trim());
  const instructions = (skill.instructions || '').replace(/\r\n?/g, '\n').trim();
  return `---\nname: ${name}\ndescription: ${description}\n---\n\n${instructions}\n`;
}

export function skillExportFileName(skill: Pick<Skill, 'name'>): string {
  const clean = (skill.name || 'skill').trim().replace(/[\\/:*?"<>|]/g, '_') || 'skill';
  return `${clean}-SKILL.md`;
}

export function uniqueSkillName(base: string, existing: readonly Skill[]): string {
  const lib = getSkillLibrary(existing.filter((s) => !s.builtin));
  const used = new Set<string>();
  for (const s of lib) {
    used.add(s.name.toLowerCase());
    if (s.aliases) {
      for (const a of s.aliases) used.add(a.toLowerCase());
    }
  }
  const cleanBase = (base || 'skill').trim().replace(/\s+/g, '-') || 'skill';
  if (!used.has(cleanBase.toLowerCase()) && cleanBase.length <= SKILL_NAME_MAX_LENGTH) {
    return cleanBase;
  }
  for (let n = 2; n < 1000; n++) {
    const suffix = `-${n}`;
    const trimmedBase = cleanBase.slice(0, SKILL_NAME_MAX_LENGTH - suffix.length);
    const candidate = `${trimmedBase}${suffix}`;
    if (!used.has(candidate.toLowerCase())) return candidate;
  }
  return `${cleanBase.slice(0, SKILL_NAME_MAX_LENGTH - 5)}-${Date.now().toString(36).slice(-4)}`;
}

export function parseRemoteSkillBytes(
  source: RemoteSkillSource,
  bytes: Uint8Array
): { skill: Skill } | { error: string } {
  const decoded = decodeSkillFileBytes('SKILL.md', bytes);
  if ('error' in decoded) return decoded;
  const parsed = parseSkillFile('SKILL.md', decoded.text);
  const instructions = parsed.instructions.trim();
  if (!instructions) return { error: '指令正文不能为空' };
  return {
    skill: {
      id: source.id,
      name: (parsed.name || source.name).trim(),
      description: (parsed.description || source.description).trim(),
      instructions,
      builtin: false,
      sourceUrl: source.url,
    },
  };
}

export function createSkillId(): string {
  return `custom_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}
