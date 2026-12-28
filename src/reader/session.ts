import type { AgentEvent } from "../report/extras.ts";
import type { UsageRecord } from "./usage.ts";

export type SessionSource = "claudeAgent" | "codex" | "antigravity";

export interface SessionPrompt {
  readonly messageId?: string;
  readonly at: number;
  readonly model: string | null;
  readonly typed: boolean;
  readonly byProgram?: boolean | undefined;
  readonly phrase?: string | undefined;
  readonly project?: string | undefined;
}

export interface SessionPart {
  readonly source: SessionSource;
  readonly sessionId: string;
  readonly title: string | null;
  readonly prompts: ReadonlyArray<SessionPrompt>;
  readonly runs: ReadonlyArray<readonly [number, number]>;
  readonly usage: ReadonlyArray<UsageRecord>;
  readonly backgroundUsage?: ReadonlyArray<UsageRecord>;
  readonly events: ReadonlyArray<AgentEvent>;
}

const NOT_BY_PERSON =
  /^(?:\[T3 Code: the agent in T3 thread |\[Historical \w+; |Delegated task finished\. |The following is the Codex agent history |I hit my usage limit while you were working, but it has reset now\.|<side-sessions-event>|<realtime_delegation>\s*<source>transcript_tail)/u;
const HANDOFF = "Context handoff (";
const HANDED_ON = "\nUser message:\n";

export function personText(text: string): string {
  const own = text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gu, "").trim();
  if (own.startsWith(HANDOFF)) {
    const from = own.lastIndexOf(HANDED_ON);
    return from < 0 ? "" : personText(own.slice(from + HANDED_ON.length));
  }
  return NOT_BY_PERSON.test(own) ? "" : own;
}

const LONGEST_PHRASE = 40;

export function phraseOf(text: string): string | undefined {
  if (text.length > LONGEST_PHRASE || text.startsWith("/") || /[\n<>{}]|https?:/u.test(text)) {
    return undefined;
  }
  const lower = /[ğışçöüİ]/iu.test(text) ? text.toLocaleLowerCase("tr") : text.toLowerCase();
  const phrase = lower.replace(/\s+/gu, " ").replace(/^[\s"'“”.,!?]+|[\s"'“”.,!?]+$/gu, "");
  return phrase.length >= 2 ? phrase : undefined;
}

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

const IDLE_MS = 15 * 60_000;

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
