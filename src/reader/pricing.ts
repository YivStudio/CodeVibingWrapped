import type { Tokens, UsageRecord, UsageSpeed } from "./usage.ts";

export interface TokenRates {
  readonly inputCostPerToken: number;
  readonly outputCostPerToken: number;
  readonly cacheReadCostPerToken: number | null;
  readonly cacheCreationCostPerToken: number;
  readonly cacheCreation1hCostPerToken: number;
}

interface SpeedRates extends TokenRates {
  readonly fast: TokenRates | null;
  readonly ultrafast: TokenRates | null;
}

interface ContextTier {
  readonly thresholdTokens: number;
  readonly rate: SpeedRates;
}

export interface ModelRate extends SpeedRates {
  readonly contextTiers: readonly ContextTier[];
}

export type RateTable = ReadonlyMap<string, ModelRate>;

type LiteLlmEntry = Readonly<Record<string, unknown>>;

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function readTokenRates(
  entry: LiteLlmEntry,
  suffix: string,
  standard?: TokenRates,
  outputFallback?: number,
): TokenRates | null {
  const input = finiteNumber(entry[`input_cost_per_token${suffix}`]);
  const output = finiteNumber(entry[`output_cost_per_token${suffix}`]) ?? outputFallback ?? null;
  if (input === null || output === null) return null;
  const cacheWriteRate = (
    name: string,
    field: "cacheCreationCostPerToken" | "cacheCreation1hCostPerToken",
    fallback = input,
  ) =>
    finiteNumber(entry[`${name}${suffix}`]) ??
    (standard !== undefined && standard.inputCostPerToken > 0
      ? (standard[field] / standard.inputCostPerToken) * input
      : fallback);
  const cacheReadCostPerToken =
    finiteNumber(entry[`cache_read_input_token_cost${suffix}`]) ??
    (standard !== undefined &&
    standard.cacheReadCostPerToken !== null &&
    standard.inputCostPerToken > 0
      ? (standard.cacheReadCostPerToken / standard.inputCostPerToken) * input
      : null);
  const cacheCreationCostPerToken = cacheWriteRate(
    "cache_creation_input_token_cost",
    "cacheCreationCostPerToken",
  );
  return {
    inputCostPerToken: input,
    outputCostPerToken: output,
    cacheReadCostPerToken,
    cacheCreationCostPerToken,
    cacheCreation1hCostPerToken: cacheWriteRate(
      "cache_creation_input_token_cost_above_1hr",
      "cacheCreation1hCostPerToken",
      cacheCreationCostPerToken,
    ),
  };
}

function scaleTokenRates(rates: TokenRates, multiple: number): TokenRates {
  return {
    inputCostPerToken: rates.inputCostPerToken * multiple,
    outputCostPerToken: rates.outputCostPerToken * multiple,
    cacheReadCostPerToken:
      rates.cacheReadCostPerToken === null ? null : rates.cacheReadCostPerToken * multiple,
    cacheCreationCostPerToken: rates.cacheCreationCostPerToken * multiple,
    cacheCreation1hCostPerToken: rates.cacheCreation1hCostPerToken * multiple,
  };
}

function fastMultiplier(entry: LiteLlmEntry): number | null {
  const specific = entry["provider_specific_entry"];
  if (typeof specific !== "object" || specific === null) return null;
  const fast = finiteNumber((specific as Record<string, unknown>)["fast"]);
  return fast !== null && fast > 0 ? fast : null;
}

function readSpeedRates(entry: LiteLlmEntry, standard: TokenRates, suffix = ""): SpeedRates {
  const multiple = fastMultiplier(entry);
  return {
    ...standard,
    fast:
      multiple === null
        ? readTokenRates(entry, `${suffix}_priority`, standard)
        : scaleTokenRates(standard, multiple),
    ultrafast: readTokenRates(entry, `${suffix}_ultrafast`, standard),
  };
}

