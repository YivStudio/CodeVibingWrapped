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

/** With fewer prompts than this, a year has nothing to tell. */
export const WRAPPED_MIN_PROMPTS = 20;

/** How much time one bar covers. Short histories use weeks or days. */
export type WrappedUnit = "month" | "week" | "day";

export interface WrappedTrend {
  /** One bar per period, oldest first. Null when the period has too little to show. */
  readonly bars: ReadonlyArray<{ readonly start: string; readonly value: number | null }>;
  /** Index of the highest bar with enough active days to name. */
  readonly peak: number;
  /** Index of the newest bar with enough active days to name. */
  readonly latest: number;
  /** Index of the oldest such bar when `latest` is far from it; null when little changed. */
  readonly changedFrom: number | null;
}

/** A job title for the person's year, from what sets it apart. */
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

/** With fewer prompts than this, the longest thread is an ordinary one. */
const LONG_THREAD_PROMPTS = 40;

/** A break is long enough to have left the computer and short enough to be one absence. */
const BREAK_HOURS = { least: 3, most: 16 };
/** A run open for longer than this may be waiting for an answer, so it does not count as work. */
const LONGEST_WORKING_RUN_HOURS = 3;
/** Someone whose quickest try took longer than this was in no hurry. */
const QUICK_TRY_HOURS = 72;

/** A part is missing when there is too little for it. */
export interface WrappedReport extends Partial<Extras> {
  readonly year: number;
  readonly unit: WrappedUnit;
  readonly since: string | null;
  readonly prompts: number;
  readonly settledThreads: number;
  /** Prompts on every active day, oldest first. */
  readonly daily: ReadonlyArray<{ readonly day: string; readonly prompts: number }>;
  readonly families?: ReadonlyArray<{
    readonly start: string;
    /** Shares from 0 to 1, of the families used; null when the period has too little to show. */
    readonly shares: Readonly<Partial<Record<WrappedFamily, number>>> | null;
  }>;
  /** The most prompted model of each day. `ranking` counts its days. */
  readonly mainModel?: {
    readonly days: ReadonlyArray<{ readonly day: string; readonly model: string }>;
    readonly ranking: ReadonlyArray<{ readonly model: WrappedModel; readonly days: number }>;
  };
  /** Tasks one model handed to another, most first. */
  readonly handoffs?: ReadonlyArray<{
    readonly from: WrappedModel;
    readonly to: WrappedModel;
    readonly tasks: number;
  }>;
  readonly promptsPerDay?: WrappedTrend;
  readonly hours?: {
    /** Prompts in each local hour, midnight first. */
    readonly prompts: ReadonlyArray<number>;
    readonly busiest: number;
    /** The longest stretch with almost no prompts. It can wrap past midnight. */
    readonly quiet?: { readonly from: number; readonly length: number };
  };
  /** Most agents working at the same moment in the year. */
  readonly peakAgents: number;
  /** That moment, and when each of those agents started and finished. */
  readonly peak?: { readonly at: number; readonly spans: ReadonlyArray<Span> };
  /** The thread with the most prompts, and how many each of its days got. */
  readonly longestThread?: {
    readonly threadId: string;
    readonly prompts: number;
    readonly days: ReadonlyArray<{ readonly day: string; readonly prompts: number }>;
  };
  /** The break between two prompts in which agents worked the most, and their runs inside it. */
  readonly away?: Span & {
    readonly agentHours: number;
    readonly spans: ReadonlyArray<Span & { readonly threadId: string }>;
  };
  /** The day agents worked the most hours between them, only when that is more than a day has. */
  readonly workday?: {
    readonly day: string;
    readonly agentHours: number;
    readonly threads: ReadonlyArray<{ readonly threadId: string; readonly hours: number }>;
  };
  /** New models and the first prompt each one got, quickest first. */
  readonly launches?: ReadonlyArray<{
    readonly model: WrappedModel;
    readonly launchedAt: number;
    readonly triedAt: number;
  }>;
  /** What the year cost at API prices, only when at least $20 was priced. */
  readonly spend?: {
    readonly since: string;
    /** Latest priced day. Agents can go on after the last prompt. */
    readonly until: string;
    readonly totalUsd: number;
    /** Top priced models (up to 3), most first. */
    readonly models: ReadonlyArray<{ readonly model: WrappedModel; readonly usd: number }>;
    readonly restUsd: number;
    readonly peakDay?: { readonly day: string; readonly usd: number };
    /** Set when one family got most prompts and another most of the spend. */
    readonly contrast?: {
      readonly promptFamily: WrappedFamily;
      readonly spendFamily: WrappedFamily;
      readonly spendShare: number;
    };
  };
  /** The most days in a row with a prompt, when there are at least 3. */
  readonly streak?: Streak;
  readonly title: WrappedTitle;
  /** The number that earned the title. */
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

/** Prompts a bar needs to be drawn, and active days it needs to be named in a sentence. */
const PERIOD_LIMITS = {
  month: { prompts: 20, activeDays: 10 },
  week: { prompts: 8, activeDays: 3 },
  day: { prompts: 3, activeDays: 1 },
} as const satisfies Record<WrappedUnit, { prompts: number; activeDays: number }>;

const utcDay = (at: number) => new Date(at).toISOString().slice(0, 10);
const addDays = (day: string, days: number) => utcDay(Date.parse(day) + days * DAY_MS);
const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);
/** 0 is Monday. */
const weekday = (day: string) => (new Date(day).getUTCDay() + 6) % 7;

