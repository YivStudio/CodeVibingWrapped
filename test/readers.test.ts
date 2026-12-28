import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import * as zlib from "node:zlib";

import { parseClaudeUsage } from "../src/reader/claudeUsage.ts";
import { collect } from "../src/reader/collect.ts";
import { readYear } from "../src/reader/index.ts";
import { parseRateTable } from "../src/reader/pricing.ts";
import { personText } from "../src/reader/session.ts";
import { NO_T3, readT3 } from "../src/reader/t3.ts";
import { readClaudeTranscript, readCodexTranscript } from "../src/reader/transcripts.ts";

const folder = fs.mkdtempSync(path.join(os.tmpdir(), "wrapped-"));
after(() => fs.rmSync(folder, { recursive: true, force: true }));

const START = Date.parse("2026-03-01T10:00:00.000Z");
const time = (seconds: number) => new Date(START + seconds * 1000).toISOString();
const lines = (records: ReadonlyArray<unknown>) =>
  records.map((record) => `${JSON.stringify(record)}\n`).join("");
let files = 0;
const write = (content: string | Uint8Array, extension = "jsonl") => {
  const file = path.join(folder, `rollout-${(files += 1)}.${extension}`);
  fs.writeFileSync(file, content);
  return file;
};

const codex = (seconds: number, payload: object, type = "response_item") => ({
  timestamp: time(seconds),
  type,
  payload,
});
const meta = (extra: object = {}) =>
  codex(0, { id: "session", source: "vscode", ...extra }, "session_meta");
const said = (seconds: number, text: string) =>
  codex(seconds, { type: "message", role: "user", content: [{ type: "input_text", text }] });
const call = (seconds: number, id: string, command: string) =>
  codex(seconds, {
    type: "function_call",
    call_id: id,
    name: "exec_command",
    arguments: JSON.stringify({ cmd: command }),
  });
const output = (seconds: number, id: string, text: string) =>
  codex(seconds, { type: "function_call_output", call_id: id, output: text });

test("only what a person wrote is theirs", () => {
  assert.equal(personText("<system-reminder>x</system-reminder> devam et"), "devam et");
  for (const text of [
    '[T3 Code: the agent in T3 thread "a" sent this message, not the user.]\n\nhi',
    "[Historical user; user_message; thread=a]\nhi",
    "Context handoff (full_thread_summary): Provider context handoff.",
    "Delegated task finished. Read the result with task_status.",
    "<realtime_delegation>\n  <source>transcript_tail_flush</source>",
  ]) {
    assert.equal(personText(text), "", text);
  }
  assert.equal(personText("Context handoff (delta): old\n\nUser message:\nfix it"), "fix it");
  const spoken = "<realtime_delegation>\n  <input>Neden yavaş</input>";
  assert.equal(personText(spoken), spoken);
});

test("Codex prompts leave out what tools and agents sent", async () => {
  const part = await readCodexTranscript(
    write(
      lines([
        meta(),
        said(10, "fix the build"),
        said(20, "Delegated task finished. Read the result with task_status."),
        said(30, "[Historical user; user_message; thread=a]\nfix the build"),
      ]),
    ),
  );
  assert.deepEqual(
    part?.prompts.map(({ at }) => at),
    [START + 10_000],
  );
});

test("a commit in an older Codex file needs a command that worked", async () => {
  const part = await readCodexTranscript(
    write(
      lines([
        meta(),
        call(10, "a", "git commit -m a"),
        output(11, "a", "Process exited with code 1\nOutput:\nnothing to commit"),
        call(20, "b", "git commit -m b"),
        output(21, "b", JSON.stringify({ output: "exit code 1", metadata: { exit_code: 0 } })),
        call(30, "c", "git push"),
        output(31, "c", "Process exited with code 0\nOutput:\nexited with code 1"),
        call(40, "d", "git commit -m d"),
        call(50, "e", "git push"),
        output(51, "e", "Process running with session ID 10"),
      ]),
    ),
  );
  assert.deepEqual(
    part?.events.flatMap(({ id, shipped }) => (shipped ? [id] : [])),
    ["b:commit", "c:push"],
  );
  assert.equal(part?.events.filter(({ tool }) => tool === "shell").length, 5);
});