const CONTEXT_TIER_INPUT_KEY =
  /^input_cost_per_token_above_(\d{1,7})k_tokens(?:_priority|_ultrafast)?$/;

function readContextTiers(entry: LiteLlmEntry, base: TokenRates): ContextTier[] {
  const thresholds = new Set<string>();
  for (const key of Object.keys(entry)) {
    const match = CONTEXT_TIER_INPUT_KEY.exec(key);
    if (match !== null) thresholds.add(match[1]!);
  }
  return [...thresholds]
    .map((threshold) => {
      const suffix = `_above_${threshold}k_tokens`;
      const standard = readTokenRates(entry, suffix, base, base.outputCostPerToken) ?? base;
      return {
        thresholdTokens: Number(threshold) * 1_000,
        rate: readSpeedRates(entry, standard, suffix),
      };
    })
    .toSorted((a, b) => b.thresholdTokens - a.thresholdTokens);
}

const FIRST_PARTY_PROVIDERS = new Set([
  "anthropic",
  "deepseek",
  "gemini",
  "meta",
  "minimax",
  "mistral",
  "moonshot",
  "openai",
  "xai",
  "zai",
]);

export function parseRateTable(document: unknown): RateTable {
  const table = new Map<string, ModelRate>();
  if (typeof document !== "object" || document === null) return table;

  const aliasTargets = new Map<string, string>();
  for (const [name, raw] of Object.entries(document as Record<string, unknown>)) {
    if (typeof raw !== "object" || raw === null) continue;
    const entry = raw as LiteLlmEntry;
    const key = normalizeRateKey(name);
    if (key.length === 0) continue;
    const standard = readTokenRates(entry, "");
    if (standard === null) {
      const target = entry["alias_of"];
      if (typeof target === "string") aliasTargets.set(key, normalizeRateKey(target));
      continue;
    }
    table.set(key, {
      ...readSpeedRates(entry, standard),
      contextTiers: readContextTiers(entry, standard),
    });
  }
  const resellerNames = addBareNames(table);
  const corrections = correctResellerNames(table, aliasTargets, resellerNames);
  for (const [name, rate] of corrections) table.set(name, rate);

  const aliases = new Map<string, ModelRate>();
  for (const key of aliasTargets.keys()) {
    if (table.has(key)) continue;
    const end = aliasChainEnd(table, aliasTargets, key);
    if (end !== undefined) aliases.set(key, table.get(end)!);
  }
  for (const [key, rate] of aliases) table.set(key, rate);
  addBareNames(table);

  return table;
}

function isFirstParty(key: string): boolean {
  const slash = key.indexOf("/");
  return slash !== -1 && FIRST_PARTY_PROVIDERS.has(key.slice(0, slash));
}

function aliasChainEnd(
  table: RateTable,
  aliasTargets: ReadonlyMap<string, string>,
  key: string,
): string | undefined {
  let next = aliasTargets.get(key);
  for (let hops = 0; next !== undefined && hops <= aliasTargets.size; hops++) {
    if (table.has(next)) return next;
    next = aliasTargets.get(next);
  }
  return undefined;
}