const periodStart = (day: string, unit: WrappedUnit) =>
  unit === "month" ? `${day.slice(0, 7)}-01` : unit === "week" ? addDays(day, -weekday(day)) : day;

const nextPeriod = (start: string, unit: WrappedUnit) =>
  unit === "month"
    ? periodStart(addDays(start, 31), unit)
    : addDays(start, unit === "week" ? 7 : 1);

/** Every period from the one with `first` to the one with `last`, empty ones too. */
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

/** Average prompts on an active day, per period. */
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
  // A period that just started can have a wild average. It may not stand taller than the peak.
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
  // One day against another is mostly noise.
  const changed =
    unit !== "day" && round(from) !== round(to) && (to / from >= 1.5 || to / from <= 0.67);
  // Without a change, the card names the peak. Two equal bars have none.
  const tied = drawn.filter((bar) => bar.value !== null && round(bar.value) === round(peak.value!));
  if (!changed && tied.length > 1) return undefined;
  return {
    bars: drawn.map(({ start, value }) => ({ start, value })),
    peak: drawn.findIndex((bar) => bar.start === peak.start),
    latest,
    changedFrom: changed ? oldest : null,
  };
}

/** The moment most spans were open. One that ends as another starts does not overlap it. */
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
    // Less work than time away is nothing to tell.
    if (agentHours > length && agentHours > (best?.agentHours ?? 0)) {
      best = { startedAt, endedAt, agentHours, spans };
    }
  }
  return best;
}

/** Each day from `from` to `to` and when it ends. Asking for the day of every run would be slow. */
function daysOf(from: number, to: number, dayOf: (at: number) => string) {
  // Every time zone starts its days on a quarter of an hour, and no day has more than 25 hours.
  const quarterMs = HOUR_MS / 4;
  const days: Array<{ readonly day: string; readonly endsAt: number }> = [];
  for (let at = from; at < to; at = days.at(-1)!.endsAt) {
    const day = dayOf(at);
    let same = Math.floor(at / quarterMs);
    let next = same + 101;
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

/** A model's id in `LAUNCHED`: "Opus 5.5" is "claude-opus-5-5". */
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
      // Someone with early access did not wait for the launch.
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
  // A model that starts copies of itself would hide who works with whom.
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
  // A quiet hour has under a quarter of an average hour's prompts.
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
  byDay: ReadonlyArray<{ readonly dayMs: number; readonly usd: number }>,
  prompts: ReadonlyArray<Prompt>,
): WrappedReport["spend"] {
  if (items.length === 0 || byDay.length === 0) return undefined;
  const sinceDay = utcDay(byDay.reduce((least, { dayMs }) => Math.min(least, dayMs), Infinity));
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
    // Other providers have no name to put in the sentence.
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
  for (const { dayMs, usd } of byDay) {
    const day = utcDay(dayMs);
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

/** Some systems report a zone that `Intl` rejects, such as `Etc/Unknown`. */
function supportedTimeZone(timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone }).resolvedOptions().timeZone;
  } catch {
    return "UTC";
  }
}

const TITLES: ReadonlyArray<{
  readonly title: WrappedTitle;
  /** Where the number stops being ordinary. The one furthest past its own mark gives the title. */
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

export function buildReport(
  history: History,
  extras: Partial<Extras>,
  systemTimeZone: string,
): WrappedReport {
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
  // Every time zone offset is a multiple of 15 minutes, so a quarter of an hour shares one local hour.
  const QUARTER_HOUR_MS = 900_000;
  const bucketCache = new Map<number, { readonly day: string; readonly hour: number }>();
  const localOf = (at: number) => {
    const bucket = Math.floor(at / QUARTER_HOUR_MS);
    const hit = bucketCache.get(bucket);
    if (hit !== undefined) return hit;
    const hour = Number(hourFormat.format(at));
    // Late nights belong to the evening before, so a day starts at 6 AM.
    const rawDay = addDays(dayFormat.format(at), hour < 6 ? -1 : 0);
    const day = rawDay < FIRST_DAY ? FIRST_DAY : rawDay > LAST_DAY ? LAST_DAY : rawDay;
    const entry = { day, hour };
    bucketCache.set(bucket, entry);
    return entry;
  };
  const dayOf = (at: number) => localOf(at).day;
  const all = history.prompts.map((prompt) => {
    const { day, hour } = localOf(prompt.sentAt);
    return { ...prompt, day, hour };
  });

  // One paste can arrive as many messages, so count messages in quick succession once.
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
    away: busiestBreak(all, history.turns),
    workday: busiestWorkday(runs, dayOf),
    launches: launches(prompts),
    spend: spendReport(history.spend, history.spendByDay, prompts),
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
