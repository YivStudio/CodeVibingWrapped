import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as zlib from "node:zlib";

import type { AgentEvent } from "../report/extras.ts";
import {
  agrees,
  languageOf,
  lineCount,
  patchLines,
  programOf,
  shippedBy,
  toolKind,
} from "./actions.ts";
import { parseClaudeUsage } from "./claudeUsage.ts";
import { initialCodexScanState, parseCodexUsage } from "./codexUsage.ts";
import {
  makeRunTracker,
  phraseOf,
  projectOf,
  type SessionPart,
  type SessionPrompt,
  withoutReminders,
} from "./session.ts";
import type { UsageRecord } from "./usage.ts";

const NEWLINE = 10;
const HOME = os.homedir();

/** Calls `onLine` for every line without holding more than one of them in memory. */
export async function forEachLine(filePath: string, onLine: (line: Buffer) => void) {
  const file = fs.createReadStream(filePath, { highWaterMark: 1024 * 1024 });
  const stream = filePath.endsWith(".zst") ? file.pipe(zlib.createZstdDecompress()) : file;
  file.on("error", (error) => stream.destroy(error));
  let rest: Buffer[] = [];
  for await (const chunk of stream as AsyncIterable<Buffer>) {
    let from = 0;
    for (let end = chunk.indexOf(NEWLINE); end >= 0; end = chunk.indexOf(NEWLINE, from)) {
      const piece = chunk.subarray(from, end);
      onLine(rest.length === 0 ? piece : Buffer.concat([...rest, piece]));
      rest = [];
      from = end + 1;
    }
    if (from < chunk.length) rest.push(chunk.subarray(from));
  }
  if (rest.length > 0) onLine(Buffer.concat(rest));
}

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const objects = (value: unknown): ReadonlyArray<Json> =>
  Array.isArray(value) ? value.filter(isObject) : [];
const parse = (line: Buffer): Json | null => {
  try {
    const value: unknown = JSON.parse(line.toString("utf8"));
    return isObject(value) ? value : null;
  } catch {
    return null;
  }
};
const string = (value: unknown) => (typeof value === "string" ? value : null);
const timeOf = (record: Json) => Date.parse(string(record["timestamp"]) ?? "");

const textOf = (content: unknown): string =>
  typeof content === "string"
    ? content
    : objects(content)
        .filter(({ type }) => type === "text" || type === "input_text" || type === "output_text")
        .map(({ text }) => string(text) ?? "")
        .join("\n");
const hasImage = (content: unknown) =>
  objects(content).some(({ type }) => String(type).includes("image"));