function correctResellerNames(
  table: RateTable,
  aliasTargets: ReadonlyMap<string, string>,
  resellerNames: ReadonlySet<string>,
): Map<string, ModelRate> {
  const makerTargets = new Map<string, Set<string>>();
  for (const key of aliasTargets.keys()) {
    const name = bareModelName(key);
    if (table.has(key) || !isFirstParty(key) || !resellerNames.has(name)) continue;
    const end = aliasChainEnd(table, aliasTargets, key);
    if (end === undefined) continue;
    const held = makerTargets.get(name);
    if (held === undefined) makerTargets.set(name, new Set([end]));
    else held.add(end);
  }

  const reaches = (from: string, to: string, seen: Set<string>): boolean => {
    for (const target of makerTargets.get(from) ?? []) {
      if (target === to) return true;
      if (seen.has(target)) continue;
      seen.add(target);
      if (reaches(target, to, seen)) return true;
    }
    return false;
  };
  const corrections = new Map<string, ModelRate>();
  for (const name of makerTargets.keys()) {
    if (reaches(name, name, new Set())) corrections.set(name, table.get(name)!);
  }

  const correct = (name: string): ModelRate => {
    const targets = makerTargets.get(name);
    const settled = targets === undefined ? table.get(name)! : corrections.get(name);
    if (settled !== undefined) return settled;
    let merged: ModelRate | null | undefined;
    for (const target of targets!) {
      const rate = correct(target);
      merged = merged === undefined ? rate : merged && mergeAliasRate(merged, rate);
    }
    const rate = merged ?? table.get(name)!;
    corrections.set(name, rate);
    return rate;
  };
  for (const name of makerTargets.keys()) correct(name);
  return corrections;
}

function addBareNames(table: Map<string, ModelRate>): Set<string> {
  const aliasCandidates = new Map<string, { rate: ModelRate | null; firstParty: boolean }>();
  for (const [key, rate] of table) {
    const slash = key.indexOf("/");
    const alias = slash === -1 ? bedrockBaseModelName(key) : bareModelName(key);
    if (alias.length === 0 || alias === key || table.has(alias)) continue;
    const firstParty = isFirstParty(key);
    const held = aliasCandidates.get(alias);
    if (held === undefined || (firstParty && !held.firstParty)) {
      aliasCandidates.set(alias, { rate, firstParty });
    } else if (held.rate !== null && firstParty === held.firstParty) {
      aliasCandidates.set(alias, { rate: mergeAliasRate(held.rate, rate), firstParty });
    }
  }
  const resellerNames = new Set<string>();
  for (const [alias, { rate, firstParty }] of aliasCandidates) {
    if (rate === null) continue;
    table.set(alias, rate);
    if (!firstParty) resellerNames.add(alias);
  }
  return resellerNames;
}

function mergeTokenRates(a: TokenRates, b: TokenRates): TokenRates | null {
  if (
    a.inputCostPerToken !== b.inputCostPerToken ||
    a.outputCostPerToken !== b.outputCostPerToken ||
    (a.cacheReadCostPerToken ?? a.inputCostPerToken) !==
      (b.cacheReadCostPerToken ?? b.inputCostPerToken) ||
    a.cacheCreationCostPerToken !== b.cacheCreationCostPerToken ||
    a.cacheCreation1hCostPerToken !== b.cacheCreation1hCostPerToken
  ) {
    return null;
  }
  return {
    inputCostPerToken: a.inputCostPerToken,
    outputCostPerToken: a.outputCostPerToken,
    cacheReadCostPerToken:
      a.cacheReadCostPerToken === null || b.cacheReadCostPerToken === null
        ? null
        : a.cacheReadCostPerToken,
    cacheCreationCostPerToken: a.cacheCreationCostPerToken,
    cacheCreation1hCostPerToken: a.cacheCreation1hCostPerToken,
  };
}

function mergeSpeedRates(a: SpeedRates, b: SpeedRates): SpeedRates | null {
  const base = mergeTokenRates(a, b);
  if (base === null) return null;
  const fast =
    a.fast === null ? b.fast : b.fast === null ? a.fast : mergeTokenRates(a.fast, b.fast);
  if (a.fast !== null && b.fast !== null && fast === null) return null;
  const ultrafast =
    a.ultrafast === null
      ? b.ultrafast
      : b.ultrafast === null
        ? a.ultrafast
        : mergeTokenRates(a.ultrafast, b.ultrafast);
  if (a.ultrafast !== null && b.ultrafast !== null && ultrafast === null) return null;
  return { ...base, fast, ultrafast };
}

