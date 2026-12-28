import { LAUNCHED } from "./models.ts";
import { type Extras, type History, longestStreak, type Streak } from "./extras.ts";
import type {
  Prompt as Sent,
  SpendItem,
  Task,
  Turn,
  WrappedFamily,
  WrappedModel,
} from "./types.ts";

export const WRAPPED_YEAR = 2026;
export const YEAR_FROM = Date.UTC(WRAPPED_YEAR, 0, 1);
export const YEAR_UNTIL = Date.UTC(WRAPPED_YEAR + 1, 0, 1);

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

export const WRAPPED_MIN_PROMPTS = 20;

export type WrappedUnit = "month" | "week" | "day";

export interface WrappedTrend {
  readonly bars: ReadonlyArray<{ readonly start: string; readonly value: number | null }>;
  readonly peak: number;
  readonly latest: number;
  readonly changedFrom: number | null;
}

export type WrappedTitle =
  | "airTrafficController"
  | "middleManager"
  | "absenteeBoss"
  | "speedrunner"
  | "nightShift"
  | "openingShift"
  | "weekendWarrior"
  | "remoteWorker"
  | "freeAgent"
  | "regular";

const LONG_THREAD_PROMPTS = 40;

const BREAK_HOURS = { least: 3, most: 16 };
const LONGEST_WORKING_RUN_HOURS = 3;
const QUICK_TRY_HOURS = 72;

export interface WrappedReport extends Partial<Extras> {
  readonly year: number;
  readonly unit: WrappedUnit;
  readonly since: string | null;
  readonly prompts: number;
  readonly settledThreads: number;
  readonly daily: ReadonlyArray<{ readonly day: string; readonly prompts: number }>;
  readonly families?: ReadonlyArray<{
    readonly start: string;
    readonly shares: Readonly<Partial<Record<WrappedFamily, number>>> | null;
  }>;
  readonly mainModel?: {
    readonly days: ReadonlyArray<{ readonly day: string; readonly model: string }>;
    readonly ranking: ReadonlyArray<{ readonly model: WrappedModel; readonly days: number }>;
  };
  readonly handoffs?: ReadonlyArray<{
    readonly from: WrappedModel;
    readonly to: WrappedModel;
    readonly tasks: number;
  }>;
  readonly promptsPerDay?: WrappedTrend;
  readonly hours?: {
    readonly prompts: ReadonlyArray<number>;
    readonly busiest: number;
    readonly quiet?: { readonly from: number; readonly length: number };
  };
  readonly peakAgents: number;
  readonly peak?: { readonly at: number; readonly spans: ReadonlyArray<Span> };
  readonly longestThread?: {
    readonly threadId: string;
    readonly prompts: number;
    readonly days: ReadonlyArray<{ readonly day: string; readonly prompts: number }>;
  };
  readonly away?: Span & {
    readonly agentHours: number;
    readonly spans: ReadonlyArray<Span & { readonly threadId: string }>;
  };
  readonly workday?: {
    readonly day: string;
    readonly agentHours: number;
    readonly threads: ReadonlyArray<{ readonly threadId: string; readonly hours: number }>;
  };
  readonly launches?: ReadonlyArray<{
    readonly model: WrappedModel;
    readonly launchedAt: number;
    readonly triedAt: number;
  }>;
  readonly spend?: {
    readonly since: string;
    readonly until: string;
    readonly totalUsd: number;
    readonly models: ReadonlyArray<{ readonly model: WrappedModel; readonly usd: number }>;
    readonly restUsd: number;
    readonly peakDay?: { readonly day: string; readonly usd: number };
    readonly contrast?: {
      readonly promptFamily: WrappedFamily;
      readonly spendFamily: WrappedFamily;
      readonly spendShare: number;
    };
  };
  readonly streak?: Streak;
  readonly title: WrappedTitle;
  readonly titleValue: number;
}

interface Span {
  readonly startedAt: number;
  readonly endedAt: number;
}

interface Prompt extends Sent {
  readonly day: string;
  readonly hour: number;
}

interface Period {
  readonly start: string;
  readonly prompts: ReadonlyArray<Prompt>;
  readonly days: ReadonlyMap<string, ReadonlyArray<Prompt>>;
  readonly enough: boolean;
}

const PERIOD_LIMITS = {
  month: { prompts: 20, activeDays: 10 },
  week: { prompts: 8, activeDays: 3 },
  day: { prompts: 3, activeDays: 1 },
} as const satisfies Record<WrappedUnit, { prompts: number; activeDays: number }>;