/** What Claude Code writes as a user turn although nobody sent it. */
const CLAUDE_NOT_SENT =
  /^(?:<(?:local-command-stdout|local-command-stderr|local-command-caveat|bash-stdout|bash-stderr|task-notification)\b|\[Request interrupted by user)/;

function claudePrompt(record: Json): { readonly typed: boolean; readonly text: string } | null {
  if (record["isMeta"] || record["isSidechain"] || record["isCompactSummary"]) return null;
  if (record["promptSource"] === "system") return null;
  let content: unknown;
  if (record["type"] === "attachment") {
    const attachment = record["attachment"];
    if (!isObject(attachment) || attachment["type"] !== "queued_command") return null;
    if (attachment["commandMode"] !== "prompt" || attachment["isMeta"]) return null;
    content = attachment["prompt"];
  } else {
    if (record["type"] !== "user") return null;
    const message = record["message"];
    content = isObject(message) ? message["content"] : undefined;
  }
  const text = withoutReminders(textOf(content));
  if (text.length === 0) return hasImage(content) ? { typed: true, text } : null;
  if (CLAUDE_NOT_SENT.test(text)) return null;
  // `claude -p` and the SDKs run for scripts as well as for people.
  const byProgram = string(record["entrypoint"])?.startsWith("sdk-") === true;
  return { typed: !byProgram && !/^(?:\/|<command-(?:name|message)>)/.test(text), text };
}

function claudeEvents(record: Json, at: number, pending: Map<string, ReadonlyArray<AgentEvent>>) {
  const events: AgentEvent[] = [];
  const message = record["message"];
  for (const block of objects(isObject(message) ? message["content"] : undefined)) {
    if (block["type"] === "text" && agrees(string(block["text"]) ?? "")) {
      events.push({ id: `${String(record["uuid"])}:agreed`, at, agreed: true });
    }
    const id = string(block["id"]);
    const name = string(block["name"]);
    if (block["type"] !== "tool_use" || id === null || name === null) continue;
    const input = isObject(block["input"]) ? block["input"] : {};
    const tool = toolKind(name);
    const command = tool === "shell" ? string(input["command"]) : null;
    const program = command === null ? undefined : programOf(command);
    events.push({ id, at, tool, ...(program === undefined ? {} : { program }) });
    // A commit only counts once its command has succeeded.
    const shipped = command === null ? [] : shippedBy(command);
    if (/pull_request_create|create_pull_request/u.test(name)) shipped.push("pullRequest");
    if (shipped.length > 0) {
      pending.set(
        id,
        shipped.map((kind) => ({ id: `${id}:${kind}`, at, shipped: kind })),
      );
    }
  }
  return events;
}

function claudeResults(record: Json, at: number, pending: Map<string, ReadonlyArray<AgentEvent>>) {
  const events: AgentEvent[] = [];
  const message = record["message"];
  const results = objects(isObject(message) ? message["content"] : undefined).filter(
    ({ type }) => type === "tool_result",
  );
  for (const result of results) {
    const id = string(result["tool_use_id"]);
    if (id === null) continue;
    if (result["is_error"] !== true) events.push(...(pending.get(id) ?? []));
    pending.delete(id);
    const change = record["toolUseResult"];
    const filePath = isObject(change) ? string(change["filePath"]) : null;
    if (!isObject(change) || filePath === null || !Array.isArray(change["structuredPatch"])) {
      continue;
    }
    const patch = objects(change["structuredPatch"])
      .flatMap(({ lines }) => (Array.isArray(lines) ? lines.map(String) : []))
      .join("\n");
    const { added, removed } =
      change["type"] === "create"
        ? { added: lineCount(string(change["content"]) ?? ""), removed: 0 }
        : patchLines(patch);
    events.push({
      id: `${id}:change`,
      at,
      change: { language: languageOf(filePath), added, removed },
    });
  }
  return events;
}

export async function readClaudeTranscript(filePath: string): Promise<SessionPart | null> {
  // A subagent's file is in a folder named after the session that started it.
  const parts = filePath.split(path.sep);
  const subagents = parts.lastIndexOf("subagents");
  const isSubagent = subagents > 0;
  const sessionId = isSubagent ? parts[subagents - 1]! : path.basename(filePath, ".jsonl");
  const usage = new Map<string, UsageRecord>();
  const events: AgentEvent[] = [];
  const pending = new Map<string, ReadonlyArray<AgentEvent>>();
  const prompts: Array<{ -readonly [K in keyof SessionPrompt]: SessionPrompt[K] }> = [];
  const seen = new Set<string>();
  const runs = makeRunTracker();
  let title: string | null = null;
  let model: string | null = null;
  let unnamed: Array<{ model: string | null }> = [];
  let count = 0;

  await forEachLine(filePath, (line) => {
    if (line.includes('"type":"assistant"') && line.includes('"usage"')) {
      const record = parse(line);
      if (record === null) return;
      for (const entry of parseClaudeUsage(record)) {
        const key = entry.dedupeKey ?? `${sessionId}:${(count += 1)}`;
        const known = usage.get(key);
        // Claude repeats a message for each of its blocks, and the last one has the final counts.
        if (!known || entry.totals.outputTokens >= known.totals.outputTokens) {
          usage.set(key, { ...entry, dedupeKey: key, sessionId });
        }
        if (isSubagent || entry.dedupeKey?.includes(":advisor:")) continue;
        runs.output(entry.timestampMs);
        model = entry.model;
        for (const prompt of unnamed) prompt.model = model;
        unnamed = [];
      }
      events.push(...claudeEvents(record, timeOf(record), pending));
      return;
    }
    if (line.includes('"tool_use_id"')) {
      if (pending.size === 0 && !line.includes('"structuredPatch"')) return;
      const record = parse(line);
      if (record !== null) events.push(...claudeResults(record, timeOf(record), pending));
      return;
    }
    if (isSubagent) return;
    if (line.includes('"customTitle"') || line.includes('"aiTitle"')) {
      const record = parse(line);
      title = string(record?.["customTitle"]) ?? string(record?.["aiTitle"]) ?? title;
      return;
    }
    if (!line.includes('"type":"user"') && !line.includes('"queued_command"')) return;
    const record = parse(line);
    if (record === null) return;
    const at = timeOf(record);
    const id = string(record["uuid"]) ?? String(at);
    if (Number.isNaN(at) || seen.has(id)) return;
    seen.add(id);
    const message = record["message"];
    if (
      isObject(message) &&
      textOf(message["content"]).startsWith("[Request interrupted by user")
    ) {
      events.push({ id: `${id}:stopped`, at, stopped: true });
      return;
    }
    const prompt = claudePrompt(record);
    if (prompt === null) return;
    const entry = {
      at,
      model,
      typed: prompt.typed,
      phrase: prompt.typed ? phraseOf(prompt.text) : undefined,
      project: projectOf(string(record["cwd"]), HOME),
    };
    prompts.push(entry);
    unnamed.push(entry);
    runs.prompt(at);
  });
  return {
    source: "claudeAgent",
    sessionId,
    title,
    prompts,
    runs: runs.finish(),
    usage: Array.from(usage.values()),
    events,
  };
}

const CODEX_ROLLOUT_ID =
  /-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:_[0-9a-f-]{36})?\.jsonl(?:\.zst)?$/i;

