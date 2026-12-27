import * as fs from "node:fs";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { type ConversationUsage, readConversationUsage, resolveUsage } from "./antigravityUsage.ts";
import { makeRunTracker, type SessionPart, type SessionPrompt } from "./session.ts";
import type { UsageRecord } from "./usage.ts";

/** The step an Antigravity conversation stores for what the user sent. */
const USER_STEP = 14;

/** The time in a step's metadata: protobuf field 1, a timestamp of seconds and nanoseconds. */
export function stepTime(metadata: unknown): number | null {
  if (!(metadata instanceof Uint8Array) || metadata[0] !== 0x0a) return null;
  let offset = 1;
  const varint = () => {
    let value = 0;
    for (let scale = 1; offset < metadata.length; scale *= 128) {
      const byte = metadata[offset++]!;
      value += (byte & 127) * scale;
      if (byte < 128) return value;
    }
    return 0;
  };
  const end = varint() + offset;
  let seconds = 0;
  let nanos = 0;
  while (offset < end) {
    const tag = varint();
    if (tag === 0x08) seconds = varint();
    else if (tag === 0x10) nanos = varint();
    else return null;
  }
  return seconds > 0 ? seconds * 1000 + Math.floor(nanos / 1_000_000) : null;
}

function findConversations(root: string): ReadonlyArray<string> {
  const nested = path.join(root, "conversations");
  const directory = fs.existsSync(nested) ? nested : root;
  try {
    return fs
      .readdirSync(directory, { recursive: true, encoding: "utf8" })
      .filter((name) => name.endsWith(".db"))
      .map((name) => path.join(directory, name));
  } catch {
    return [];
  }
}

interface Conversation {
  readonly sessionId: string;
  readonly usage: ConversationUsage;
  readonly steps: ReadonlyArray<{ readonly at: number; readonly isPrompt: boolean }>;
  readonly isAgent: boolean;
}

function readConversation(filePath: string): Conversation | null {
  const db = new DatabaseSync(filePath, { readOnly: true, timeout: 1_000 });
  try {
    const tables = new Set(
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all()
        .map((row) => row["name"]),
    );
    if (!tables.has("steps")) return null;
    const sessionId = path.basename(filePath, ".db");
    const steps = [];
    for (const row of db
      .prepare("SELECT step_type AS type, metadata FROM steps ORDER BY idx")
      .iterate()) {
      const at = stepTime(row["metadata"]);
      if (at !== null) steps.push({ at, isPrompt: row["type"] === USER_STEP });
    }
    return {
      sessionId,
      steps,
      // A conversation with a parent was started by an agent.
      isAgent:
        tables.has("parent_references") &&
        db.prepare("SELECT 1 FROM parent_references LIMIT 1").get() !== undefined,
      usage: readConversationUsage(db, tables, sessionId, fs.statSync(filePath).mtimeMs),
    };
  } finally {
    db.close();
  }
}

function toSession(
  { sessionId, steps, isAgent }: Conversation,
  usage: ReadonlyArray<UsageRecord>,
): SessionPart {
  const runs = makeRunTracker();
  const prompts: SessionPrompt[] = [];
  const answers = usage.toSorted((a, b) => a.timestampMs - b.timestampMs);
  for (const { at, isPrompt } of isAgent ? [] : steps) {
    if (!isPrompt) {
      runs.output(at);
      continue;
    }
    const answer = answers.find((record) => record.timestampMs >= at) ?? answers.at(-1);
    prompts.push({ at, model: answer?.model || null, typed: true });
    runs.prompt(at);
  }
  return {
    source: "antigravity",
    sessionId,
    title: null,
    prompts,
    runs: runs.finish(),
    usage,
    events: [],
  };
}

export function readAntigravity(roots: ReadonlyArray<string>) {
  const conversations: Conversation[] = [];
  let failed = 0;
  for (const file of roots.filter((root) => fs.existsSync(root)).flatMap(findConversations)) {
    try {
      const conversation = readConversation(file);
      if (conversation !== null) conversations.push(conversation);
    } catch {
      failed += 1;
    }
  }
  const usage = resolveUsage(conversations.map((conversation) => conversation.usage));
  return {
    sessions: conversations.map((conversation, index) => toSession(conversation, usage[index]!)),
    failed,
  };
}
