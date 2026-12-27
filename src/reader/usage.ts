export type UsageSpeed = "standard" | "fast" | "ultrafast";

export interface Tokens {
  readonly uncachedInputTokens: number;
  readonly cachedInputTokens: number;
  readonly cacheCreationTokens: number;
  readonly outputTokens: number;
  /** A part of `outputTokens`. */
  readonly reasoningTokens: number;
}

/** One request to a model, as a tool wrote it down. */
export interface UsageRecord {
  readonly timestampMs: number;
  readonly model: string;
  /** The name a price list has for `model`, when it differs. */
  readonly rateModel?: string;
  readonly sessionId: string;
  readonly totals: Tokens;
  /** The part of `cacheCreationTokens` written to last an hour. */
  readonly cacheCreation1hTokens?: number;
  readonly reportedCostUsd: number | null;
  readonly speed: UsageSpeed;
  /** The same in every copy of the request on disk. */
  readonly dedupeKey: string | null;
}

export const tokenCount = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0;

export function parseTime(value: unknown): number | null {
  const parsed = typeof value === "string" ? Date.parse(value) : Number.NaN;
  return Number.isNaN(parsed) ? null : parsed;
}
