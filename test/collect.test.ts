import assert from "node:assert/strict";
import { test } from "node:test";

import { languageOf, patchLines, programOf, shippedBy, toolKind } from "../src/reader/actions.ts";
import { collect } from "../src/reader/collect.ts";
import { parseRateTable, priceOf } from "../src/reader/pricing.ts";
import { phraseOf, projectOf, type SessionPart } from "../src/reader/session.ts";
import { NO_T3, type T3Data } from "../src/reader/t3.ts";
import { longestStreak } from "../src/report/extras.ts";
import { buildReport } from "../src/report/report.ts";

const HOUR_MS = 3_600_000;
const at = (time: string) => Date.parse(time);
const rates = parseRateTable({
  "claude-opus-4-5": { input_cost_per_token: 5e-6, output_cost_per_token: 25e-6 },
});

const session = (sessionId: string, times: ReadonlyArray<string>, hours = 1): SessionPart => ({
  source: "claudeAgent",
  sessionId,
  title: null,
  prompts: times.map((time) => ({
    at: at(time),
    model: "claude-opus-4-5",
    typed: true,
    phrase: "go on",
  })),
  runs: times.map((time) => [at(time), at(time) + hours * HOUR_MS]),
  usage: times.map((time) => ({
    timestampMs: at(time),
    model: "claude-opus-4-5",
    sessionId,
    totals: {
      uncachedInputTokens: 1_000_000,
      cachedInputTokens: 0,
      cacheCreationTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
    },
    reportedCostUsd: null,
    speed: "standard",
    dedupeKey: `message:${time}`,
  })),
  events: times.map((time) => ({
    id: `tool:${time}`,
    at: at(time),
    change: { language: "Rust", added: 300, removed: 10 },
  })),
});

test("a session counts once when resumed copies of it are on disk", () => {
  const time = "2026-03-01T10:00:00.000Z";
  const { history, extras } = collect(
    [
      session("a", [time]),
      session("b", [time], 2),
      session("c", [time, "2026-03-01T14:00:00.000Z"]),
    ],
    NO_T3,
    rates,
    "UTC",
  );
  assert.equal(history.prompts.length, 2);
  assert.deepEqual(
    history.turns.map(({ startedAt, endedAt }) => (endedAt - startedAt) / HOUR_MS),
    [2, 1],
  );
  assert.equal(
    history.spend.reduce((total, { usd }) => total + usd, 0),
    10,
  );
  assert.equal(extras.code?.added, 600);
  assert.equal(extras.tokens?.fresh, 2_000_000);
});

test("independent sessions can start in the same millisecond", () => {
  const time = "2026-03-01T10:00:00.000Z";
  const independent = (id: string) => {
    const part = session(id, [time]);
    return {
      ...part,
      usage: part.usage.map((record) => ({ ...record, dedupeKey: id })),
      prompts: part.prompts.map((prompt) => ({ ...prompt, messageId: id })),
    };
  };
  const a = independent("a");
  const b = independent("b");
  const copy = { ...a, sessionId: "copy", usage: [] };
  const imported = { ...copy, prompts: session("copy", [time]).prompts };
  const { history } = collect([imported, a, b, copy], NO_T3, rates, "UTC");
  assert.equal(history.prompts.length, 2);
  assert.equal(history.turns.length, 2);
  const report = buildReport(history, {}, "UTC");
  assert.equal(report.prompts, 2);
  assert.equal(report.peakAgents, 2);
});

test("the year runs from its first to its last moment", () => {
  const { history } = collect(
    [
      session("a", ["2025-12-31T23:59:59.000Z", "2026-01-01T00:00:00.000Z"], 0),
      session("b", ["2026-12-31T23:59:59.000Z", "2027-01-01T00:00:00.000Z"], 0),
    ],
    NO_T3,
    rates,
    "UTC",
  );
  const report = buildReport(history, {}, "Pacific/Kiritimati");
  assert.deepEqual(
    report.daily.map(({ day }) => day),
    ["2026-01-01", "2026-12-31"],
  );
});

test("T3 Code tells what it ran, and the file what came before", () => {
  const t3: T3Data = {
    ...NO_T3,
    threads: new Map([["a", { threadId: "import:a", ownFrom: at("2026-03-15T00:00:00.000Z") }]]),
  };
  const { history } = collect(
    [session("a", ["2026-03-01T10:00:00.000Z", "2026-04-01T10:00:00.000Z"])],
    t3,
    rates,
    "UTC",
  );
  assert.deepEqual(
    history.prompts.map(({ threadId, sentAt }) => [threadId, sentAt]),
    [["import:a", at("2026-03-01T10:00:00.000Z")]],
  );
  assert.equal(history.turns.length, 1);
});

test("commands name their program and what they shipped", () => {
  assert.equal(programOf('cd "/c/x" && FOO=1 git status | head'), "git");
  assert.equal(programOf("C:\\Python\\python3.exe a.py"), "python");
  assert.equal(programOf("SP=1; echo hi"), undefined);
  assert.deepEqual(shippedBy("git add . && git -C ../x commit -m 'a' && git push"), [
    "commit",
    "push",
  ]);
  assert.deepEqual(shippedBy('echo "git commit" && git log --grep commit'), []);
  assert.deepEqual(shippedBy("git commit --dry-run"), []);
  assert.equal(toolKind("mcp__claude-in-chrome__navigate"), "browser");
  assert.equal(languageOf("C:\\a.b\\Main.TSX"), "TypeScript");
  assert.deepEqual(patchLines("--- a\n+++ b\n+x\n-y\n z"), { added: 1, removed: 1 });
  assert.deepEqual(patchLines("@@ -1,2 +1 @@\n--- old comment\n-x"), { added: 0, removed: 2 });
});

test("phrases and folders go by the name a person would use", () => {
  assert.equal(phraseOf(" Devam et. "), "devam et");
  assert.equal(phraseOf("KAPATTIM, İyi"), "kapattım, iyi");
  assert.equal(phraseOf("/compact"), undefined);
  assert.equal(projectOf("C:\\Users\\me\\.t3\\worktrees\\app\\1234", "C:\\Users\\me"), "app");
  assert.equal(projectOf("/home/me/code/app/.claude/worktrees/fix", "/home/me"), "app");
  assert.equal(projectOf("/home/me", "/home/me"), undefined);
});

test("a streak needs days that touch", () => {
  const days = ["2026-02-27", "2026-02-28", "2026-03-01", "2026-03-03"].map((day) => ({ day }));
  assert.deepEqual(longestStreak(days), { from: "2026-02-27", to: "2026-03-01", days: 3 });
  assert.equal(longestStreak(days.slice(2)), undefined);
});

test("a long request costs more, but a long turn does not", () => {
  const table = parseRateTable({
    "gpt-x": {
      input_cost_per_token: 1e-6,
      output_cost_per_token: 0,
      input_cost_per_token_above_200k_tokens: 2e-6,
    },
  });
  const record = {
    ...session("a", ["2026-03-01T10:00:00.000Z"]).usage[0]!,
    model: "gpt-x",
  };
  assert.equal(priceOf(table, record), 2);
  assert.equal(priceOf(table, record, true), 1);
});
