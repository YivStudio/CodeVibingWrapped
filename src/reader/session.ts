import type { AgentEvent } from "../report/extras.ts";
import type { UsageRecord } from "./usage.ts";

export type SessionSource = "claudeAgent" | "codex" | "antigravity";

export interface SessionPrompt {
  readonly at: number;
  readonly model: string | null;
  /** False for slash commands and prompts a program sent. */
  readonly typed: boolean;
  /** The words of a short prompt, to find the ones a person repeats. */
  readonly phrase?: string | undefined;
  readonly project?: string | undefined;
}

/** What one file on disk says about one session. A session can have several files. */
export interface SessionPart {
  readonly source: SessionSource;
  readonly sessionId: string;
  readonly title: string | null;
  readonly prompts: ReadonlyArray<SessionPrompt>;
  /** Stretches in which the agent worked, as start and end. */
  readonly runs: ReadonlyArray<readonly [number, number]>;
  readonly usage: ReadonlyArray<UsageRecord>;
  readonly events: ReadonlyArray<AgentEvent>;
}

/** Claude's desktop app adds reminders to what people send, and some messages are only that. */
export const withoutReminders = (text: string) =>
  text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gu, "").trim();

const LONGEST_PHRASE = 40;

/** "Devam et." and "devam et" are one phrase. */
export function phraseOf(text: string): string | undefined {
  if (text.length > LONGEST_PHRASE || text.startsWith("/") || /[\n<>{}]|https?:/u.test(text)) {
    return undefined;
  }
  // A Turkish "I" is not an English one.
  const lower = /[ğışçöüİ]/iu.test(text) ? text.toLocaleLowerCase("tr") : text.toLowerCase();
  const phrase = lower.replace(/\s+/gu, " ").replace(/^[\s"'“”.,!?]+|[\s"'“”.,!?]+$/gu, "");
  return phrase.length >= 2 ? phrase : undefined;
}

/** The name of the folder a session ran in. Worktrees go by the project they belong to. */
export function projectOf(folder: string | null | undefined, home: string): string | undefined {
  if (!folder) return undefined;
  const clean = folder.replaceAll("\\", "/").replace(/\/+$/u, "");
  if (clean.toLowerCase() === home.replaceAll("\\", "/").toLowerCase()) return undefined;
  if (/\/(?:scratch|caches|temp|tmp)\//iu.test(`${clean}/`)) return undefined;
  const nested = /\/([^/]+)\/\.[^/]+\/worktrees\//u.exec(clean);
  const managed = /\/\.t3\/worktrees\/([^/]+)/u.exec(clean);
  const name = managed?.[1] ?? nested?.[1] ?? clean.slice(clean.lastIndexOf("/") + 1);
  return /^(?:[A-Za-z]:|)$/u.test(name) ? undefined : name;
}

/** An agent that wrote nothing for this long was waiting or had stopped. */
const IDLE_MS = 15 * 60_000;

/** Turns the times of prompts and agent output, in file order, into runs. */
export function makeRunTracker() {
  const runs: Array<[number, number]> = [];
  let open: [number, number] | null = null;
  const close = () => {
    if (open !== null && open[1] > open[0]) runs.push(open);
    open = null;
  };
  return {
    prompt: (at: number) => {
      close();
      open = [at, at];
    },
    output: (at: number) => {
      if (open === null || at - open[1] > IDLE_MS) {
        close();
        open = [at, at];
      } else if (at > open[1]) open[1] = at;
    },
    finish: () => {
      close();
      return runs;
    },
  };
}