test("agents Codex starts itself count beside its finished items", async () => {
  const part = await readCodexTranscript(
    write(
      lines([
        meta(),
        codex(
          10,
          {
            type: "item_completed",
            item: { type: "CommandExecution", id: "a", command: ["ls"], exit_code: 0 },
          },
          "event_msg",
        ),
        codex(11, { type: "function_call", call_id: "b", name: "spawn_agent", arguments: "{}" }),
        codex(12, {
          type: "function_call",
          call_id: "c",
          namespace: "mcp__t3_code_direct",
          name: "delegate_task",
          arguments: "{}",
        }),
      ]),
    ),
  );
  assert.deepEqual(
    part?.events.map(({ id, tool }) => [id, tool]),
    [
      ["a", "shell"],
      ["b", "agents"],
    ],
  );
});

test("a fork leaves out its parent's history however long the copy takes", async () => {
  const copied = Array.from({ length: 8 }, (_, index) => said(index * 0.5, "from the parent"));
  const part = await readCodexTranscript(
    write(lines([meta({ forked_from_id: "parent" }), ...copied, said(9, "my own")])),
  );
  assert.deepEqual(
    part?.prompts.map(({ phrase }) => phrase),
    ["my own"],
  );
});

test("a request in Codex's ledger is not billed again by a repeated snapshot", async () => {
  const usage = (input: number, out: number) => ({
    input_tokens: input,
    output_tokens: out,
    total_tokens: input + out,
  });
  const record = (seconds: number, id: string, input: number, out: number) =>
    codex(seconds, { response_id: id, usage: usage(input, out) }, "token_usage_record");
  const snapshot = (seconds: number) =>
    codex(
      seconds,
      {
        type: "token_count",
        info: { last_token_usage: usage(300, 5), total_token_usage: usage(900, 50) },
      },
      "event_msg",
    );
  const context = (seconds: number) =>
    codex(seconds, { model: "gpt-6-sol", turn_id: `turn-${seconds}` }, "turn_context");
  const part = await readCodexTranscript(
    write(
      lines([
        meta(),
        context(1),
        record(10, "a", 300, 5),
        snapshot(11),
        record(20, "b", 400, 7),
        context(30),
        snapshot(32),
        record(40, "c", 500, 9),
      ]),
    ),
  );
  assert.deepEqual(
    part?.usage.map(({ totals }) => totals.uncachedInputTokens),
    [300, 400, 500],
  );
});

test("half an archive is a failure and not a shorter session", async () => {
  const noise = Array.from({ length: 20_000 }, (_, index) => said(index, `${Math.sin(index)}`));
  const whole = zlib.zstdCompressSync(Buffer.from(lines([meta(), ...noise])));
  const part = await readCodexTranscript(write(whole, "jsonl.zst"));
  assert.equal(part?.prompts.length, noise.length);
  await assert.rejects(
    readCodexTranscript(write(whole.subarray(0, whole.length / 2), "jsonl.zst")),
  );
  await assert.rejects(readCodexTranscript(write(whole.subarray(0, 64), "jsonl.zst")));
});

test("archive integrity is independent of JSON line endings", async () => {
  const first = zlib.zstdCompressSync(Buffer.from(lines([meta(), said(1, "hello")])));
  const second = zlib.zstdCompressSync(Buffer.from(JSON.stringify(said(2, "done"))));
  const complete = await readCodexTranscript(write(Buffer.concat([first, second]), "jsonl.zst"));
  assert.equal(complete?.prompts.length, 2);
  await assert.rejects(
    readCodexTranscript(write(Buffer.concat([first, second.subarray(0, 5)]), "jsonl.zst")),
  );
});