/** Setup text and results that Codex records as if the user had written them. */
const CODEX_NOT_SENT =
  /^\s*(?:<(?:recommended_plugins|environment_context|user_instructions|INSTRUCTIONS|permissions|turn_aborted|subagent_notification|skill|user_shell_command|user_action)\b|# AGENTS\.md instructions\b)/;

const CODEX_MARKERS = [
  '"session_meta"',
  '"turn_context"',
  '"token_count"',
  '"token_usage_record"',
  '"thread_settings_applied"',
  '"user_message"',
  '"role":"user"',
  '"role":"assistant"',
  '"item_completed"',
  '"function_call"',
  '"custom_tool_call"',
  '"turn_aborted"',
];

const shellEvents = (id: string, at: number, command: string, ok: boolean): AgentEvent[] => {
  const program = programOf(command);
  return [
    { id, at, tool: "shell", ...(program === undefined ? {} : { program }) },
    ...(ok ? shippedBy(command).map((shipped) => ({ id: `${id}:${shipped}`, at, shipped })) : []),
  ];
};

/** Newer versions of Codex write one item for everything the agent finished. */
function codexItem(item: Json, at: number): AgentEvent[] {
  const id = string(item["id"]);
  if (id === null) return [];
  switch (item["type"]) {
    case "CommandExecution": {
      const parsed = string(objects(item["parsed_cmd"])[0]?.["cmd"]);
      const command = item["command"];
      const text =
        parsed ?? (Array.isArray(command) ? String(command.at(-1)) : (string(command) ?? ""));
      return shellEvents(id, at, text, item["exit_code"] === 0);
    }
    case "FileChange": {
      const changes = isObject(item["changes"]) ? Object.entries(item["changes"]) : [];
      return [
        { id, at, tool: "edit" },
        ...changes.flatMap(([filePath, change]): AgentEvent[] => {
          if (!isObject(change) || item["status"] !== "completed") return [];
          const lines =
            change["type"] === "add"
              ? { added: lineCount(string(change["content"]) ?? ""), removed: 0 }
              : patchLines(string(change["unified_diff"]) ?? "");
          return [
            { id: `${id}:${filePath}`, at, change: { language: languageOf(filePath), ...lines } },
          ];
        }),
      ];
    }
    case "McpToolCall":
      return [{ id, at, tool: toolKind(`${String(item["server"])}__${String(item["tool"])}`) }];
    case "Extension":
      return [{ id, at, tool: toolKind(String(item["kind"])) }];
    case "ImageView":
      return [{ id, at, tool: "read" }];
    default:
      return [];
  }
}

/** Older versions only have the call itself. */
function codexCall(call: Json, at: number): AgentEvent[] {
  const id = string(call["call_id"]) ?? string(call["id"]);
  const name = string(call["name"]);
  if (id === null || name === null) return [];
  const raw = string(call["arguments"]) ?? string(call["input"]) ?? "";
  if (name === "apply_patch" || raw.includes("*** Begin Patch")) {
    const files = raw.split(/^\*\*\* (?:Add|Update|Delete) File: /mu).slice(1);
    return [
      { id, at, tool: "edit" },
      ...files.map(
        (file, index): AgentEvent => ({
          id: `${id}:${index}`,
          at,
          change: { language: languageOf(file.split("\n", 1)[0]!.trim()), ...patchLines(file) },
        }),
      ),
    ];
  }
  const tool = toolKind(name);
  if (tool !== "shell") return [{ id, at, tool }];
  let command = raw;
  try {
    const input = JSON.parse(raw) as Json;
    const given = input["command"] ?? input["cmd"];
    command = Array.isArray(given) ? String(given.at(-1)) : String(given ?? raw);
  } catch {
    // Some versions pass the command as plain text.
  }
  return shellEvents(id, at, command, true);
}

export async function readCodexTranscript(filePath: string): Promise<SessionPart | null> {
  const state = initialCodexScanState();
  const usage: UsageRecord[] = [];
  const events: SessionPrompt[] = [];
  const items: SessionPrompt[] = [];
  const done: AgentEvent[] = [];
  const calls: AgentEvent[] = [];
  const said: AgentEvent[] = [];
  const runs = makeRunTracker();
  let isAgent = false;
  let byProgram = false;
  let isFork = false;
  let metaAt = 0;
  let folder: string | null = null;

  await forEachLine(filePath, (line) => {
    if (!CODEX_MARKERS.some((marker) => line.includes(marker))) return;
    const record = parse(line);
    const payload = record?.["payload"];
    if (!record || !isObject(payload)) return;
    const at = timeOf(record);
    if (record["type"] === "session_meta" && metaAt === 0) {
      metaAt = at;
      isAgent = isObject(payload["source"]);
      isFork = typeof payload["forked_from_id"] === "string";
      byProgram = payload["source"] === "exec" || payload["originator"] === "codex_exec";
    }
    folder = string(payload["cwd"]) ?? folder;
    usage.push(...parseCodexUsage(record, state));
    if (Number.isNaN(at)) return;
    // A fork starts with a copy of its parent's history, written in one go.
    if (isFork && at - metaAt < 2_000) return;
    const { type } = payload;
    if (type === "item_completed" && isObject(payload["item"])) {
      done.push(...codexItem(payload["item"], at));
    } else if (type === "function_call" || type === "custom_tool_call") {
      calls.push(...codexCall(payload, at));
    } else if (type === "turn_aborted") {
      said.push({ id: `${state.sessionId}:${at}:stopped`, at, stopped: true });
    } else if (payload["role"] === "assistant" && agrees(textOf(payload["content"]))) {
      said.push({ id: `${state.sessionId}:${at}:agreed`, at, agreed: true });
    }
    const isEvent = record["type"] === "event_msg" && type === "user_message";
    if (isEvent || payload["role"] === "user") {
      const message = isEvent ? (string(payload["message"]) ?? "") : textOf(payload["content"]);
      if (CODEX_NOT_SENT.test(message)) return;
      if (message.trim().length === 0 && !hasImage(payload["content"])) return;
      const typed = !byProgram && !message.trimStart().startsWith("/");
      (isEvent ? events : items).push({
        at,
        model: state.model || null,
        typed,
        phrase: typed ? phraseOf(message.trim()) : undefined,
        project: projectOf(folder, HOME),
      });
      runs.prompt(at);
      return;
    }
    if (record["type"] !== "session_meta" && record["type"] !== "turn_context") runs.output(at);
  });
  const sessionId = state.sessionId || CODEX_ROLLOUT_ID.exec(filePath)?.[1];
  if (!sessionId) return null;
  return {
    source: "codex",
    sessionId,
    title: null,
    // Older versions write each prompt twice, as an event and as an item.
    prompts: isAgent ? [] : events.length > 0 ? events : items,
    runs: isAgent ? [] : runs.finish(),
    usage,
    events: [...(done.length > 0 ? done : calls), ...said],
  };
}
