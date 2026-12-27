import type { AgentEvent, ToolKind } from "../report/extras.ts";

const LANGUAGES: Readonly<Record<string, string>> = {
  astro: "Astro",
  bat: "Batch",
  c: "C",
  cc: "C++",
  cpp: "C++",
  cs: "C#",
  css: "CSS",
  cts: "TypeScript",
  dart: "Dart",
  ex: "Elixir",
  exs: "Elixir",
  go: "Go",
  h: "C",
  hpp: "C++",
  html: "HTML",
  java: "Java",
  js: "JavaScript",
  json: "JSON",
  jsx: "JavaScript",
  kt: "Kotlin",
  kts: "Kotlin",
  less: "CSS",
  lua: "Lua",
  md: "Markdown",
  mdx: "Markdown",
  mjs: "JavaScript",
  cjs: "JavaScript",
  mts: "TypeScript",
  php: "PHP",
  ps1: "PowerShell",
  psm1: "PowerShell",
  py: "Python",
  r: "R",
  rb: "Ruby",
  rs: "Rust",
  sass: "CSS",
  scala: "Scala",
  scss: "CSS",
  sh: "Shell",
  bash: "Shell",
  slint: "Slint",
  sol: "Solidity",
  sql: "SQL",
  svelte: "Svelte",
  swift: "Swift",
  tf: "Terraform",
  toml: "TOML",
  ts: "TypeScript",
  tsx: "TypeScript",
  vue: "Vue",
  xaml: "XAML",
  xml: "XML",
  yaml: "YAML",
  yml: "YAML",
  zig: "Zig",
};

export function languageOf(filePath: string): string {
  const name = filePath.slice(Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\")) + 1);
  const dot = name.lastIndexOf(".");
  return (dot < 0 ? undefined : LANGUAGES[name.slice(dot + 1).toLowerCase()]) ?? "Other";
}

export function toolKind(name: string): ToolKind {
  if (/^(?:Bash|PowerShell|shell|exec_command|local_shell)$/iu.test(name)) return "shell";
  if (/^(?:Read|NotebookRead|view_image)$/u.test(name)) return "read";
  if (/^(?:Edit|MultiEdit|Write|NotebookEdit|apply_patch)$/u.test(name)) return "edit";
  if (/^(?:Grep|Glob|LS|ToolSearch)$/u.test(name)) return "search";
  if (/^(?:WebSearch|WebFetch|web_search|web\.search)$/u.test(name)) return "web";
  if (/^(?:Agent|Task|SendMessage|spawn_agent)$|delegate_task/u.test(name)) return "agents";
  if (/browser|chrome|playwright|puppeteer|preview_|computer[-_]use/iu.test(name)) return "browser";
  return "other";
}

/** Words that set a command up and say nothing about what it runs. */
const SETUP =
  /^(?:cd|export|set|source|echo|printf|for|if|while|do|done|then|fi|else|sleep|true|time|timeout|sudo|env|pushd|popd|mkdir|wait|exit|return|function|read|test)$/iu;

/** The first program a shell command runs. */
export function programOf(command: string): string | undefined {
  for (const part of command.slice(0, 2_000).split(/&&|\|\||[;|\n(){}]/u)) {
    const words = part.trim().split(/\s+/u);
    while (words[0] !== undefined && /^\$?\w+=/u.test(words[0])) words.shift();
    const word = words[0]?.replace(/^["'&]+|["']+$/gu, "") ?? "";
    const name = word.slice(Math.max(word.lastIndexOf("/"), word.lastIndexOf("\\")) + 1);
    const program = name.replace(/\.(?:exe|cmd|bat|ps1)$/iu, "");
    if (!/^[A-Za-z][\w.+-]+$/u.test(program) || SETUP.test(program)) continue;
    return program.replace(/^python3?(?:\.\d+)?$/u, "python").replace(/^py$/u, "python");
  }
  return undefined;
}

const START = String.raw`(?:^|[;&|\n(]\s*|\bdo\s+)`;
const GIT = String.raw`git(?:\s+-[Cc]\s+(?:"[^"]*"|'[^']*'|\S+))*\s+`;
const COMMIT = new RegExp(`${START}${GIT}commit\\b(?![^;&|\\n]*--dry-run)`, "u");
const PUSH = new RegExp(`${START}${GIT}push\\b(?![^;&|\\n]*--dry-run)`, "u");
const PULL_REQUEST = new RegExp(`${START}gh\\s+pr\\s+create\\b`, "u");

/** One command can commit, push and open a pull request at once. */
export function shippedBy(command: string): Array<NonNullable<AgentEvent["shipped"]>> {
  return [
    ...(COMMIT.test(command) ? (["commit"] as const) : []),
    ...(PUSH.test(command) ? (["push"] as const) : []),
    ...(PULL_REQUEST.test(command) ? (["pullRequest"] as const) : []),
  ];
}

export const lineCount = (text: string) =>
  text.length === 0 ? 0 : text.split("\n").length - (text.endsWith("\n") ? 1 : 0);

export function patchLines(patch: string): { readonly added: number; readonly removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of patch.split("\n")) {
    if (line.startsWith("+") && !line.startsWith("+++")) added += 1;
    else if (line.startsWith("-") && !line.startsWith("---")) removed += 1;
  }
  return { added, removed };
}

const AGREED =
  /\byou(?:'|’)re (?:absolutely |completely |totally |quite |so )?right\b|\bhaklısın(?:ız)?\b|\bdu hast (?:völlig |absolut )?recht\b|\btienes (?:toda la )?razón\b|\bvous avez (?:tout à fait )?raison\b/iu;

export const agrees = (text: string) => AGREED.test(text);
