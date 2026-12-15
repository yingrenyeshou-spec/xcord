import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const sourcePath = fileURLToPath(new URL("../src/lib/xaiUsage.ts", import.meta.url));
const source = readFileSync(sourcePath, "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;
const moduleRef = { exports: {} };
new Function("module", "exports", compiled)(moduleRef, moduleRef.exports);
const { parseXaiUsageMetrics } = moduleRef.exports;

test("parses detailed xAI Responses API token and tool usage", () => {
  const usage = parseXaiUsageMetrics({
    input_tokens: 120,
    output_tokens: 240,
    total_tokens: 360,
    input_tokens_details: { cached_tokens: 32 },
    output_tokens_details: { reasoning_tokens: 80 },
    num_sources_used: 4,
    num_server_side_tools_used: 6,
    server_side_tool_usage_details: { web_search_calls: 2, x_search_calls: 3, code_interpreter_calls: 1 },
  });
  assert.deepEqual(usage, {
    inputTokens: 120,
    outputTokens: 240,
    totalTokens: 360,
    sourceCount: 4,
    serverToolCount: 6,
    reasoningTokens: 80,
    cachedInputTokens: 32,
    webSearchCalls: 2,
    xSearchCalls: 3,
    codeExecutionCalls: 1,
  });
});

test("uses source count fallback and derives total when API omits total_tokens", () => {
  const usage = parseXaiUsageMetrics({ input_tokens: 10, output_tokens: 15 }, 2);
  assert.equal(usage.totalTokens, 25);
  assert.equal(usage.sourceCount, 2);
});

test("accepts compatible prompt/completion token field names", () => {
  const usage = parseXaiUsageMetrics({
    prompt_tokens: 9,
    completion_tokens: 11,
    prompt_tokens_details: { cached_tokens: 4 },
    completion_tokens_details: { reasoning_tokens: 3 },
  });
  assert.equal(usage.inputTokens, 9);
  assert.equal(usage.outputTokens, 11);
  assert.equal(usage.totalTokens, 20);
  assert.equal(usage.cachedInputTokens, 4);
  assert.equal(usage.reasoningTokens, 3);
  assert.equal(usage.webSearchCalls, 0);
  assert.equal(usage.xSearchCalls, 0);
  assert.equal(usage.codeExecutionCalls, 0);
});

test("clamps malformed or negative usage values to zero", () => {
  const usage = parseXaiUsageMetrics({
    input_tokens: -2,
    output_tokens: "not-a-number",
    num_sources_used: Infinity,
  });
  assert.equal(usage.inputTokens, 0);
  assert.equal(usage.outputTokens, 0);
  assert.equal(usage.sourceCount, 0);
});
