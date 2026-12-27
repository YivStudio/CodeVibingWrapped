import { type AgentEvent, buildExtras, type Extras, type History } from "../report/extras.ts";
import { familyOf, modelOf } from "../report/models.ts";
import { YEAR_FROM, YEAR_UNTIL } from "../report/report.ts";
import type { Prompt, SpendItem, Turn } from "../report/types.ts";
import { priceOf, type RateTable } from "./pricing.ts";
import type { SessionPart } from "./session.ts";
import type { T3Data } from "./t3.ts";
import type { Tokens } from "./usage.ts";

const DAY_MS = 86_400_000;
const inYear = (at: number) => at >= YEAR_FROM && at < YEAR_UNTIL;

interface Cost {
  readonly item: Omit<SpendItem, "usd">;
  usd: number;
}

function makeLedger() {
  const items = new Map<string, Cost>();
  const days = new Map<string, { readonly dayMs: number; usd: number }>();
  return {
    items,
    days,
    add: (item: Cost["item"], tool: string, dayMs: number, usd: number) => {
      if (!(usd > 0)) return;
      const key = `${item.threadId}\n${item.model?.name ?? ""}\n${tool}`;
      const cost = items.get(key);
      if (cost) cost.usd += usd;
      else items.set(key, { item, usd });
      const day = days.get(`${item.threadId}\n${dayMs}`);
      if (day) day.usd += usd;
      else days.set(`${item.threadId}\n${dayMs}`, { dayMs, usd });
    },
  };
}

/** Both sides can know a session. The one that saw more of it counts, never the two together. */
function larger<A extends { readonly usd: number }>(
  a: ReadonlyMap<string, A>,
  b: ReadonlyMap<string, A>,
): ReadonlyArray<A> {
  const all = new Map(a);
  for (const [key, entry] of b) {
    if (entry.usd > (all.get(key)?.usd ?? 0)) all.set(key, entry);
  }
  return Array.from(all.values());
}

/** Puts every session together, each prompt, run and request once. */
export function collect(
  parts: ReadonlyArray<SessionPart>,
  t3: T3Data,
  rates: RateTable,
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
  const seenUsage = new Set<string>();
  const tokens = { cached: 0, fresh: 0, written: 0 };
  const count = (totals: Tokens) => {
    tokens.cached += totals.cachedInputTokens;
    tokens.fresh += totals.uncachedInputTokens + totals.cacheCreationTokens;
    tokens.written += totals.outputTokens;
  };
  const onDisk = makeLedger();
  const inT3 = makeLedger();
  const counted = new Set<string>();

  // A resumed or forked session starts with a copy of the old one, which has the older file.
  const startOf = ({ prompts: sent, usage }: SessionPart) =>
    Math.min(sent[0]?.at ?? Infinity, usage[0]?.timestampMs ?? Infinity);
  for (const part of parts.toSorted((a, b) => startOf(a) - startOf(b))) {
    const { source, sessionId } = part;
    const known = t3.threads.get(sessionId);
    const threadId = known?.threadId ?? `${source}:${sessionId}`;
    const ownFrom = known === undefined ? Infinity : (known.ownFrom ?? Infinity);
    if (part.title !== null) titles[threadId] ??= part.title;

    for (const { at, model: id, typed, phrase, project } of part.prompts) {
      const key = `${source}:${at}`;
      if (!inYear(at) || at >= ownFrom || seenPrompts.has(key)) continue;
      seenPrompts.add(key);
      prompts.push({
        threadId,
        sentAt: at,
        fromPhone: false,
        typed,
        model: modelOf(source, id),
        family: familyOf(source, id ?? ""),
      });
      if (typed && phrase) phrases.push(phrase);
      if (typed && project) projects.push(project);
    }
    // Copies of a session hold the same runs. The one that went on has the longest last run.
    for (const [startedAt, endedAt] of part.runs) {
      if (!inYear(endedAt) || endedAt >= ownFrom) continue;
      const key = `${source}:${startedAt}`;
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
      counted.add(`${threadId}\n${source}`);
      count(record.totals);
      onDisk.add(
        { threadId, model: modelOf(source, record.model) },
        source,
        Math.floor(at / DAY_MS) * DAY_MS,
        priceOf(rates, record),
      );
    }
  }
  for (const { threadId, model, driver, dayMs, usd, totals } of t3.spend) {
    inT3.add({ threadId, model }, driver, dayMs, usd);
    if (!counted.has(`${threadId}\n${driver}`)) count(totals);
  }

  return {
    titles,
    history: {
      prompts: prompts.sort((a, b) => a.sentAt - b.sentAt),
      settled: t3.settled,
      turns: [...t3.turns, ...runs.values()],
      tasks: t3.tasks,
      spend: larger(inT3.items, onDisk.items).map(({ item, usd }) => ({ ...item, usd })),
      spendByDay: larger(inT3.days, onDisk.days),
    },
    extras: buildExtras({ events: Array.from(events.values()), tokens, phrases, projects }),
  };
}