const utcDay = (at: number) => new Date(at).toISOString().slice(0, 10);
const addDays = (day: string, days: number) => utcDay(Date.parse(day) + days * DAY_MS);
const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);
const weekday = (day: string) => (new Date(day).getUTCDay() + 6) % 7;

const periodStart = (day: string, unit: WrappedUnit) =>
  unit === "month" ? `${day.slice(0, 7)}-01` : unit === "week" ? addDays(day, -weekday(day)) : day;

const nextPeriod = (start: string, unit: WrappedUnit) =>
  unit === "month"
    ? periodStart(addDays(start, 31), unit)
    : addDays(start, unit === "week" ? 7 : 1);

function periodStarts(first: string, last: string, unit: WrappedUnit): ReadonlyArray<string> {
  const starts: string[] = [];
  const end = periodStart(last, unit);
  for (let start = periodStart(first, unit); start <= end; start = nextPeriod(start, unit)) {
    starts.push(start);
  }
  return starts;
}

function splitPeriods(prompts: ReadonlyArray<Prompt>, unit: WrappedUnit): ReadonlyArray<Period> {
  const first = prompts[0];
  const last = prompts.at(-1);
  if (!first || !last) return [];
  const byStart = Map.groupBy(prompts, (prompt) => periodStart(prompt.day, unit));
  const periods = periodStarts(first.day, last.day, unit).map((start): Period => {
    const list = byStart.get(start) ?? [];
    return {
      start,
      prompts: list,
      days: Map.groupBy(list, (prompt) => prompt.day),
      enough: list.length >= PERIOD_LIMITS[unit].prompts,
    };
  });
  return periods.slice(
    periods.findIndex((period) => period.enough),
    periods.findLastIndex((period) => period.enough) + 1,
  );
}

function trend(periods: ReadonlyArray<Period>, unit: WrappedUnit): WrappedTrend | undefined {
  const round = Math.round;
  const bars = periods.map((period) => {
    const value = period.enough ? period.prompts.length / period.days.size : null;
    return {
      start: period.start,
      value,
      named: value !== null && period.days.size >= PERIOD_LIMITS[unit].activeDays,
    };
  });
  const candidates = bars.filter((bar) => bar.named);
  if (candidates.length < 3) return undefined;
  const peak = candidates.reduce((top, bar) => (bar.value! > top.value! ? bar : top));
  const shown = bars.map((bar) =>
    bar.value !== null && bar.value > peak.value! ? { ...bar, value: null } : bar,
  );
  const drawn = shown.slice(
    shown.findIndex((bar) => bar.value !== null),
    shown.findLastIndex((bar) => bar.value !== null) + 1,
  );
  const oldest = drawn.findIndex((bar) => bar.named);
  const latest = drawn.findLastIndex((bar) => bar.named);
  const from = drawn[oldest]!.value!;
  const to = drawn[latest]!.value!;
  if (from === 0) return undefined;
  const changed =
    unit !== "day" && round(from) !== round(to) && (to / from >= 1.5 || to / from <= 0.67);
  const tied = drawn.filter((bar) => bar.value !== null && round(bar.value) === round(peak.value!));
  if (!changed && tied.length > 1) return undefined;
  return {
    bars: drawn.map(({ start, value }) => ({ start, value })),
    peak: drawn.findIndex((bar) => bar.start === peak.start),
    latest,
    changedFrom: changed ? oldest : null,
  };
}

function busiestMoment(spans: ReadonlyArray<Span>): WrappedReport["peak"] {
  const events = spans
    .flatMap((span) => [
      { at: span.startedAt, change: 1 },
      { at: span.endedAt, change: -1 },
    ])
    .sort((a, b) => a.at - b.at || a.change - b.change);
  let open = 0;
  let most = 0;
  let peakAt = 0;
  for (const { at, change } of events) {
    open += change;
    if (open > most) {
      most = open;
      peakAt = at;
    }
  }
  if (most === 0) return undefined;
  return {
    at: peakAt,
    spans: spans
      .filter((span) => span.startedAt <= peakAt && span.endedAt > peakAt)
      .map(({ startedAt, endedAt }) => ({ startedAt, endedAt }))
      .sort((a, b) => a.startedAt - b.startedAt),
  };
}

