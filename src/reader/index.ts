import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Worker } from "node:worker_threads";

import { buildReport, type WrappedReport } from "../report/report.ts";
import { readAntigravity } from "./antigravity.ts";
import { collect, inYear } from "./collect.ts";
import { parseRateTable } from "./pricing.ts";
import {
  personText,
  phraseOf,
  projectOf,
  type SessionPart,
  type SessionPrompt,
} from "./session.ts";
import { NO_T3, readT3, type T3Data } from "./t3.ts";
import type { TranscriptJob } from "./worker.ts";

export interface FoundSource {
  readonly name: string;
  readonly sessions: number;
  readonly failed: number;
}

export interface YearResult {
  readonly report: WrappedReport;
  readonly titles: Readonly<Record<string, string>>;
  readonly sources: ReadonlyArray<FoundSource>;
}

function findTranscripts(directory: string, pattern: RegExp) {
  let names: ReadonlyArray<string>;
  try {
    names = fs.readdirSync(directory, { recursive: true, encoding: "utf8" });
  } catch {
    return [];
  }
  return names.flatMap((name) => {
    if (!pattern.test(name)) return [];
    const file = path.join(directory, name);
    try {
      const { size } = fs.statSync(file);
      return size > 0 ? [{ path: file, size }] : [];
    } catch {
      return [];
    }
  });
}

type SizedJob = TranscriptJob & { readonly size: number };

function readTranscripts(
  jobs: ReadonlyArray<SizedJob>,
  workerPath: string,
  onProgress: (share: number) => void,
): Promise<{ parts: SessionPart[]; failed: Map<string, number> }> {
  const queue = jobs.toSorted((a, b) => b.size - a.size);
  const total = Math.max(
    1,
    queue.reduce((sum, { size }) => sum + size, 0),
  );
  const parts: SessionPart[] = [];
  const failed = new Map<string, number>();
  let done = 0;
  const count = Math.min(queue.length, 4, Math.max(1, os.availableParallelism() - 2));
  return Promise.all(
    Array.from({ length: count }, async () => {
      const worker = new Worker(workerPath);
      try {
        for (let job = queue.shift(); job !== undefined; job = queue.shift()) {
          const current = job;
          const answer = await new Promise<{ part: SessionPart | null; failed?: boolean }>(
            (resolve, reject) => {
              worker.once("message", resolve);
              worker.once("error", reject);
              worker.postMessage({ source: current.source, path: current.path });
            },
          );
          worker.removeAllListeners("error");
          if (answer.part) parts.push(answer.part);
          if (answer.failed) failed.set(current.source, (failed.get(current.source) ?? 0) + 1);
          done += current.size;
          onProgress(done / total);
        }
      } finally {
        await worker.terminate();
      }
    }),
  ).then(() => ({ parts, failed }));
}

function readPromptHistory(
  filePath: string,
  source: "claudeAgent" | "codex",
  known: ReadonlySet<string>,
  home: string,
): ReadonlyArray<SessionPart> {
  let lines: ReadonlyArray<string>;
  try {
    lines = fs.readFileSync(filePath, "utf8").split("\n");
  } catch {
    return [];
  }
  const sessions = new Map<string, SessionPrompt[]>();
  for (const line of lines) {
    try {
      const entry = JSON.parse(line) as Record<string, unknown>;
      const at = source === "codex" ? Number(entry["ts"]) * 1000 : Number(entry["timestamp"]);
      const text = personText(
        String((source === "codex" ? entry["text"] : entry["display"]) ?? ""),
      );
      const id = String(
        (source === "codex" ? entry["session_id"] : entry["sessionId"]) ??
          `${entry["project"]}:${Math.floor(at / 86_400_000)}`,
      );
      if (!inYear(at) || text.length === 0 || known.has(id)) continue;
      const prompts = sessions.get(id) ?? [];
      const folder = typeof entry["project"] === "string" ? entry["project"] : null;
      prompts.push({
        at,
        model: null,
        typed: !/^[/!]/u.test(text),
        phrase: phraseOf(text),
        project: projectOf(folder, home),
      });
      sessions.set(id, prompts);
    } catch {}
  }
  return Array.from(sessions, ([sessionId, prompts]) => ({
    source,
    sessionId,
    title: null,
    prompts: prompts.sort((a, b) => a.at - b.at),
    runs: [],
    usage: [],
    events: [],
  }));
}

const folders = (value: string | undefined, fallback: ReadonlyArray<string>) => {
  const configured = value
    ?.split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  return configured?.length ? configured : fallback;
};

