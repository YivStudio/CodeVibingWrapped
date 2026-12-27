import type { Prompt, SpendItem, Task, Turn } from "./types.ts";

const DAY_MS = 86_400_000;

/** Everything found on the computer, each thing once. */
export interface History {
  readonly prompts: ReadonlyArray<Prompt>;
  readonly settled: ReadonlyArray<{ readonly threadId: string }>;
  readonly turns: ReadonlyArray<Turn>;
  readonly tasks: ReadonlyArray<Task>;
  readonly spend: ReadonlyArray<SpendItem>;
  /** USD per UTC day, as the day's first moment. */
  readonly spendByDay: ReadonlyArray<{ readonly dayMs: number; readonly usd: number }>;
}

export type ToolKind =
  | "shell"
  | "read"
  | "edit"
  | "search"
  | "web"
  | "browser"
  | "agents"
  | "other";

/** One thing an agent did or said. Copies of a session on disk repeat its id. */
export interface AgentEvent {
  readonly id: string;
  readonly at: number;
  readonly tool?: ToolKind | undefined;
  /** The program a shell command started with. */
  readonly program?: string | undefined;
  readonly shipped?: "commit" | "push" | "pullRequest" | undefined;
  readonly change?:
    | { readonly language: string; readonly added: number; readonly removed: number }
    | undefined;
  /** The agent said "you're right". */
  readonly agreed?: true | undefined;
  readonly stopped?: true | undefined;
}

export interface Streak {
  readonly from: string;
  readonly to: string;
  readonly days: number;
}

export interface Counted {
  readonly name: string;
  readonly count: number;
}

/** What the sessions tell beyond prompts and models. A part is missing when there is too little. */
export interface Extras {
  readonly tokens: {
    /** Read again from a cache, at a tenth of the price or less. */
    readonly cached: number;
    readonly fresh: number;
    readonly written: number;
  };
  readonly code: {
    readonly added: number;
    readonly removed: number;
    readonly languages: ReadonlyArray<Counted>;
  };
  readonly tools: {
    readonly total: number;
    readonly kinds: ReadonlyArray<{ readonly kind: ToolKind; readonly count: number }>;
    /** The programs agents started most, most first. */
    readonly programs: ReadonlyArray<Counted>;
  };
  readonly shipped: {
    readonly commits: number;
    readonly pushes: number;
    readonly pullRequests: number;
    /** Days with a commit or a pull request, oldest first. */
    readonly daily: ReadonlyArray<{
      readonly day: string;
      readonly commits: number;
      readonly pullRequests: number;
    }>;
  };
  readonly phrases: {
    /** Short prompts sent more than once, most first. */
    readonly list: ReadonlyArray<Counted>;
    readonly agreed: number;
    readonly stopped: number;
  };
  /** Prompts by folder, most first. */
  readonly projects: { readonly list: ReadonlyArray<Counted>; readonly total: number };
}

export function longestStreak(daily: ReadonlyArray<{ readonly day: string }>): Streak | undefined {
  let best: Streak | undefined;
  let from = "";
  let previous = -Infinity;
  let days = 0;
  for (const { day } of daily.toSorted((a, b) => a.day.localeCompare(b.day))) {
    const at = Date.parse(day);
    if (at - previous === DAY_MS) days += 1;
    else {
      from = day;
      days = 1;
    }
    previous = at;
    if (days > (best?.days ?? 0)) best = { from, to: day, days };
  }
  return best && best.days >= 3 ? best : undefined;
}

const ranked = (counts: ReadonlyMap<string, number>): Counted[] =>
  Array.from(counts, ([name, count]) => ({ name, count })).sort(
    (a, b) => b.count - a.count || a.name.localeCompare(b.name),
  );

const add = <K>(counts: Map<K, number>, key: K, count = 1) =>
  counts.set(key, (counts.get(key) ?? 0) + count);

export function buildExtras(input: {
  readonly events: ReadonlyArray<AgentEvent>;
  readonly tokens: Extras["tokens"];
  readonly phrases: ReadonlyArray<string>;
  readonly projects: ReadonlyArray<string>;
}): Partial<Extras> {
  const kinds = new Map<ToolKind, number>();
  const programs = new Map<string, number>();
  const languages = new Map<string, number>();
  const shipped = { commit: 0, push: 0, pullRequest: 0 };
  const shippedDays = new Map<string, { day: string; commits: number; pullRequests: number }>();
  let added = 0;
  let removed = 0;
  let agreed = 0;
  let stopped = 0;
  for (const event of input.events) {
    if (event.tool) add(kinds, event.tool);
    if (event.program) add(programs, event.program);
    if (event.shipped) {
      shipped[event.shipped] += 1;
      const day = new Date(event.at).toISOString().slice(0, 10);
      const own = shippedDays.get(day) ?? { day, commits: 0, pullRequests: 0 };
      if (event.shipped === "commit") own.commits += 1;
      if (event.shipped === "pullRequest") own.pullRequests += 1;
      if (event.shipped !== "push") shippedDays.set(day, own);
    }
    if (event.change) {
      add(languages, event.change.language, event.change.added);
      added += event.change.added;
      removed += event.change.removed;
    }
    if (event.agreed) agreed += 1;
    if (event.stopped) stopped += 1;
  }
  const phrases = new Map<string, number>();
  for (const phrase of input.phrases) add(phrases, phrase);
  const list = ranked(phrases).filter(({ count }) => count >= 3);
  // Folders that differ only in case are one folder on Windows and macOS.
  const folders = new Map<string, { name: string; count: number }>();
  for (const name of input.projects) {
    const folder = folders.get(name.toLowerCase());
    if (folder) folder.count += 1;
    else folders.set(name.toLowerCase(), { name, count: 1 });
  }
  const projects = Array.from(folders.values()).sort((a, b) => b.count - a.count);
  const { cached, fresh, written } = input.tokens;
  const total = Array.from(kinds.values()).reduce((sum, count) => sum + count, 0);
  return {
    ...(cached + fresh + written >= 1_000_000 ? { tokens: input.tokens } : {}),
    ...(added >= 200
      ? { code: { added, removed, languages: ranked(languages).filter(({ count }) => count > 0) } }
      : {}),
    ...(total >= 100
      ? {
          tools: {
            total,
            kinds: Array.from(kinds, ([kind, count]) => ({ kind, count })).sort(
              (a, b) => b.count - a.count,
            ),
            programs: ranked(programs).slice(0, 8),
          },
        }
      : {}),
    ...(shipped.commit >= 5
      ? {
          shipped: {
            commits: shipped.commit,
            pushes: shipped.push,
            pullRequests: shipped.pullRequest,
            daily: Array.from(shippedDays.values()).sort((a, b) => a.day.localeCompare(b.day)),
          },
        }
      : {}),
    ...(list.length > 0 ? { phrases: { list: list.slice(0, 6), agreed, stopped } } : {}),
    ...(projects.length >= 2 ? { projects: { list: projects, total: input.projects.length } } : {}),
  };
}