test("Claude session totals fill in missing background models only once", async () => {
  const file = path.join(folder, "main.jsonl");
  const assistant = (model: string, id: string) => ({
    type: "assistant",
    timestamp: time(4),
    sessionId: "main",
    costUSD: 1,
    message: { model, id, usage: { input_tokens: 1_000_000 } },
  });
  const summary = (costUSD: number, sessionId = "main") => ({
    type: "cost-state",
    sessionId,
    startTime: START,
    modelUsage: {
      "claude-opus-5-5": { costUSD: 20, inputTokens: 1_000_000 },
      "claude-haiku-5-5": { costUSD, inputTokens: 90, webSearchRequests: 7 },
    },
  });
  fs.writeFileSync(
    file,
    lines([assistant("claude-opus-5-5", "a"), summary(0.1), summary(0.25), summary(10, "parent")]),
  );
  const main = (await readClaudeTranscript(file))!;
  const collected = collect([main, main], NO_T3, new Map(), "UTC");
  assert.deepEqual(
    collected.history.spend.map(({ usd }) => usd),
    [1, 0.25],
  );
  assert.equal(collected.extras.tokens?.fresh, 1_000_090);

  const helper = path.join(folder, "main", "subagents", "agent.jsonl");
  fs.mkdirSync(path.dirname(helper), { recursive: true });
  fs.writeFileSync(helper, lines([assistant("claude-haiku-5-5", "b")]));
  const withHelper = collect(
    [main, (await readClaudeTranscript(helper))!],
    NO_T3,
    new Map(),
    "UTC",
  );
  assert.deepEqual(
    withHelper.history.spend.map(({ usd }) => usd),
    [1, 1],
  );
});

test("history fallback filters automated messages and finishes progress", async () => {
  const home = fs.mkdtempSync(path.join(folder, "home-"));
  fs.mkdirSync(path.join(home, ".claude"));
  fs.writeFileSync(
    path.join(home, ".claude", "history.jsonl"),
    lines(
      ["hello", "! cd src", "Delegated task finished. Read the result with task_status."].map(
        (display, i) => ({
          display,
          timestamp: START + i * 5000,
          sessionId: "history",
        }),
      ),
    ),
  );
  const progress: number[] = [];
  const year = await readYear({
    home,
    env: {},
    timeZone: "UTC",
    rates: {},
    workerPath: "",
    onProgress: (share) => progress.push(share),
  });
  assert.equal(year.report.prompts, 1);
  assert.equal(year.report.peakAgents, 0);
  assert.equal(progress.at(-1), 1);
});

test("Claude prompts leave out what its app and other agents sent", async () => {
  const user = (seconds: number, content: string, extra: object = {}) => ({
    type: "user",
    uuid: `${seconds}`,
    timestamp: time(seconds),
    entrypoint: "claude-desktop",
    message: { role: "user", content },
    ...extra,
  });
  const queued = (seconds: number, prompt: string) => ({
    type: "attachment",
    uuid: `${seconds}`,
    timestamp: time(seconds),
    attachment: { type: "queued_command", commandMode: "prompt", prompt },
  });
  const part = await readClaudeTranscript(
    write(
      lines([
        user(1, "fix it"),
        user(2, "Please continue.", { turnOrigin: "host_synthetic" }),
        queued(3, '[T3 Code: the agent in T3 thread "a" sent this message, not the user.]\n\nhi'),
        queued(4, "and this"),
        user(5, "<bash-input>ls</bash-input>"),
        user(6, "from a script", { entrypoint: "sdk-cli" }),
      ]),
    ),
  );
  assert.deepEqual(
    part?.prompts.map(({ at, typed, byProgram }) => [(at - START) / 1000, typed, byProgram]),
    [
      [1, true, false],
      [4, true, false],
      [5, false, false],
      [6, false, true],
    ],
  );
});

test("counts Claude only wrote in the iterations are found, and never twice", () => {
  const counts = {
    input_tokens: 2,
    cache_read_input_tokens: 500,
    cache_creation_input_tokens: 40,
    cache_creation: { ephemeral_1h_input_tokens: 40 },
    output_tokens: 30,
  };
  const record = (usage: object) => ({
    type: "assistant",
    timestamp: time(0),
    message: {
      id: "a",
      model: "claude-opus-5-6",
      usage: { ...usage, iterations: [{ type: "message", ...counts }] },
    },
  });
  for (const top of [counts, { input_tokens: 0, output_tokens: 0 }]) {
    const [entry, ...others] = parseClaudeUsage(record(top));
    assert.equal(others.length, 0);
    assert.equal(entry?.totals.cachedInputTokens, 500);
    assert.equal(entry?.totals.outputTokens, 30);
    assert.equal(entry?.cacheCreation1hTokens, 40);
  }
});

