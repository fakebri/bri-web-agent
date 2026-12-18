import type { TabModeOverrides } from './types';

export type SlashCommandId = 'plan' | 'multi' | 'verify' | 'goal';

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
  body: string;
  hasCommands: boolean;
}

/**
 * Parses one or more recognized leading `/command` tokens at the start of a prompt.
 * Unrecognized `/tokens` (like file paths `/usr/bin`) are left untouched in `body`.
 */
export function parseLeadingSlashCommands(rawText: string): ParsedSlashCommands {
  const trimmed = (rawText || '').trim();
  if (!trimmed.startsWith('/')) {
    return { commands: [], body: trimmed, hasCommands: false };
  }

  const commands: SlashCommandId[] = [];
  const seen = new Set<SlashCommandId>();
  let rest = trimmed;

  while (rest.startsWith('/')) {
    const match = rest.match(/^(\/[a-zA-Z0-9_-]+)(?:\s+([\s\S]*)|$)/);
    if (!match) break;
    const token = match[1].toLowerCase();
    const id = TOKEN_TO_ID.get(token);
    if (!id) break;
    if (!seen.has(id)) {
      seen.add(id);
      commands.push(id);
    }
    rest = (match[2] || '').trimStart();
  }

  if (commands.length === 0) {
    return { commands: [], body: trimmed, hasCommands: false };
  }

  return {
    commands,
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
}

/**
 * Checks whether the current input text is actively typing a leading slash command
 * (either the first `/...` or a chained `/plan /...`) and returns matching commands.
 */
export function matchSlashAutocomplete(rawText: string): SlashAutocompleteMatch | null {
  const text = (rawText || '').replace(/\u200B/g, '');
  if (!text.startsWith('/')) return null;

  // Walk past already-completed recognized commands followed by whitespace
  const used = new Set<SlashCommandId>();
  let rest = text;
  let prefix = '';

  while (true) {
    const completed = rest.match(/^(\/[a-zA-Z0-9_-]+)(\s+)([\s\S]*)$/);
    if (!completed) break;
    const id = TOKEN_TO_ID.get(completed[1].toLowerCase());
    if (!id) return null; // Unknown leading token like `/usr/bin foo` -> not a slash command
    used.add(id);
    prefix += completed[1] + completed[2];
    rest = completed[3];
  }

  // Now `rest` must be an incomplete `/query` with no spaces
  if (!rest.startsWith('/') || /\s/.test(rest)) return null;

  const query = rest.toLowerCase();
  const items = SLASH_COMMANDS.filter((def) => {
    if (used.has(def.id)) return false;
    if (def.command.startsWith(query)) return true;
    return def.aliases.some((a) => a.startsWith(query));
  });

  if (items.length === 0) return null;
  return { query, prefix, items };
}
