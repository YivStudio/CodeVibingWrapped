import * as fs from "node:fs";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";

import type { AgentEvent, ToolKind } from "../report/extras.ts";
import { familyOf, modelOf } from "../report/models.ts";
import { YEAR_FROM, YEAR_UNTIL } from "../report/report.ts";
import type { Prompt, SpendItem, Task, Turn } from "../report/types.ts";
import { languageOf, patchLines, programOf, shippedBy, toolKind } from "./actions.ts";
import { antigravityRateModel } from "./antigravityUsage.ts";
import { priceOf, type RateTable } from "./pricing.ts";
import {
  makeRunTracker,
  personText,
  phraseOf,
  type SessionPart,
  type SessionPrompt,
} from "./session.ts";
import type { Tokens } from "./usage.ts";

export interface T3Session {
  readonly threadId: string;
  readonly ownFrom: number | null;
}

export interface T3Spend extends SpendItem {
  readonly driver: string;
  readonly at: number;
  readonly totals: Tokens;
}

export interface T3Data {
  readonly prompts: ReadonlyArray<
    Prompt & { readonly phrase: string | undefined; readonly project: string | undefined }
  >;
  readonly settled: ReadonlyArray<{ readonly threadId: string }>;
  readonly turns: ReadonlyArray<Turn>;
  readonly tasks: ReadonlyArray<Task>;
  readonly spend: ReadonlyArray<T3Spend>;
  readonly events: ReadonlyArray<AgentEvent>;
  readonly threads: ReadonlyMap<string, T3Session>;
  readonly imported: ReadonlyArray<SessionPart>;
  readonly titles: Readonly<Record<string, string>>;
}

export const NO_T3: T3Data = {
  prompts: [],
  settled: [],
  turns: [],
  tasks: [],
  spend: [],
  events: [],
  threads: new Map(),
  imported: [],
  titles: {},
};

const isImport = (threadId: string) => /^(?:thread:)?import:/u.test(threadId);
const IMPORTED = (column: string) =>
  `(${column} LIKE 'import:%' OR ${column} LIKE 'thread:import:%')`;

const ITEM_TOOLS: Readonly<Record<string, ToolKind>> = {
  command_execution: "shell",
  file_change: "edit",
  file_search: "search",
  web_search: "web",
  subagent: "agents",
  dynamic_tool: "other",
};

