import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { BASE_URL, fetchWithTimeout } from "../client.js";
import { errorResult } from "./error.js";

type ToolResult = {
  content: { type: "text"; text: string }[];
  isError?: true;
};

function jsonResult(data: unknown): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
}

// ── Handlers (plain async fns so scripts/tests can call them directly) ──

export async function getCategories(): Promise<ToolResult> {
  const res = await fetchWithTimeout(fetch, `${BASE_URL}/v1/categories`);
  if (!res.ok) return errorResult(res);
  return jsonResult(await res.json());
}

export async function getSampleOpportunity(): Promise<ToolResult> {
  const res = await fetchWithTimeout(fetch, `${BASE_URL}/v1/sample/opportunity`);
  if (!res.ok) return errorResult(res);
  return jsonResult(await res.json());
}

// ── Registration (thin wrappers over the handlers) ──

export function register(server: McpServer) {
  server.registerTool(
    "get_categories",
    {
      description:
        "Category index with opportunityCount, topScore, lastUpdated per category. Free.",
    },
    () => getCategories(),
  );

  server.registerTool(
    "get_sample_opportunity",
    {
      description:
        "Real, fixed sample opportunity card showing the full paid card shape. Free.",
    },
    () => getSampleOpportunity(),
  );
}
