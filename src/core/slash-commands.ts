import { findSkillByName } from './skills';
import type { Skill, TabModeOverrides } from './types';

export type SlashCommandId = 'plan' | 'multi' | 'verify' | 'goal';

export type SkillLike = Pick<Skill, 'id' | 'name' | 'description' | 'aliases'>;

export interface SlashCommandDef {
  id: SlashCommandId;
  command: string;
  aliases: readonly string[];
  label: string;
  desc: string;
}

export const SLASH_COMMANDS: readonly SlashCommandDef[] = [
  {
    id: 'plan',
    command: '/plan',
    aliases: [],
    label: '计划模式',
    desc: '本轮先只读调研并输出方案，确认后再执行',
  },
  {
    id: 'multi',
    command: '/multi',
    aliases: ['/team'],
    label: '多智能体并行',
    desc: '本轮拆分子任务，派发多个子 Agent 并行处理',
  },
  {
    id: 'verify',
    command: '/verify',
    aliases: ['/eval'],
    label: '独立交叉验收',
    desc: '本轮完工前派发独立子 Agent 交叉审查',
  },
  {
    id: 'goal',
    command: '/goal',
    aliases: [],
    label: '启动 Goal',
    desc: '以此内容为目标启动多轮自动续跑（可组合 /plan /multi /verify）',
  },
];

const TOKEN_TO_ID = new Map<string, SlashCommandId>();
for (const def of SLASH_COMMANDS) {
  TOKEN_TO_ID.set(def.command.toLowerCase(), def.id);
  for (const alias of def.aliases) {
    TOKEN_TO_ID.set(alias.toLowerCase(), def.id);
  }
}

export interface ParsedSlashCommands {
  commands: SlashCommandId[];
  skillIds: string[];
  body: string;
  hasCommands: boolean;
}

const SKILL_PREFIX = '/skill:';

export interface SlashParseOptions {
  skillsOnly?: boolean;
}

/**
 * Parses one or more recognized leading `/command` or `/skill:<name>` tokens at the start of a prompt.
 * Unrecognized `/tokens` (like file paths `/usr/bin` or unknown `/skill:xxx`) are left untouched in `body`.
 * When `skillsOnly` is true (chat mode), mode commands like `/plan` are ignored and left verbatim.
 */
export function parseLeadingSlashCommands(
  rawText: string,
  skills: readonly SkillLike[] = [],
  opts: SlashParseOptions = {}
): ParsedSlashCommands {
  const trimmed = (rawText || '').trim();
  if (!trimmed.startsWith('/')) {
    return { commands: [], skillIds: [], body: trimmed, hasCommands: false };
  }

  const commands: SlashCommandId[] = [];
  const seenCommands = new Set<SlashCommandId>();
  const skillIds: string[] = [];
  const seenSkills = new Set<string>();
  let rest = trimmed;

  while (rest.startsWith('/')) {
    const match = rest.match(/^(\/\S+)(?:\s+([\s\S]*)|$)/);
    if (!match) break;
    const rawToken = match[1];
    const lowerToken = rawToken.toLowerCase();

    if (lowerToken.startsWith(SKILL_PREFIX)) {
      const skillName = rawToken.slice(SKILL_PREFIX.length);
      const found = findSkillByName(skills, skillName);
      if (!found) break;
      if (!seenSkills.has(found.id)) {
        seenSkills.add(found.id);
        skillIds.push(found.id);
      }
      rest = (match[2] || '').trimStart();
      continue;
    }

    if (opts.skillsOnly) break;

    const id = TOKEN_TO_ID.get(lowerToken);
    if (!id) break;
    if (!seenCommands.has(id)) {
      seenCommands.add(id);
      commands.push(id);
    }
    rest = (match[2] || '').trimStart();
  }

  const hasCommands = commands.length > 0 || skillIds.length > 0;
  if (!hasCommands) {
    return { commands: [], skillIds: [], body: trimmed, hasCommands: false };
  }

  return {
    commands,
    skillIds,
    body: rest.trim(),
    hasCommands: true,
  };
}

/** Converts parsed mode slash commands (`plan` / `multi` / `verify`) into TabModeOverrides. */
export function slashCommandsToOverrides(commands: readonly SlashCommandId[]): TabModeOverrides {
  const overrides: TabModeOverrides = {};
  if (commands.includes('plan')) overrides.planFirstMode = true;
  if (commands.includes('multi')) overrides.orchestratorParallelMode = true;
  if (commands.includes('verify')) overrides.verificationGate = true;
  return overrides;
}

export interface SlashAutocompleteMatch {
  query: string;
  /** Leading already-completed commands + space, e.g. `"/plan "` */
  prefix: string;
  items: SlashCommandDef[];
  skills: SkillLike[];
}

/**
 * Checks whether the current input text is actively typing a leading slash command or `/skill:`
 * (either the first `/...` or a chained `/plan /...`) and returns matching commands and skills.
 */
export function matchSlashAutocomplete(
  rawText: string,
  skills: readonly SkillLike[] = [],
  opts: SlashParseOptions = {}
): SlashAutocompleteMatch | null {
  const text = (rawText || '').replace(/\u200B/g, '');
  if (!text.startsWith('/')) return null;

  // Walk past already-completed recognized commands or `/skill:<name>` followed by whitespace
  const used = new Set<SlashCommandId>();
  const usedSkills = new Set<string>();
  let rest = text;
  let prefix = '';

  while (true) {
    const completed = rest.match(/^(\/\S+)(\s+)([\s\S]*)$/);
    if (!completed) break;
    const token = completed[1];
    const lowerToken = token.toLowerCase();

    if (lowerToken.startsWith(SKILL_PREFIX)) {
      const found = findSkillByName(skills, token.slice(SKILL_PREFIX.length));
      if (!found) return null;
      usedSkills.add(found.id);
      prefix += completed[1] + completed[2];
      rest = completed[3];
      continue;
    }

    if (opts.skillsOnly) return null;

    const id = TOKEN_TO_ID.get(lowerToken);
    if (!id) return null; // Unknown leading token like `/usr/bin foo` -> not a slash command
    used.add(id);
    prefix += completed[1] + completed[2];
    rest = completed[3];
  }

  // Now `rest` must be an incomplete `/query` with no spaces
  if (!rest.startsWith('/') || /\s/.test(rest)) return null;

  const query = rest.toLowerCase();
  const items = opts.skillsOnly
    ? []
    : SLASH_COMMANDS.filter((def) => {
        if (used.has(def.id)) return false;
        if (def.command.startsWith(query)) return true;
        return def.aliases.some((a) => a.startsWith(query));
      });

  const matchedSkills = skills.filter((skill) => {
    if (usedSkills.has(skill.id)) return false;
    if (SKILL_PREFIX.startsWith(query)) return true;
    if (query.startsWith(SKILL_PREFIX)) {
      const sub = query.slice(SKILL_PREFIX.length);
      if (!sub) return true;
      if (skill.name.toLowerCase().includes(sub)) return true;
      if (skill.description.toLowerCase().includes(sub)) return true;
      return Boolean(skill.aliases?.some((a) => a.toLowerCase().includes(sub)));
    }
    const sub = query.slice(1);
    if (!sub) return false;
    if (skill.name.toLowerCase().startsWith(sub)) return true;
    return Boolean(skill.aliases?.some((a) => a.toLowerCase().startsWith(sub)));
  });

  if (items.length === 0 && matchedSkills.length === 0) return null;
  return { query, prefix, items, skills: matchedSkills };
}