const workingRuns = (turns: ReadonlyArray<Turn>) =>
  turns.filter(
    ({ startedAt, endedAt }) => endedAt - startedAt <= LONGEST_WORKING_RUN_HOURS * HOUR_MS,
  );

function busiestBreak(
  prompts: ReadonlyArray<Sent>,
  turns: ReadonlyArray<Turn>,
): WrappedReport["away"] {
  let best: WrappedReport["away"];
  for (let index = 1; index < prompts.length; index += 1) {
    const startedAt = prompts[index - 1]!.sentAt;
    const endedAt = prompts[index]!.sentAt;
    const length = (endedAt - startedAt) / HOUR_MS;
    if (length < BREAK_HOURS.least || length > BREAK_HOURS.most) continue;
    const during = turns.filter((turn) => turn.endedAt > startedAt && turn.startedAt < endedAt);
    const spans = workingRuns(during)
      .map((run) => ({
        startedAt: Math.max(run.startedAt, startedAt),
        endedAt: Math.min(run.endedAt, endedAt),
        threadId: run.threadId,
      }))
      .sort((a, b) => a.startedAt - b.startedAt);
    const agentHours =
      spans.reduce((total, span) => total + span.endedAt - span.startedAt, 0) / HOUR_MS;
    if (agentHours > length && agentHours > (best?.agentHours ?? 0)) {
      best = { startedAt, endedAt, agentHours, spans };
    }
  }
  return best;
}

function daysOf(from: number, to: number, dayOf: (at: number) => string) {
  const quarterMs = HOUR_MS / 4;
  const days: Array<{ readonly day: string; readonly endsAt: number }> = [];
  for (let at = from; at < to; at = days.at(-1)!.endsAt) {
    const day = dayOf(at);
    let same = Math.floor(at / quarterMs);
    let next = same + (4 * DAY_MS) / quarterMs;
    while (next - same > 1) {
      const middle = Math.floor((same + next) / 2);
      if (dayOf(middle * quarterMs) === day) same = middle;
      else next = middle;
    }
    days.push({ day, endsAt: next * quarterMs });
  }
  return days;
}

function busiestWorkday(
  runs: ReadonlyArray<Turn>,
  dayOf: (at: number) => string,
): WrappedReport["workday"] {
  const first = runs.reduce((least, { startedAt }) => Math.min(least, startedAt), Infinity);
  const last = runs.reduce((most, { endedAt }) => Math.max(most, endedAt), 0);
  const days = daysOf(first, last, dayOf).map((day) => ({
    ...day,
    agentHours: 0,
    threads: new Map<string, number>(),
  }));
  for (const { threadId, startedAt, endedAt } of runs) {
    let from = startedAt;
    for (const entry of days) {
      if (from >= endedAt) break;
      if (from >= entry.endsAt) continue;
      const to = Math.min(endedAt, entry.endsAt);
      const hours = (to - from) / HOUR_MS;
      entry.agentHours += hours;
      entry.threads.set(threadId, (entry.threads.get(threadId) ?? 0) + hours);
      from = to;
    }
  }
  const best = days.reduce<(typeof days)[number] | undefined>(
    (top, entry) => (entry.agentHours > (top?.agentHours ?? 0) ? entry : top),
    undefined,
  );
  if (!best || Math.round(best.agentHours) <= 24) return undefined;
  return {
    day: best.day,
    agentHours: best.agentHours,
    threads: Array.from(best.threads, ([threadId, hours]) => ({ threadId, hours })).sort(
      (a, b) => b.hours - a.hours,
    ),
  };
}

const launchId = ({ name, family }: WrappedModel) => {
  const id = name.toLowerCase().replaceAll(" ", "-");
  return family === "claude" ? `claude-${id.replaceAll(".", "-")}` : id;
};

function launches(prompts: ReadonlyArray<Sent>): WrappedReport["launches"] {
  const tried = new Map<string, { readonly model: WrappedModel; readonly triedAt: number }>();
  let knownFrom = Infinity;
  for (const { model, sentAt } of prompts) {
    if (model === null) continue;
    knownFrom = Math.min(knownFrom, sentAt);
    const id = launchId(model);
    if (!tried.has(id)) tried.set(id, { model, triedAt: sentAt });
  }
  const list = Object.entries(LAUNCHED)
    .flatMap(([id, hour]) => {
      const first = tried.get(id);
      const launchedAt = Date.parse(`${hour}:00:00.000Z`);
      return first && launchedAt >= knownFrom && first.triedAt >= launchedAt
        ? [{ ...first, launchedAt }]
        : [];
    })
    .sort((a, b) => a.triedAt - a.launchedAt - (b.triedAt - b.launchedAt));
  const quickest = list[0];
  return list.length >= 2 && quickest!.triedAt - quickest!.launchedAt <= QUICK_TRY_HOURS * HOUR_MS
    ? list
    : undefined;
}