export async function readYear(input: {
  readonly home: string;
  readonly env: NodeJS.ProcessEnv;
  readonly timeZone: string;
  readonly rates: unknown;
  readonly workerPath: string;
  readonly onProgress: (share: number) => void;
}): Promise<YearResult> {
  const { home, env } = input;
  const rates = parseRateTable(input.rates);
  const claudeHome = env["CLAUDE_CONFIG_DIR"]?.trim() || path.join(home, ".claude");
  const codexHome = env["CODEX_HOME"]?.trim() || path.join(home, ".codex");
  const t3Home = env["T3CODE_HOME"]?.trim() || path.join(home, ".t3");

  const claude = findTranscripts(path.join(claudeHome, "projects"), /\.jsonl$/u).filter(
    ({ path }) => !/claude-title/u.test(path),
  );
  const codex = ["sessions", "archived_sessions"].flatMap((name) =>
    findTranscripts(path.join(codexHome, name), /rollout-.*\.jsonl(?:\.zst)?$/u),
  );
  const jobs = [
    ...claude.map((file) => ({ ...file, source: "claudeAgent" as const })),
    ...codex.map((file) => ({ ...file, source: "codex" as const })),
  ];
  const transcriptShare = jobs.length > 0 ? 0.85 : 0;
  const { parts, failed } = await readTranscripts(jobs, input.workerPath, (share) =>
    input.onProgress(share * transcriptShare),
  );

  const t3Profiles = path.join(t3Home, "userdata", "providers", "antigravity");
  const antigravityRoots = [
    ...folders(
      env["ANTIGRAVITY_DATA_DIR"],
      ["antigravity", "antigravity-cli", "antigravity-ide", "antigravity-backup"].map((name) =>
        path.join(home, ".gemini", name),
      ),
    ),
    ...(fs.existsSync(t3Profiles)
      ? fs.readdirSync(t3Profiles).map((name) => path.join(t3Profiles, name, "antigravity-acp"))
      : []),
  ];
  const antigravity = readAntigravity(antigravityRoots, (share) =>
    input.onProgress(transcriptShare + share * (0.95 - transcriptShare)),
  );
  input.onProgress(0.95);
  let t3: T3Data = NO_T3;
  let t3Failed = 0;
  try {
    t3 = readT3(t3Home, rates);
  } catch {
    t3Failed = 1;
  }
  input.onProgress(0.97);

  const known = new Set([
    ...parts
      .filter(({ prompts }) => prompts.some(({ at }) => inYear(at)))
      .map(({ sessionId }) => sessionId),
    ...t3.imported.map(({ sessionId }) => sessionId),
    ...Array.from(t3.threads).flatMap(([id, { ownFrom }]) => (ownFrom === 0 ? [id] : [])),
  ]);
  const all = [
    ...parts,
    ...antigravity.sessions,
    ...t3.imported,
    ...readPromptHistory(path.join(claudeHome, "history.jsonl"), "claudeAgent", known, home),
    ...readPromptHistory(path.join(codexHome, "history.jsonl"), "codex", known, home),
  ];
  const { history, extras, titles } = collect(all, t3, rates, input.timeZone);
  const t3Threads = new Set(t3.prompts.map(({ threadId }) => threadId));
  const isInT3 = (sessionId: string) => {
    const known = t3.threads.get(sessionId);
    return known?.ownFrom === 0 || t3Threads.has(known?.threadId ?? sessionId);
  };
  const sessionsOf = (source: SessionPart["source"]) =>
    new Set(
      all
        .filter((part) => part.source === source && part.prompts.some(({ at }) => inYear(at)))
        .map(({ sessionId }) => sessionId)
        .filter((sessionId) => !isInT3(sessionId)),
    ).size;
  const report = buildReport(history, extras, input.timeZone);
  input.onProgress(1);
  return {
    report,
    titles,
    sources: [
      {
        name: "Claude Code",
        sessions: sessionsOf("claudeAgent"),
        failed: failed.get("claudeAgent") ?? 0,
      },
      { name: "Codex", sessions: sessionsOf("codex"), failed: failed.get("codex") ?? 0 },
      { name: "Antigravity", sessions: sessionsOf("antigravity"), failed: antigravity.failed },
      {
        name: "T3 Code",
        sessions: t3Threads.size,
        failed: t3Failed,
      },
    ].filter(({ sessions, failed: missing }) => sessions > 0 || missing > 0),
  };
}