function mergeContextTiers(
  a: readonly ContextTier[],
  b: readonly ContextTier[],
): readonly ContextTier[] | null {
  if (a.length === 0) return b;
  if (b.length === 0) return a;
  if (a.length !== b.length) return null;
  const merged: ContextTier[] = [];
  for (const [index, tier] of a.entries()) {
    const other = b[index]!;
    const rate = mergeSpeedRates(tier.rate, other.rate);
    if (tier.thresholdTokens !== other.thresholdTokens || rate === null) return null;
    merged.push({ thresholdTokens: tier.thresholdTokens, rate });
  }
  return merged;
}

function mergeAliasRate(a: ModelRate, b: ModelRate): ModelRate | null {
  const speeds = mergeSpeedRates(a, b);
  const contextTiers = mergeContextTiers(a.contextTiers, b.contextTiers);
  return speeds === null || contextTiers === null ? null : { ...speeds, contextTiers };
}

function promptTokens(totals: Tokens): number {
  return totals.uncachedInputTokens + totals.cachedInputTokens + totals.cacheCreationTokens;
}

function ratesAt(rate: ModelRate, speed: UsageSpeed, totals: Tokens): TokenRates {
  const prompt = promptTokens(totals);
  const tier = rate.contextTiers.find((tier) => prompt > tier.thresholdTokens)?.rate;
  if (speed === "standard") return tier ?? rate;
  return tier?.[speed] ?? rate[speed] ?? tier ?? rate;
}

function normalizeRateKey(model: string): string {
  return model.trim().toLowerCase();
}

function bareModelName(key: string): string {
  const slash = key.lastIndexOf("/");
  return slash === -1 ? key : key.slice(slash + 1);
}

function bedrockBaseModelName(key: string): string {
  return key.startsWith("anthropic.") ? key.slice("anthropic.".length) : key;
}

function stripVariantSuffix(key: string): string {
  const bracket = key.indexOf("[");
  return bracket === -1 ? key : key.slice(0, bracket);
}

const UNPRICEABLE_MODELS = new Set([
  "<synthetic>",
  "synthetic",
  "opus",
  "sonnet",
  "haiku",
  "fable",
]);

const EFFORT = /-(?:extra-low|minimal|low|medium|high|xhigh|max|tiered|thinking)$/u;

const resolvedRates = new WeakMap<RateTable, Map<string, ModelRate | null>>();

export function lookupRate(table: RateTable, model: string): ModelRate | null {
  let resolved = resolvedRates.get(table);
  if (resolved === undefined) {
    resolved = new Map();
    resolvedRates.set(table, resolved);
  }
  let rate = resolved.get(model);
  if (rate === undefined) {
    rate = resolveRate(table, model);
    resolved.set(model, rate);
  }
  return rate;
}

function resolveRate(table: RateTable, model: string): ModelRate | null {
  const key = stripVariantSuffix(normalizeRateKey(model));
  const bareName = bareModelName(key);
  if (bareName.length === 0 || UNPRICEABLE_MODELS.has(bareName)) return null;
  return table.get(key) ?? table.get(key.replace(EFFORT, "")) ?? null;
}

export function priceOf(table: RateTable, record: UsageRecord, isWholeTurn = false): number {
  const { model, rateModel, totals, reportedCostUsd: reported } = record;
  const rate =
    (rateModel === undefined ? null : lookupRate(table, rateModel)) ?? lookupRate(table, model);
  if (reported !== null && reported >= 0) return reported;
  if (rate === null) return 0;
  const rates = isWholeTurn ? rate : ratesAt(rate, record.speed, totals);
  const oneHour = Math.min(record.cacheCreation1hTokens ?? 0, totals.cacheCreationTokens);
  return (
    totals.uncachedInputTokens * rates.inputCostPerToken +
    totals.cachedInputTokens * (rates.cacheReadCostPerToken ?? rates.inputCostPerToken) +
    (totals.cacheCreationTokens - oneHour) * rates.cacheCreationCostPerToken +
    oneHour * rates.cacheCreation1hCostPerToken +
    totals.outputTokens * rates.outputCostPerToken
  );
}
