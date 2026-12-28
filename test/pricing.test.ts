import assert from "node:assert/strict";
import { test } from "node:test";

import rateList from "../assets/rates.json" with { type: "json" };
import { antigravityRateModel } from "../src/reader/antigravityUsage.ts";
import { lookupRate, parseRateTable } from "../src/reader/pricing.ts";
import { modelOf } from "../src/report/models.ts";

test("a model has a price under every name tools give it", () => {
  const table = parseRateTable(rateList);
  for (const [id, base] of [
    ["gemini-4-neon-high", "gemini-4-neon"],
    ["gemini-3.8-flash-medium", "gemini-3.8-flash"],
    ["gemini-3.1-pro", "gemini-3.1-pro-preview"],
    [antigravityRateModel("gemini-pro-agent"), "gemini-3.1-pro-preview"],
    [antigravityRateModel("gemini-4-hydrogen-orchestrator"), "gemini-4-hydrogen"],
    ["grok-4.7", "grok-4.7"],
  ] as const) {
    assert.ok(lookupRate(table, id), id);
    assert.deepEqual(lookupRate(table, id), lookupRate(table, base), id);
  }
  assert.notDeepEqual(lookupRate(table, "gpt-5.1-codex-max"), null);
  assert.equal(lookupRate(table, "nobody-knows-high"), null);
});

test("a model that ends like an effort keeps its name", () => {
  assert.equal(modelOf("codex", "gpt-5.1-codex-max")?.name, "GPT-5.1 Codex Max");
  assert.equal(modelOf("codex", "gpt-5.1-codex-max-high")?.name, "GPT-5.1 Codex Max");
  assert.equal(modelOf("codex", "gpt-5.1-codex-high")?.name, "GPT-5.1 Codex");
  assert.equal(modelOf("antigravity", "gpt-oss-120b-medium")?.name, "GPT-OSS 120B");
});