function familyShares(
  periods: ReadonlyArray<Period>,
  unit: WrappedUnit,
): WrappedReport["families"] {
  if (periods.filter((period) => period.enough).length < (unit === "month" ? 2 : 3))
    return undefined;
  return periods.map(({ start, prompts, enough }) => ({
    start,
    shares: enough
      ? Object.fromEntries(
          Array.from(
            Map.groupBy(prompts, (prompt) => prompt.family),
            ([family, list]) => [family, list.length / prompts.length],
          ),
        )
      : null,
  }));
}

type ModelPrompt = Prompt & { readonly model: WrappedModel };

function mainModel(prompts: ReadonlyArray<ModelPrompt>): WrappedReport["mainModel"] {
  const days = Array.from(
    Map.groupBy(prompts, (prompt) => prompt.day),
    ([day, list]) => {
      const [top] = Array.from(Map.groupBy(list, (prompt) => prompt.model.name).values()).sort(
        (a, b) => b.length - a.length,
      );
      return { day, model: top![0]!.model };
    },
  );
  const ranking = Array.from(Map.groupBy(days, (entry) => entry.model.name).values(), (list) => ({
    model: list[0]!.model,
    days: list.length,
  })).sort((a, b) => b.days - a.days);
  if (days.length < 5 || ranking.length < 2) return undefined;
  return { days: days.map(({ day, model }) => ({ day, model: model.name })), ranking };
}

function handoffs(
  tasks: ReadonlyArray<Task>,
  ownThreads: ReadonlySet<string>,
): WrappedReport["handoffs"] {
  const between = tasks.flatMap(({ threadId, from, to }) =>
    ownThreads.has(threadId) && from !== null && to !== null && from.name !== to.name
      ? [{ from, to }]
      : [],
  );
  if (between.length < 50) return undefined;
  return Array.from(
    Map.groupBy(between, ({ from, to }) => `${from.name}\n${to.name}`).values(),
    (list) => ({
      from: list[0]!.from,
      to: list[0]!.to,
      tasks: list.length,
    }),
  )
    .sort((a, b) => b.tasks - a.tasks)
    .filter((pair) => pair.tasks >= between.length * 0.02)
    .slice(0, 10);
}

function hoursOfDay(prompts: ReadonlyArray<Prompt>): WrappedReport["hours"] {
  const hours = Array.from({ length: 24 }, () => 0);
  for (const prompt of prompts) hours[prompt.hour]! += 1;
  const at = (hour: number) => hours[hour % 24]!;
  const quietBelow = prompts.length / 24 / 4;
  let quiet = { from: 0, length: 0 };
  for (let from = 0; from < 24; from += 1) {
    let length = 0;
    while (length < 24 && at(from + length) < quietBelow) length += 1;
    if (length > quiet.length) quiet = { from, length };
  }
  if (prompts.length < 100) return undefined;
  return {
    prompts: hours,
    busiest: hours.indexOf(Math.max(...hours)),
    ...(quiet.length < 3 ? {} : { quiet }),
  };
}

