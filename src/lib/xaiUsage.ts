// xAI Responses API usage parser. Pure and safe to unit-test without network/API keys.
export type XaiUsageMetrics = {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  sourceCount: number;
  serverToolCount: number;
  reasoningTokens: number;
  cachedInputTokens: number;
  webSearchCalls: number;
  xSearchCalls: number;
  codeExecutionCalls: number;
};

function boundedCount(value: unknown): number {
  const number = Number(value);
  return Number.isFinite(number)
    ? Math.max(0, Math.min(2_000_000_000, Math.floor(number)))
    : 0;
}

export function parseXaiUsageMetrics(raw: unknown, fallbackSourceCount = 0): XaiUsageMetrics {
  const usage = raw && typeof raw === "object" ? raw as Record<string, any> : {};
  const inputDetails = usage.input_tokens_details || usage.prompt_tokens_details || {};
  const outputDetails = usage.output_tokens_details || usage.completion_tokens_details || {};
  const toolDetails = usage.server_side_tool_usage_details && typeof usage.server_side_tool_usage_details === "object"
    ? usage.server_side_tool_usage_details
    : {};
  const inputTokens = boundedCount(usage.input_tokens ?? usage.prompt_tokens);
  const outputTokens = boundedCount(usage.output_tokens ?? usage.completion_tokens);
  const explicitTotal = boundedCount(usage.total_tokens);
  return {
    inputTokens,
    outputTokens,
    totalTokens: explicitTotal || inputTokens + outputTokens,
    sourceCount: boundedCount(usage.num_sources_used) || boundedCount(fallbackSourceCount),
    serverToolCount: boundedCount(usage.num_server_side_tools_used),
    reasoningTokens: boundedCount(outputDetails.reasoning_tokens),
    cachedInputTokens: boundedCount(inputDetails.cached_tokens),
    webSearchCalls: boundedCount(toolDetails.web_search_calls),
    xSearchCalls: boundedCount(toolDetails.x_search_calls),
    codeExecutionCalls: boundedCount(toolDetails.code_interpreter_calls),
  };
}
