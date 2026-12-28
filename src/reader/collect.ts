import { type AgentEvent, buildExtras, type Extras, type History } from "../report/extras.ts";
import { familyOf, modelOf } from "../report/models.ts";
import { calendarOf, YEAR_FROM, YEAR_UNTIL } from "../report/report.ts";
import type { Prompt, SpendItem, Turn } from "../report/types.ts";
import { priceOf, type RateTable } from "./pricing.ts";
import type { SessionPart } from "./session.ts";
import type { T3Data } from "./t3.ts";
import type { Tokens, UsageRecord } from "./usage.ts";

const QUARTER_MS = 900_000;
export const inYear = (at: number) => at >= YEAR_FROM && at < YEAR_UNTIL;

interface Cost {
  readonly item: Omit<SpendItem, "usd">;
  usd: number;
}

interface Account {
  usd: number;
  readonly tokens: { cached: number; fresh: number; written: number };
  readonly items: Map<string, Cost>;
  readonly times: Map<number, number>;
}

function makeLedger() {
  const accounts = new Map<string, Account>();
  return {
    accounts,
    add: (item: Cost["item"], tool: string, at: number, usd: number, totals: Tokens) => {
      const id = `${item.threadId}\n${tool}`;
      const account = accounts.get(id) ?? {
        usd: 0,
        tokens: { cached: 0, fresh: 0, written: 0 },
        items: new Map(),
        times: new Map(),
      };
      accounts.set(id, account);
      account.tokens.cached += totals.cachedInputTokens;
      account.tokens.fresh += totals.uncachedInputTokens + totals.cacheCreationTokens;
      account.tokens.written += totals.outputTokens;
      if (!(usd > 0)) return;
      account.usd += usd;
      const name = item.model?.name ?? "";
      const cost = account.items.get(name);
      if (cost) cost.usd += usd;
      else account.items.set(name, { item, usd });
      const time = Math.floor(at / QUARTER_MS) * QUARTER_MS;
      account.times.set(time, (account.times.get(time) ?? 0) + usd);
    },
  };
}

const allTokens = ({ tokens }: Account) => tokens.cached + tokens.fresh + tokens.written;

function larger(
  a: ReadonlyMap<string, Account>,
  b: ReadonlyMap<string, Account>,
): ReadonlyArray<Account> {
  const all = new Map(a);
  for (const [key, account] of b) {
    const other = all.get(key);
    if (
      other === undefined ||
      account.usd > other.usd ||
      (account.usd === other.usd && allTokens(account) > allTokens(other))
    ) {
      all.set(key, account);
    }
  }
  return Array.from(all.values());
}

