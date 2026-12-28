import { parseTime, tokenCount, type Tokens, type UsageRecord } from "./usage.ts";

const CLAUDE_SYNTHETIC_MODEL = "<synthetic>";

export function claudeCostSnapshot(
  record: Record<string, unknown>,
  sessionId: string,
  timestampMs: number,
): UsageRecord[] {
  const start = record["startTime"];
  const models = record["modelUsage"];
  if (
    record["sessionId"] !== sessionId ||
    typeof start !== "number" ||
    !Number.isFinite(start) ||
    !Number.isFinite(timestampMs) ||
    timestampMs < start ||
    new Date(start).getUTCFullYear() !== new Date(timestampMs).getUTCFullYear() ||
    !models ||
    typeof models !== "object"
  )
    return [];
  const records: UsageRecord[] = [];
  for (const [model, value] of Object.entries(models)) {
    if (!value || typeof value !== "object" || model === CLAUDE_SYNTHETIC_MODEL) continue;
    const usage = value as Record<string, unknown>;
    const cost = usage["costUSD"];
    if (typeof cost !== "number" || !Number.isFinite(cost) || cost <= 0) continue;
    records.push({
      sessionId,
      model,
      timestampMs,
      totals: {
        uncachedInputTokens: tokenCount(usage["inputTokens"]),
        cachedInputTokens: tokenCount(usage["cacheReadInputTokens"]),
        cacheCreationTokens: tokenCount(usage["cacheCreationInputTokens"]),
        outputTokens: tokenCount(usage["outputTokens"]),
        reasoningTokens: tokenCount(usage["thinkingTokens"]),
      },
      reportedCostUsd: cost,
      speed: "standard",
      dedupeKey: `claude-cost:${start}:${model}`,
    });
  }
  return records;
}

function cacheCreation1h(usage: Record<string, unknown>): { cacheCreation1hTokens?: number } {
  const split = usage["cache_creation"];
  if (typeof split !== "object" || split === null) return {};
  const tokens = tokenCount((split as Record<string, unknown>)["ephemeral_1h_input_tokens"]);
  return tokens > 0 ? { cacheCreation1hTokens: tokens } : {};
}

function tokenTotals(usage: Record<string, unknown>): Tokens {
  const outputTokens = tokenCount(usage["output_tokens"]);
  const details = usage["output_tokens_details"];
  const thinking =
    typeof details === "object" && details !== null
      ? tokenCount((details as Record<string, unknown>)["thinking_tokens"])
      : 0;
  return {
    uncachedInputTokens: tokenCount(usage["input_tokens"]),
    cachedInputTokens: tokenCount(usage["cache_read_input_tokens"]),
    cacheCreationTokens: tokenCount(usage["cache_creation_input_tokens"]),
    outputTokens,
    reasoningTokens: Math.min(outputTokens, thinking),
  };
}

const isIteration =
  (type: string) =>
  (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" &&
    value !== null &&
    (value as Record<string, unknown>)["type"] === type;

function executorUsage(usage: Record<string, unknown>, iterations: readonly unknown[]) {
  const parts = [usage];
  if (Object.values(tokenTotals(usage)).every((tokens) => tokens === 0)) {
    parts.push(...iterations.filter(isIteration("message")));
  }
  const totals = parts.map(tokenTotals);
  const sum = (key: keyof Tokens) => totals.reduce((total, part) => total + part[key], 0);
  const oneHour = parts.reduce(
    (total, part) => total + (cacheCreation1h(part).cacheCreation1hTokens ?? 0),
    0,
  );
  return {
    totals: {
      uncachedInputTokens: sum("uncachedInputTokens"),
      cachedInputTokens: sum("cachedInputTokens"),
      cacheCreationTokens: sum("cacheCreationTokens"),
      outputTokens: sum("outputTokens"),
      reasoningTokens: sum("reasoningTokens"),
    },
    ...(oneHour > 0 ? { cacheCreation1hTokens: oneHour } : {}),
  };
}

export function parseClaudeUsage(parsed: unknown): readonly UsageRecord[] {
  if (typeof parsed !== "object" || parsed === null) return [];

  const record = parsed as Record<string, unknown>;
  if (record["type"] !== "assistant") return [];

  const message = record["message"];
  if (typeof message !== "object" || message === null) return [];
  const messageRecord = message as Record<string, unknown>;

  const usage = messageRecord["usage"];
  if (typeof usage !== "object" || usage === null) return [];
  const usageRecord = usage as Record<string, unknown>;

  const timestampMs = parseTime(record["timestamp"]);
  if (timestampMs === null) return [];

  const model = typeof messageRecord["model"] === "string" ? messageRecord["model"] : "";
  if (model.length === 0 || model === CLAUDE_SYNTHETIC_MODEL) return [];

  const messageId = typeof messageRecord["id"] === "string" ? messageRecord["id"] : null;
  const requestId = typeof record["requestId"] === "string" ? record["requestId"] : null;
  const dedupeKey =
    messageId === null && requestId === null ? null : `${messageId ?? ""}:${requestId ?? ""}`;

  const cost = record["costUSD"];

  const iterations: readonly unknown[] = Array.isArray(usageRecord["iterations"])
    ? usageRecord["iterations"]
    : [];
  const executor: UsageRecord = {
    timestampMs,
    model,
    sessionId: typeof record["sessionId"] === "string" ? record["sessionId"] : "",
    ...executorUsage(usageRecord, iterations),
    reportedCostUsd: typeof cost === "number" && Number.isFinite(cost) ? cost : null,
    speed: usageRecord["speed"] === "fast" ? "fast" : "standard",
    dedupeKey,
  };

  const records = [executor];
  for (const [index, advisor] of iterations.entries()) {
    if (!isIteration("advisor_message")(advisor)) continue;

    const advisorModel = typeof advisor["model"] === "string" ? advisor["model"] : "";
    if (advisorModel.length === 0 || advisorModel === CLAUDE_SYNTHETIC_MODEL) continue;

    records.push({
      timestampMs,
      model: advisorModel,
      sessionId: executor.sessionId,
      totals: tokenTotals(advisor),
      ...cacheCreation1h(advisor),
      reportedCostUsd: null,
      speed: executor.speed,
      dedupeKey: dedupeKey === null ? null : `${dedupeKey}:advisor:${index}`,
    });
  }
  return records;
}