const MIN_SPEND_USD = 20;
function spendReport(
  items: ReadonlyArray<SpendItem>,
  byTime: ReadonlyArray<{ readonly at: number; readonly usd: number }>,
  prompts: ReadonlyArray<Prompt>,
  dayOf: (at: number) => string,
): WrappedReport["spend"] {
  if (items.length === 0 || byTime.length === 0) return undefined;
  const sinceDay = dayOf(byTime.reduce((least, { at }) => Math.min(least, at), Infinity));
  let totalUsd = 0;
  let unlistedUsd = 0;
  const byModel = new Map<string, { model: WrappedModel; usd: number }>();
  const byFamily = new Map<WrappedFamily, number>();
  for (const item of items) {
    totalUsd += item.usd;
    if (!item.model) {
      unlistedUsd += item.usd;
      continue;
    }
    const existing = byModel.get(item.model.name);
    if (existing) existing.usd += item.usd;
    else byModel.set(item.model.name, { model: item.model, usd: item.usd });
    byFamily.set(item.model.family, (byFamily.get(item.model.family) ?? 0) + item.usd);
  }
  if (totalUsd < MIN_SPEND_USD) return undefined;
  const sorted = Array.from(byModel.values()).sort((a, b) => b.usd - a.usd);
  const topModels = sorted.slice(0, 3);
  const restUsd = sorted.slice(3).reduce((sum, entry) => sum + entry.usd, unlistedUsd);

  const windowPrompts = prompts.filter((prompt) => prompt.day >= sinceDay);
  const [topPromptFamily] = Array.from(
    Map.groupBy(windowPrompts, (prompt) => prompt.family),
    ([family, list]) => ({ family, count: list.length }),
  ).sort((a, b) => b.count - a.count);
  const [topSpendFamily] = Array.from(byFamily, ([family, usd]) => ({ family, usd })).sort(
    (a, b) => b.usd - a.usd,
  );
  const spendShare = topSpendFamily ? topSpendFamily.usd / totalUsd : 0;
  const contrast =
    topPromptFamily &&
    topSpendFamily &&
    topPromptFamily.family !== topSpendFamily.family &&
    topPromptFamily.family !== "other" &&
    topSpendFamily.family !== "other" &&
    spendShare >= 0.55
      ? {
          promptFamily: topPromptFamily.family,
          spendFamily: topSpendFamily.family,
          spendShare,
        }
      : undefined;

  const dailySpend = new Map<string, number>();
  for (const { at, usd } of byTime) {
    const day = dayOf(at);
    dailySpend.set(day, (dailySpend.get(day) ?? 0) + usd);
  }
  const [peakDayEntry] = Array.from(dailySpend, ([day, usd]) => ({ day, usd })).sort(
    (a, b) => b.usd - a.usd,
  );
  const peakDay = peakDayEntry && peakDayEntry.usd >= 1 ? peakDayEntry : undefined;

  return {
    since: sinceDay,
    until: Array.from(dailySpend.keys()).reduce((a, b) => (b > a ? b : a), sinceDay),
    totalUsd,
    models: topModels,
    restUsd,
    ...(peakDay ? { peakDay } : {}),
    ...(contrast ? { contrast } : {}),
  };
}

const FIRST_DAY = `${WRAPPED_YEAR}-01-01`;
const LAST_DAY = `${WRAPPED_YEAR}-12-31`;

function supportedTimeZone(timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone }).resolvedOptions().timeZone;
  } catch {
    return "UTC";
  }
}

const TITLES: ReadonlyArray<{
  readonly title: WrappedTitle;
  readonly from: number;
  readonly value: (year: YearNumbers) => number;
}> = [
  { title: "airTrafficController", from: 10, value: ({ peakAgents }) => peakAgents },
  { title: "middleManager", from: 150, value: ({ tasks }) => tasks },
  { title: "absenteeBoss", from: 25, value: ({ minutesPerPrompt }) => minutesPerPrompt },
  { title: "speedrunner", from: 100, value: ({ busiestDay }) => busiestDay },
  { title: "nightShift", from: 0.25, value: ({ share }) => share(({ hour }) => hour < 5) },
  {
    title: "openingShift",
    from: 0.2,
    value: ({ share }) => share(({ hour }) => hour >= 5 && hour < 9),
  },
  {
    title: "weekendWarrior",
    from: 0.4,
    value: ({ share }) => share(({ day }) => weekday(day) >= 5),
  },
  { title: "remoteWorker", from: 0.15, value: ({ share }) => share(({ fromPhone }) => fromPhone) },
  { title: "freeAgent", from: 3, value: ({ families }) => families },
];

interface YearNumbers {
  readonly peakAgents: number;
  readonly tasks: number;
  readonly minutesPerPrompt: number;
  readonly busiestDay: number;
  readonly families: number;
  readonly share: (matches: (prompt: Prompt) => boolean) => number;
}

export function calendarOf(systemTimeZone: string) {
  const timeZone = supportedTimeZone(systemTimeZone);
  const dayFormat = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const hourFormat = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour: "numeric",
    hourCycle: "h23",
  });
  const QUARTER_HOUR_MS = 900_000;
  const bucketCache = new Map<number, { readonly day: string; readonly hour: number }>();
  return (at: number) => {
    const bucket = Math.floor(at / QUARTER_HOUR_MS);
    const hit = bucketCache.get(bucket);
    if (hit !== undefined) return hit;
    const hour = Number(hourFormat.format(at));
    const rawDay = addDays(dayFormat.format(at), hour < 6 ? -1 : 0);
    const day = rawDay < FIRST_DAY ? FIRST_DAY : rawDay > LAST_DAY ? LAST_DAY : rawDay;
    const entry = { day, hour };
    bucketCache.set(bucket, entry);
    return entry;
  };
}