export function collect(
  parts: ReadonlyArray<SessionPart>,
  t3: T3Data,
  rates: RateTable,
  timeZone: string,
): {
  readonly history: History;
  readonly extras: Partial<Extras>;
  readonly titles: Readonly<Record<string, string>>;
} {
  const prompts: Prompt[] = [...t3.prompts];
  const runs = new Map<string, { -readonly [K in keyof Turn]: Turn[K] }>();
  const events = new Map<string, AgentEvent>(t3.events.map((event) => [event.id, event]));
  const phrases = t3.prompts.flatMap(({ phrase }) => (phrase ? [phrase] : []));
  const projects = t3.prompts.flatMap(({ typed, project }) => (typed && project ? [project] : []));
  const titles: Record<string, string> = { ...t3.titles };
  const seenPrompts = new Set<string>();
  const messageIds = new Map<string, string>();
  const sessionKeys = new Map<string, string>();
  const recordedModels = new Set<string>();
  const modelKey = (id: string, model: string) =>
    JSON.stringify([id, modelOf("claudeAgent", model)?.name ?? model]);
  for (const part of parts) {
    if (part.source !== "claudeAgent") continue;
    for (const record of part.usage) recordedModels.add(modelKey(part.sessionId, record.model));
    for (const { at, messageId } of part.prompts) {
      if (messageId) messageIds.set(`${part.sessionId}:${at}`, messageId);
    }
    const request = part.usage[0]?.dedupeKey;
    if (part.prompts.length && request) sessionKeys.set(part.sessionId, request);
  }
  const seenUsage = new Set<string>();
  const onDisk = makeLedger();
  const inT3 = makeLedger();

  const startOf = ({ prompts: sent, usage }: SessionPart) =>
    Math.min(sent[0]?.at ?? Infinity, usage[0]?.timestampMs ?? Infinity);
  const ordered = parts.toSorted(
    (a, b) => startOf(a) - startOf(b) || a.sessionId.localeCompare(b.sessionId),
  );
  for (const part of ordered) {
    const { source, sessionId } = part;
    const known = t3.threads.get(sessionId);
    const threadId = known?.threadId ?? `${source}:${sessionId}`;
    const ownFrom = known === undefined ? Infinity : (known.ownFrom ?? Infinity);
    if (part.title !== null) titles[threadId] ??= part.title;

    const keyOf = (at: number) => {
      if (source !== "claudeAgent") return `${source}:${sessionId}:${at}`;
      const id = messageIds.get(`${sessionId}:${at}`);
      return id ? `message:${id}` : `claude:${sessionKeys.get(sessionId) ?? sessionId}:${at}`;
    };
    for (const { at, model: id, typed, byProgram, phrase, project } of part.prompts) {
      const key = keyOf(at);
      if (!inYear(at) || at >= ownFrom || seenPrompts.has(key)) continue;
      seenPrompts.add(key);
      prompts.push({
        threadId,
        sentAt: at,
        fromPhone: false,
        typed,
        byProgram,
        model: modelOf(source, id),
        family: familyOf(source, id ?? ""),
      });
      if (typed && phrase) phrases.push(phrase);
      if (typed && project) projects.push(project);
    }
    for (const [startedAt, endedAt] of part.runs) {
      if (!inYear(endedAt) || endedAt >= ownFrom) continue;
      const key = keyOf(startedAt);
      const run = runs.get(key);
      if (run === undefined) runs.set(key, { threadId, startedAt, endedAt });
      else run.endedAt = Math.max(run.endedAt, endedAt);
    }
    for (const event of part.events) if (inYear(event.at)) events.set(event.id, event);
    for (const record of part.usage) {
      const at = record.timestampMs;
      const key = record.dedupeKey ?? `${sessionId}:${at}:${JSON.stringify(record.totals)}`;
      if (!inYear(at) || seenUsage.has(key)) continue;
      seenUsage.add(key);
      const model = modelOf(source, record.model) ?? modelOf(source, record.rateModel ?? null);
      onDisk.add({ threadId, model }, source, at, priceOf(rates, record), record.totals);
    }
  }
  const summaries = new Map<string, UsageRecord>();
  const covered = new Set<string>();
  for (const { backgroundUsage } of ordered) {
    for (const record of backgroundUsage ?? []) {
      const key = record.dedupeKey;
      if (!key || !inYear(record.timestampMs)) continue;
      if (recordedModels.has(modelKey(record.sessionId, record.model))) covered.add(key);
      const previous = summaries.get(key);
      if (!previous || previous.timestampMs < record.timestampMs) summaries.set(key, record);
    }
  }
  for (const [key, record] of summaries) {
    const { sessionId, model, timestampMs, totals } = record;
    if (covered.has(key)) continue;
    const threadId = t3.threads.get(sessionId)?.threadId ?? `claudeAgent:${sessionId}`;
    onDisk.add(
      { threadId, model: modelOf("claudeAgent", model) },
      "claudeAgent",
      timestampMs,
      priceOf(rates, record, true),
      totals,
    );
  }
  for (const { threadId, model, driver, at, usd, totals } of t3.spend) {
    inT3.add({ threadId, model }, driver, at, usd, totals);
  }
  const accounts = larger(onDisk.accounts, inT3.accounts);
  const sum = (kind: keyof Account["tokens"]) =>
    accounts.reduce((total, account) => total + account.tokens[kind], 0);
  const localOf = calendarOf(timeZone);

  return {
    titles,
    history: {
      prompts: prompts.sort((a, b) => a.sentAt - b.sentAt),
      settled: t3.settled,
      turns: [...t3.turns, ...runs.values()],
      tasks: t3.tasks,
      spend: accounts.flatMap(({ items }) =>
        Array.from(items.values(), ({ item, usd }) => ({ ...item, usd })),
      ),
      spendByTime: accounts.flatMap(({ times }) => Array.from(times, ([at, usd]) => ({ at, usd }))),
    },
    extras: buildExtras({
      events: Array.from(events.values()),
      dayOf: (at) => localOf(at).day,
      tokens: { cached: sum("cached"), fresh: sum("fresh"), written: sum("written") },
      phrases,
      projects,
    }),
  };
}
