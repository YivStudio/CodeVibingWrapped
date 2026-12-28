import assert from "node:assert/strict";
import { test } from "node:test";

import { collect } from "../src/reader/collect.ts";
import { parseRateTable } from "../src/reader/pricing.ts";
import type { SessionPart } from "../src/reader/session.ts";
import { NO_T3, type T3Spend } from "../src/reader/t3.ts";
import { buildExtras, type History } from "../src/report/extras.ts";
import { buildReport } from "../src/report/report.ts";
import type { Prompt } from "../src/report/types.ts";

const HOUR_MS = 3_600_000;
const at = (time: string) => Date.parse(time);
const NOTHING: History = {
  prompts: [],
  settled: [],
  turns: [],
  tasks: [],
  spend: [],
  spendByTime: [],
};
const prompts = (from: string, count: number, extra: Partial<Prompt> = {}): Prompt[] =>
  Array.from({ length: count }, (_, index) => ({
    threadId: "thread",
    sentAt: at(from) + index * 60_000,
    fromPhone: false,
    typed: true,
    family: "claude",
    model: null,
    ...extra,
  }));
const totals = (tokens: number) => ({
  uncachedInputTokens: tokens,
  cachedInputTokens: 0,
  cacheCreationTokens: 0,
  outputTokens: 0,
  reasoningTokens: 0,
});

test("models, days and tokens come from the side that saw more of a thread", () => {
  const rates = parseRateTable({
    "claude-opus-5-6": { input_cost_per_token: 5e-6, output_cost_per_token: 25e-6 },
  });
  const disk: SessionPart = {
    source: "claudeAgent",
    sessionId: "a",
    title: null,
    prompts: [],
    runs: [],
    events: [],
    usage: [
      {
        timestampMs: at("2026-03-01T10:00:00.000Z"),
        model: "claude-opus-5-6",
        sessionId: "a",
        totals: totals(1_000_000),
        reportedCostUsd: null,
        speed: "standard",
        dedupeKey: "a",
      },
    ],
  };
  const spend: T3Spend[] = ["2026-03-01T11:00:00.000Z", "2026-03-02T11:00:00.000Z"].map((time) => ({
    threadId: "thread",
    model: { name: "Sonnet 5.6", family: "claude" },
    driver: "claudeAgent",
    usd: 10,
    at: at(time),
    totals: totals(2_000_000),
  }));
  const { history, extras } = collect(
    [disk],
    { ...NO_T3, spend, threads: new Map([["a", { threadId: "thread", ownFrom: 0 }]]) },
    rates,
    "UTC",
  );
  const sum = (list: ReadonlyArray<{ readonly usd: number }>) =>
    list.reduce((total, { usd }) => total + usd, 0);
  assert.equal(sum(history.spend), 20);
  assert.equal(sum(history.spendByTime), 20);
  assert.equal(extras.tokens?.fresh, 4_000_000);
});

test("the last day of the year holds all the hours a zone has left", () => {
  const history = {
    ...NOTHING,
    prompts: prompts("2026-12-30T17:00:00.000Z", 20),
    turns: Array.from({ length: 15 }, (_, index) => ({
      threadId: "thread",
      startedAt: at("2026-12-30T16:00:00.000Z") + index * 2 * HOUR_MS,
      endedAt: at("2026-12-30T18:00:00.000Z") + index * 2 * HOUR_MS,
    })),
  };
  const { workday } = buildReport(history, {}, "Pacific/Kiritimati");
  assert.deepEqual([workday?.day, workday?.agentHours], ["2026-12-31", 30]);
});

test("money and commits belong to the same local day as the prompts", () => {
  const night = "2026-06-02T01:00:00.000Z";
  const history = {
    ...NOTHING,
    prompts: prompts(night, 20),
    spend: [
      { threadId: "thread", model: { name: "GPT-6 Sol", family: "codex" }, usd: 30 } as const,
    ],
    spendByTime: [{ at: at(night), usd: 30 }],
  };
  const { spend, daily } = buildReport(history, {}, "Europe/Istanbul");
  assert.equal(daily[0]?.day, "2026-06-01");
  assert.equal(spend?.since, "2026-06-01");
  assert.equal(spend?.peakDay?.day, "2026-06-01");
  assert.equal(spend?.contrast?.promptFamily, "claude");

  const commit = (index: number): SessionPart["events"][number] => ({
    id: `${index}`,
    at: at(night),
    shipped: "commit",
  });
  const { extras } = collect(
    [
      {
        source: "codex",
        sessionId: "a",
        title: null,
        prompts: [],
        runs: [],
        usage: [],
        events: Array.from({ length: 5 }, (_, index) => commit(index)),
      },
    ],
    NO_T3,
    new Map(),
    "Europe/Istanbul",
  );
  assert.deepEqual(
    extras.shipped?.daily.map(({ day }) => day),
    ["2026-06-01"],
  );
});

test("a script's prompt does not end a break, and a command does", () => {
  const between = (extra: Partial<Prompt>) => {
    const history = {
      ...NOTHING,
      prompts: [
        ...prompts("2026-06-02T08:00:00.000Z", 20),
        ...prompts("2026-06-02T11:00:00.000Z", 1, { typed: false, ...extra }),
        ...prompts("2026-06-02T13:30:00.000Z", 1),
      ],
      turns: ["a", "b"].map((threadId) => ({
        threadId,
        startedAt: at("2026-06-02T09:30:00.000Z"),
        endedAt: at("2026-06-02T12:30:00.000Z"),
      })),
    };
    return buildReport(history, {}, "UTC").away?.agentHours;
  };
  assert.equal(between({ byProgram: true }), 6);
  assert.equal(between({}), undefined);
});

test("a phrase in capitals counts with its small letters", () => {
  const { phrases } = buildExtras({
    events: [],
    dayOf: () => "",
    tokens: { cached: 0, fresh: 0, written: 0 },
    phrases: ["kapattım", "kapattim", "kapattım"],
    projects: [],
  });
  assert.deepEqual(phrases?.list, [{ name: "kapattım", count: 3 }]);
});
