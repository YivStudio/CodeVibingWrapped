export type UsageSpeed = "standard" | "fast" | "ultrafast";

export interface Tokens {
  readonly uncachedInputTokens: number;
  readonly cachedInputTokens: number;
  readonly cacheCreationTokens: number;
  readonly outputTokens: number;
  readonly reasoningTokens: number;
}

export interface UsageRecord {
  readonly timestampMs: number;
  readonly model: string;
  readonly rateModel?: string;
  readonly sessionId: string;
  readonly totals: Tokens;
  readonly cacheCreation1hTokens?: number;
  readonly reportedCostUsd: number | null;
  readonly speed: UsageSpeed;
  readonly dedupeKey: string | null;
}

export const tokenCount = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0;

export function parseTime(value: unknown): number | null {
  const parsed = typeof value === "string" ? Date.parse(value) : Number.NaN;
  return Number.isNaN(parsed) ? null : parsed;
}
