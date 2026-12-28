export type WrappedFamily =
  | "claude"
  | "codex"
  | "gemini"
  | "cursor"
  | "opencode"
  | "kiro"
  | "muse"
  | "pi"
  | "fx"
  | "other";

export interface WrappedModel {
  readonly name: string;
  readonly family: WrappedFamily;
}

export interface Prompt {
  readonly threadId: string;
  readonly sentAt: number;
  readonly fromPhone: boolean;
  readonly typed: boolean;
  readonly byProgram?: boolean | undefined;
  readonly family: WrappedFamily;
  readonly model: WrappedModel | null;
}

export interface Turn {
  readonly threadId: string;
  readonly startedAt: number;
  readonly endedAt: number;
}

export interface Task {
  readonly threadId: string;
  readonly endedAt: number;
  readonly from: WrappedModel | null;
  readonly to: WrappedModel | null;
}

export interface SpendItem {
  readonly threadId: string;
  readonly model: WrappedModel | null;
  readonly usd: number;
}