export function buildReport(
  history: History,
  extras: Partial<Extras>,
  systemTimeZone: string,
): WrappedReport {
  const localOf = calendarOf(systemTimeZone);
  const dayOf = (at: number) => localOf(at).day;
  const all = history.prompts.map((prompt) => {
    const { day, hour } = localOf(prompt.sentAt);
    return { ...prompt, day, hour };
  });

  const lastSent = new Map<string, number>();
  const prompts = all.filter((prompt) => {
    if (!prompt.typed) return false;
    const gap = prompt.sentAt - (lastSent.get(prompt.threadId) ?? 0);
    lastSent.set(prompt.threadId, prompt.sentAt);
    return gap >= 2_000;
  });
  const first = prompts[0];
  const ownThreads = new Set(prompts.map((prompt) => prompt.threadId));
  const settledThreads = history.settled.filter(({ threadId }) => ownThreads.has(threadId));
  const withModel = prompts.flatMap((prompt): ModelPrompt[] =>
    prompt.model === null ? [] : [{ ...prompt, model: prompt.model }],
  );

  const activeDays = first ? daysBetween(first.day, prompts.at(-1)!.day) + 1 : 0;
  const unit: WrappedUnit = activeDays > 84 ? "month" : activeDays > 14 ? "week" : "day";
  const peak = busiestMoment(history.turns);
  const peakAgents = peak?.spans.length ?? 0;
  const base: WrappedReport = {
    year: WRAPPED_YEAR,
    unit,
    since: first?.day ?? null,
    prompts: prompts.length,
    settledThreads: settledThreads.length,
    daily: Array.from(
      Map.groupBy(prompts, (prompt) => prompt.day),
      ([day, list]) => ({ day, prompts: list.length }),
    ),
    peakAgents,
    title: "regular",
    titleValue: prompts.length,
  };
  if (!first || prompts.length < WRAPPED_MIN_PROMPTS) return base;

  const periods = splitPeriods(prompts, unit);
  const [longest] = Array.from(Map.groupBy(prompts, (prompt) => prompt.threadId)).sort(
    (a, b) => b[1].length - a[1].length,
  );
  const runs = workingRuns(history.turns);
  const titled = TITLES.map(({ title, from, value }) => {
    const reached = value({
      peakAgents,
      tasks: history.tasks.length,
      minutesPerPrompt:
        runs.reduce((total, run) => total + run.endedAt - run.startedAt, 0) /
        60_000 /
        prompts.length,
      busiestDay: Math.max(...base.daily.map((day) => day.prompts)),
      families: new Set(prompts.map(({ family }) => family)).size,
      share: (matches) => prompts.filter(matches).length / prompts.length,
    });
    return { title, titleValue: reached, past: reached / from };
  }).reduce((a, b) => (b.past > a.past ? b : a));
  const hours = hoursOfDay(prompts);

  const optional = {
    peak,
    longestThread:
      longest && longest[1].length >= LONG_THREAD_PROMPTS
        ? {
            threadId: longest[0],
            prompts: longest[1].length,
            days: Array.from(
              Map.groupBy(longest[1], (prompt) => prompt.day),
              ([day, sent]) => ({ day, prompts: sent.length }),
            ),
          }
        : undefined,
    away: busiestBreak(
      all.filter(({ byProgram }) => byProgram !== true),
      history.turns,
    ),
    workday: busiestWorkday(runs, dayOf),
    launches: launches(prompts),
    spend: spendReport(history.spend, history.spendByTime, prompts, dayOf),
    families: familyShares(periods, unit),
    mainModel: mainModel(withModel),
    handoffs: handoffs(history.tasks, ownThreads),
    promptsPerDay: trend(periods, unit),
    hours,
    streak: longestStreak(base.daily),
  };
  return {
    ...base,
    ...extras,
    ...(titled.past >= 1 ? { title: titled.title, titleValue: titled.titleValue } : {}),
    ...(Object.fromEntries(
      Object.entries(optional).filter(([, value]) => value !== undefined),
    ) as Partial<WrappedReport>),
  };
}