test("T3 Code's database tells what its agents did", () => {
  fs.mkdirSync(path.join(folder, "userdata"));
  const db = new DatabaseSync(path.join(folder, "userdata", "statev2.sqlite"));
  const table = (name: string, columns: string) =>
    db.exec(`CREATE TABLE ${name} (${columns}, payload_json TEXT)`);
  table("orchestration_v2_projection_runs", "run_id, thread_id, provider, requested_at");
  table(
    "orchestration_v2_projection_provider_threads",
    "provider_thread_id, thread_id, driver, provider",
  );
  table("orchestration_v2_projection_run_attempts", "thread_id");
  table("orchestration_v2_projection_threads", "thread_id, default_provider, deleted_at");
  table("projection_projects", "project_id, title");
  table("orchestration_v2_projection_messages", "message_id, thread_id, run_id, role, created_at");
  table(
    "orchestration_v2_projection_provider_turns",
    "thread_id, provider_thread_id, started_at, completed_at",
  );
  table("orchestration_v2_projection_subagents", "thread_id, run_id, driver, origin, completed_at");
  table(
    "orchestration_v2_projection_turn_items",
    "turn_item_id, provider_thread_id, type, updated_at",
  );
  db.prepare("INSERT INTO orchestration_v2_projection_threads VALUES (?, ?, NULL, ?)").run(
    "thread",
    "antigravity",
    "{}",
  );
  db.prepare("INSERT INTO orchestration_v2_projection_provider_threads VALUES (?, ?, ?, ?, ?)").run(
    "ran",
    "thread",
    "antigravity",
    "antigravity",
    "{}",
  );
  db.prepare("INSERT INTO orchestration_v2_projection_provider_turns VALUES (?, ?, ?, ?, ?)").run(
    "thread",
    "ran",
    time(0),
    time(60),
    JSON.stringify({
      turnTokenUsage: {
        usageStatus: "complete",
        models: ["gemini-4-neon-high"],
        inputTokens: 1_000_000,
        outputTokens: 0,
        otherUsage: { inputTokens: 2_000_000, outputTokens: 0 },
      },
    }),
  );
  const item = (id: string, type: string, payload: object, ran: string | null = "ran") =>
    db
      .prepare("INSERT INTO orchestration_v2_projection_turn_items VALUES (?, ?, ?, ?, ?)")
      .run(id, ran, type, time(30), JSON.stringify(payload));
  const push = { input: "git push", exitCode: null };
  const edit = { fileName: "a.ts", diffStr: "--- a/a.ts\n+++ b/a.ts\n@@ -1 +1,2 @@\n+x\n+y\n-z" };
  item("push", "command_execution", { ...push, status: "completed" });
  item("failed push", "command_execution", { ...push, status: "failed" });
  item("edit", "file_change", { ...edit, status: "completed" });
  item("failed edit", "file_change", { ...edit, status: "failed" });
  item("item:workspace-preparation%3Arun", "command_execution", { input: "Preparing workspace" });
  const by = (driver: string) => ({ ...edit, status: "completed", nativeItemRef: { driver } });
  item("helper edit", "file_change", by("antigravity"), null);
  item("on disk", "file_change", by("claudeAgent"), null);
  db.close();

  const rates = parseRateTable({
    "gemini-4-neon": {
      input_cost_per_token: 3e-6,
      cache_read_input_token_cost: 1e-6,
      output_cost_per_token: 15e-6,
    },
  });
  const { events, spend } = readT3(folder, rates);
  assert.deepEqual(
    events.flatMap(({ id, shipped }) => (shipped ? [id] : [])),
    ["push:push"],
  );
  assert.deepEqual(
    events.flatMap(({ id, change }) => (change ? [[id, change.added, change.removed]] : [])),
    [
      ["edit", 2, 1],
      ["helper edit", 2, 1],
    ],
  );
  assert.equal(events.filter(({ tool }) => tool !== undefined).length, 5);
  assert.deepEqual(
    spend.map(({ usd, totals, model }) => [Math.round(usd), totals.cachedInputTokens, model?.name]),
    [[5, 2_000_000, "Gemini 4 Neon"]],
  );
});