export function readT3(home: string, rates: RateTable): T3Data {
  const file = path.join(home, "userdata", "statev2.sqlite");
  if (!fs.existsSync(file)) return NO_T3;
  const db = new DatabaseSync(file, { readOnly: true, timeout: 5_000 });
  const from = new Date(YEAR_FROM).toISOString();
  const until = new Date(YEAR_UNTIL).toISOString();
  const rows = <A>(query: string, ...values: ReadonlyArray<string>) =>
    db.prepare(query).all(...values) as unknown as ReadonlyArray<A>;
  try {
    db.exec("BEGIN");
    const firstRuns = new Map(
      rows<{ threadId: string; at: string }>(
        `SELECT thread_id AS "threadId", MIN(requested_at) AS "at"
         FROM orchestration_v2_projection_runs GROUP BY thread_id`,
      ).map(({ threadId, at }) => [threadId, Date.parse(at)]),
    );
    const threads = new Map<string, T3Session>();
    for (const { sessionId, threadId } of rows<{ sessionId: string; threadId: string }>(
      `SELECT json_extract(payload_json, '$.nativeThreadRef.nativeId') AS "sessionId",
              thread_id AS "threadId"
       FROM orchestration_v2_projection_provider_threads
       UNION
       SELECT json_extract(payload_json, '$.nativeConversationHeadRef.nativeId'), thread_id
       FROM orchestration_v2_projection_provider_threads
       UNION
       SELECT json_extract(payload_json, '$.nativeThreadId'), thread_id
       FROM orchestration_v2_projection_run_attempts`,
    )) {
      if (!sessionId || !threadId) continue;
      const ownFrom = isImport(threadId) ? (firstRuns.get(threadId) ?? null) : 0;
      threads.set(sessionId, { threadId, ownFrom });
    }

    const titles: Record<string, string> = {};
    const projects = new Map<string, string>();
    for (const { id, title, project } of rows<{ id: string; title: string; project: string }>(
      `SELECT thread.thread_id AS "id", json_extract(thread.payload_json, '$.title') AS "title",
              project.title AS "project"
       FROM orchestration_v2_projection_threads AS thread
       LEFT JOIN projection_projects AS project
         ON project.project_id = json_extract(thread.payload_json, '$.projectId')
           AND project.title <> 'No project'`,
    )) {
      if (title) titles[id] = title;
      if (project) projects.set(id, project);
    }

    const messages = rows<{
      messageId: string;
      threadId: string;
      at: string;
      source: string | null;
      text: string | null;
      runId: string | null;
      driver: string | null;
      model: string | null;
    }>(
      `SELECT message.message_id AS "messageId", message.thread_id AS "threadId",
              message.created_at AS "at",
              json_extract(message.payload_json, '$.creationSource') AS "source",
              json_extract(message.payload_json, '$.text') AS "text",
              run.run_id AS "runId",
              COALESCE(run.provider, thread.default_provider) AS "driver",
              json_extract(COALESCE(run.payload_json, thread.payload_json),
                '$.modelSelection.model') AS "model"
       FROM orchestration_v2_projection_messages AS message
       JOIN orchestration_v2_projection_threads AS thread ON thread.thread_id = message.thread_id
       LEFT JOIN orchestration_v2_projection_runs AS run ON run.run_id = message.run_id
       WHERE message.role = 'user' AND message.created_at >= ? AND message.created_at < ?
         AND json_extract(message.payload_json, '$.createdBy') = 'user'
         AND json_extract(message.payload_json, '$.scheduledTaskId') IS NULL
         AND NOT (run.run_id IS NULL AND ${IMPORTED("message.thread_id")})
       ORDER BY message.created_at`,
      from,
      until,
    );
    const prompts = messages.map(
      ({ messageId, threadId, at, source, text, runId, driver, model }) => {
        const tool = driver ?? "";
        const sent = (text ?? "").trim();
        const isAnswer = messageId.startsWith("async-answer:");
        const byProgram = source === "server" && runId !== null && !isAnswer;
        const typed = !sent.startsWith("/") && !isAnswer && !byProgram;
        const named = modelOf(tool, model);
        return {
          threadId,
          sentAt: Date.parse(at),
          fromPhone: source === "mobile",
          typed,
          byProgram,
          model: runId === null ? null : named,
          family: named?.family ?? familyOf(tool, model ?? ""),
          phrase: typed ? phraseOf(sent) : undefined,
          project: projects.get(threadId),
        };
      },
    );

    const settled = rows<{ threadId: string }>(
      `SELECT thread_id AS "threadId" FROM orchestration_v2_projection_threads
       WHERE json_extract(payload_json, '$.settledAt') >= ?
         AND json_extract(payload_json, '$.settledAt') < ?`,
      from,
      until,
    );

    const turns: Turn[] = [];
    const spend: T3Spend[] = [];
    for (const row of rows<{
      threadId: string;
      startedAt: string | null;
      endedAt: string;
      status: string | null;
      model: string | null;
      driver: string | null;
      local: number | null;
      input: number | null;
      cached: number | null;
      created: number | null;
      output: number | null;
      otherInput: number | null;
      otherOutput: number | null;
    }>(
      `SELECT turn.thread_id AS "threadId", turn.started_at AS "startedAt",
              turn.completed_at AS "endedAt",
              json_extract(turn.payload_json, '$.turnTokenUsage.usageStatus') AS "status",
              COALESCE(json_extract(turn.payload_json, '$.turnTokenUsage.models[0]'),
                json_extract(turn.payload_json, '$.model'),
                json_extract(thread.payload_json, '$.modelSelection.model')) AS "model",
              COALESCE(ran.driver, ran.provider, thread.default_provider) AS "driver",
              json_extract(turn.payload_json, '$.turnTokenUsage.localCommand') AS "local",
              json_extract(turn.payload_json, '$.turnTokenUsage.inputTokens') AS "input",
              json_extract(turn.payload_json, '$.turnTokenUsage.cachedInputTokens') AS "cached",
              json_extract(turn.payload_json, '$.turnTokenUsage.cacheCreationTokens') AS "created",
              json_extract(turn.payload_json, '$.turnTokenUsage.outputTokens') AS "output",
              json_extract(turn.payload_json, '$.turnTokenUsage.otherUsage.inputTokens')
                AS "otherInput",
              json_extract(turn.payload_json, '$.turnTokenUsage.otherUsage.outputTokens')
                AS "otherOutput"
       FROM orchestration_v2_projection_provider_turns AS turn
       JOIN orchestration_v2_projection_threads AS thread ON thread.thread_id = turn.thread_id
       LEFT JOIN orchestration_v2_projection_provider_threads AS ran
         ON ran.provider_thread_id = turn.provider_thread_id
       WHERE thread.deleted_at IS NULL AND turn.completed_at >= ? AND turn.completed_at < ?`,
      from,
      until,
    )) {
      const { threadId } = row;
      const endedAt = Date.parse(row.endedAt);
      if (row.startedAt !== null) {
        turns.push({ threadId, startedAt: Date.parse(row.startedAt), endedAt });
      }
      if (row.status !== "complete" || row.local === 1 || row.model === null) continue;
      const input = Math.max(0, row.input ?? 0);
      const cached = Math.min(input, Math.max(0, row.cached ?? 0));
      const created = Math.min(input - cached, Math.max(0, row.created ?? 0));
      const others = Math.max(0, row.otherInput ?? 0);
      const totals: Tokens = {
        uncachedInputTokens: input - cached - created,
        cachedInputTokens: cached + others,
        cacheCreationTokens: created,
        outputTokens: Math.max(0, row.output ?? 0) + Math.max(0, row.otherOutput ?? 0),
        reasoningTokens: 0,
      };
      const driver = row.driver ?? "";
      const usd = priceOf(
        rates,
        {
          timestampMs: endedAt,
          model: row.model,
          ...(driver === "antigravity" ? { rateModel: antigravityRateModel(row.model) } : {}),
          sessionId: threadId,
          totals,
          reportedCostUsd: null,
          speed: "standard",
          dedupeKey: null,
        },
        true,
      );
      spend.push({
        threadId,
        model: modelOf(driver, row.model),
        driver,
        usd,
        at: endedAt,
        totals,
      });
    }

    const tasks = rows<{
      threadId: string;
      at: string;
      fromDriver: string | null;
      fromModel: string | null;
      toDriver: string | null;
      toModel: string | null;
    }>(
      `SELECT task.thread_id AS "threadId", task.completed_at AS "at", run.provider AS "fromDriver",
              json_extract(run.payload_json, '$.modelSelection.model') AS "fromModel",
              task.driver AS "toDriver", json_extract(task.payload_json, '$.model') AS "toModel"
       FROM orchestration_v2_projection_subagents AS task
       LEFT JOIN orchestration_v2_projection_runs AS run ON run.run_id = task.run_id
       WHERE task.origin = 'app_owned' AND task.completed_at >= ? AND task.completed_at < ?`,
      from,
      until,
    ).map((row) => ({
      threadId: row.threadId,
      endedAt: Date.parse(row.at),
      from: modelOf(row.fromDriver ?? "", row.fromModel),
      to: modelOf(row.toDriver ?? "", row.toModel),
    }));

    const events = rows<{
      id: string;
      type: string;
      at: string;
      command: string | null;
      exitCode: number | null;
      status: string | null;
      name: string | null;
      added: number | null;
      removed: number | null;
      diff: string | null;
    }>(
      `SELECT item.turn_item_id AS "id", item.type AS "type", item.updated_at AS "at",
              CASE item.type WHEN 'command_execution' THEN json_extract(item.payload_json, '$.input')
                END AS "command",
              CASE item.type WHEN 'command_execution'
                THEN json_extract(item.payload_json, '$.exitCode') END AS "exitCode",
              json_extract(item.payload_json, '$.status') AS "status",
              COALESCE(json_extract(item.payload_json, '$.toolName'),
                json_extract(item.payload_json, '$.fileName')) AS "name",
              json_extract(item.payload_json, '$.additions') AS "added",
              json_extract(item.payload_json, '$.deletions') AS "removed",
              CASE WHEN json_extract(item.payload_json, '$.additions') IS NULL
                THEN json_extract(item.payload_json, '$.diffStr') END AS "diff"
       FROM orchestration_v2_projection_turn_items AS item
       LEFT JOIN orchestration_v2_projection_provider_threads AS ran
         ON ran.provider_thread_id = item.provider_thread_id
       WHERE COALESCE(ran.driver, json_extract(item.payload_json, '$.nativeItemRef.driver'))
           NOT IN ('claudeAgent', 'codex')
         AND item.turn_item_id NOT LIKE '%:workspace-preparation%'
         AND item.type IN ('command_execution', 'file_change', 'file_search', 'web_search',
           'dynamic_tool', 'subagent', 'run_interrupt_request')
         AND item.updated_at >= ? AND item.updated_at < ?`,
      from,
      until,
    ).flatMap(({ id, type, at, name, added, removed, ...item }): AgentEvent[] => {
      const time = Date.parse(at);
      if (type === "run_interrupt_request") return [{ id, at: time, stopped: true }];
      const { command, exitCode, status, diff } = item;
      const isDone =
        (status === "completed" || (status === null && exitCode === 0)) && (exitCode ?? 0) === 0;
      const shipped = command === null || !isDone ? [] : shippedBy(command);
      const lines =
        added !== null
          ? { added, removed: removed ?? 0 }
          : diff !== null
            ? patchLines(diff)
            : undefined;
      return [
        {
          id,
          at: time,
          tool: type === "dynamic_tool" ? toolKind(name ?? "") : ITEM_TOOLS[type],
          program: command === null ? undefined : programOf(command),
          ...(type === "file_change" && name !== null && isDone && lines !== undefined
            ? { change: { language: languageOf(name), ...lines } }
            : {}),
        },
        ...shipped.map((kind) => ({ id: `${id}:${kind}`, at: time, shipped: kind })),
      ];
    });

    const sessionOf = new Map(Array.from(threads, ([id, { threadId }]) => [threadId, id]));
    const imports = Map.groupBy(
      rows<{
        threadId: string;
        role: string;
        at: string;
        text: string | null;
        model: string | null;
      }>(
        `SELECT message.thread_id AS "threadId", message.role AS "role", message.created_at AS "at",
                CASE message.role WHEN 'user' THEN json_extract(message.payload_json, '$.text') END
                  AS "text",
                json_extract(thread.payload_json, '$.modelSelection.model') AS "model"
         FROM orchestration_v2_projection_messages AS message
         JOIN orchestration_v2_projection_threads AS thread ON thread.thread_id = message.thread_id
         WHERE message.run_id IS NULL AND ${IMPORTED("message.thread_id")}
           AND message.created_at >= ? AND message.created_at < ?
         ORDER BY message.created_at`,
        from,
        until,
      ),
      ({ threadId }) => threadId,
    );
    const imported = Array.from(imports, ([threadId, list]): SessionPart => {
      const runs = makeRunTracker();
      const sent: SessionPrompt[] = [];
      for (const { role, at, text, model } of list) {
        const time = Date.parse(at);
        if (role !== "user") {
          runs.output(time);
          continue;
        }
        const words = personText(text ?? "");
        if (words.length === 0) continue;
        sent.push({
          at: time,
          model,
          typed: !/^[/!]/u.test(words),
          phrase: phraseOf(words),
          project: projects.get(threadId),
        });
        runs.prompt(time);
      }
      return {
        source: threadId.includes("import:codex:") ? "codex" : "claudeAgent",
        sessionId: sessionOf.get(threadId) ?? threadId,
        title: null,
        prompts: sent,
        runs: runs.finish(),
        usage: [],
        events: [],
      };
    });
    return { prompts, settled, turns, tasks, spend, events, threads, imported, titles };
  } finally {
    db.close();
  }
}
