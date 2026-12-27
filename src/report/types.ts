/** Who made a model, or for other labs' models the tool that ran it. */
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
  /** False for slash commands and for prompts a program sent. */
  readonly typed: boolean;
  readonly family: WrappedFamily;
  readonly model: WrappedModel | null;
}

export interface Turn {
  readonly threadId: string;
  readonly startedAt: number;
  readonly endedAt: number;
}

/** Work one agent handed to another. */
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
