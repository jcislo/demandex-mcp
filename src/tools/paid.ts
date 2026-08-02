import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { wrapFetchWithPayment, x402Client } from "@x402/fetch";
import { ExactEvmScheme, toClientEvmSigner } from "@x402/evm";
import {
  BASE_URL,
  fetchWithTimeout,
  getAccount,
  getPrivateKey,
  isMockMode,
} from "../client.js";
import { errorResult } from "./error.js";

type ToolResult = {
  content: { type: "text"; text: string }[];
  isError?: true;
};

function jsonResult(data: unknown): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
}

function errText(text: string): ToolResult {
  return { content: [{ type: "text", text }], isError: true };
}

// Base mainnet CAIP-2 — the only rail this MCP pays on (wallet is EVM/EIP-3009).
// The Demandex API's 402 advertises the eip155:8453 (Base) USDC rail only; this MCP
// registers the Base scheme and the stock @x402/fetch V2 client selects the Base accept.
const BASE_MAINNET = "eip155:8453";

// Live-research gauge runs a ~45s server-side Reddit search; give the client ≥90s.
const LIVE_TIMEOUT_MS = 90_000;

// Fallback mock payer when no wallet key is set. 0x + 40 chars.
const MOCK_DEV_PAYER = "0x0000000000000000000000000000000000mcpDEV";

/** Build the base64 `x-mock-payment` header the mock plane reads: base64(JSON{payer, nonce}). */
function buildMockPaymentHeader(payer: string): string {
  const nonce = `mock-mcp-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const body = { payer, nonce };
  return Buffer.from(JSON.stringify(body), "utf8").toString("base64");
}

/** Lazily-built live x402 fetch (Base exact/EIP-3009), memoized per process. */
let liveFetch: ((input: string, init?: RequestInit) => Promise<Response>) | undefined;
function getLiveFetch(): (input: string, init?: RequestInit) => Promise<Response> {
  if (liveFetch) return liveFetch;
  const account = getAccount(); // throws a clear error if the key is unset/invalid
  const signer = toClientEvmSigner(account);
  const client = new x402Client().register(BASE_MAINNET, new ExactEvmScheme(signer));
  const wrapped = wrapFetchWithPayment(fetch, client);
  liveFetch = (input, init) => wrapped(input, init);
  return liveFetch;
}

type PaidOptions = {
  method?: "GET" | "POST";
  body?: unknown; // JSON-serialized when present
  timeoutMs?: number;
};

/**
 * Core pay-per-call flow shared by every paid tool (GET and POST).
 *
 * 1. Call the endpoint with no payment.
 * 2. 200 → return the JSON verbatim.
 * 3. 402 → pay and retry:
 *      - mock mode: retry once with the `x-mock-payment` header.
 *      - live mode with a wallet: use @x402/fetch's wrapFetchWithPayment (standard V2
 *        exact flow on Base) and retry.
 *      - live mode with NO wallet: surface the 402 price terms rather than paying.
 *
 * COMPUTE-FIRST / SETTLE-AFTER: Demandex computes the full result BEFORE settling, so a
 * buyer is never charged for a 4xx/5xx answer.
 */
async function paidRequest(path: string, opts: PaidOptions = {}): Promise<ToolResult> {
  const url = `${BASE_URL}${path}`;
  const method = opts.method ?? "GET";
  const timeoutMs = opts.timeoutMs;

  const baseInit: RequestInit = { method };
  if (opts.body !== undefined) {
    baseInit.headers = { "Content-Type": "application/json" };
    baseInit.body = JSON.stringify(opts.body);
  }

  // 1) First attempt with no payment.
  const first = await fetchWithTimeout(fetch, url, baseInit, timeoutMs);
  if (first.ok) return jsonResult(await first.json());
  if (first.status !== 402) return errorResult(first);

  // 2) 402 → settle and retry.
  const mock = await isMockMode();
  if (mock) {
    let payer = MOCK_DEV_PAYER;
    if (getPrivateKey()) {
      try {
        payer = getAccount().address;
      } catch {
        payer = MOCK_DEV_PAYER;
      }
    }
    const mockInit: RequestInit = {
      ...baseInit,
      headers: {
        ...(baseInit.headers as Record<string, string> | undefined),
        "x-mock-payment": buildMockPaymentHeader(payer),
      },
    };
    const res = await fetchWithTimeout(fetch, url, mockInit, timeoutMs);
    if (!res.ok) return errorResult(res);
    return jsonResult(await res.json());
  }

  // Live: requires a funded wallet. With no key, surface the 402 price terms.
  if (!getPrivateKey()) {
    return errorResult(first);
  }
  let payFetch;
  try {
    payFetch = getLiveFetch();
  } catch (e) {
    return errText(
      "This Demandex call requires payment (HTTP 402) and the API is in LIVE mode, but " +
        (e as Error).message,
    );
  }
  const res = await payFetch(url, baseInit);
  if (!res.ok) return errorResult(res);
  return jsonResult(await res.json());
}

function buildQuery(params: Record<string, string | undefined>): string {
  const q = Object.entries(params)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${k}=${encodeURIComponent(v as string)}`)
    .join("&");
  return q ? `?${q}` : "";
}

// ── Handlers ──

export async function getTrendingOpportunities(): Promise<ToolResult> {
  return paidRequest(`/v1/opportunities/trending`);
}

export async function getOpportunities({
  category,
  minScore,
}: {
  category: string;
  minScore?: number;
}): Promise<ToolResult> {
  return paidRequest(
    `/v1/opportunities${buildQuery({
      category,
      minScore: minScore === undefined ? undefined : String(minScore),
    })}`,
  );
}

export async function getOpportunity({
  id,
  slug,
}: {
  id?: string;
  slug?: string;
}): Promise<ToolResult> {
  return paidRequest(`/v1/opportunity${buildQuery({ id, slug })}`);
}

export async function gaugeDemand({
  query,
  category,
}: {
  query: string;
  category?: string;
}): Promise<ToolResult> {
  return paidRequest(`/v1/gauge`, { method: "POST", body: { query, category } });
}

export async function gaugeDemandLive({
  query,
  category,
}: {
  query: string;
  category?: string;
}): Promise<ToolResult> {
  return paidRequest(`/v1/gauge/live`, {
    method: "POST",
    body: { query, category },
    timeoutMs: LIVE_TIMEOUT_MS,
  });
}

// ── Registration (thin wrappers) ──

const PAY_NOTE =
  "Pays USDC on Base via x402. Compute-first, settle-after — you are never charged for an error. " +
  "Set EVM_PRIVATE_KEY (wallet with USDC on Base Mainnet) to pay on a live API; without a key the call returns the 402 price terms.";

export function register(server: McpServer) {
  server.registerTool(
    "get_trending_opportunities",
    {
      description:
        `PAID $0.01 via x402. Top 20 trending opportunity cards by score as TEASERS (id, slug, title, category, score, signalCount, lastSeen) — no evidence; buy get_opportunity for the full card. ${PAY_NOTE}`,
    },
    () => getTrendingOpportunities(),
  );

  server.registerTool(
    "get_opportunities",
    {
      description:
        `PAID $0.02 via x402. Up to 50 opportunity cards in a category, each a teaser plus its summary. Requires category; optional minScore (0-100) filters. Unknown/missing category → no-charge 400 listing valid categories. ${PAY_NOTE}`,
      inputSchema: {
        category: z
          .string()
          .describe("Category slug (required). Unknown/missing → no-charge 400 listing valid categories."),
        minScore: z
          .number()
          .min(0)
          .max(100)
          .optional()
          .describe("Optional minimum composite score (0-100) filter."),
      },
    },
    (args) => getOpportunities(args),
  );

  server.registerTool(
    "get_opportunity",
    {
      description:
        `PAID $0.05 via x402. One FULL opportunity card by id or slug (provide exactly one): all score components (freqScore, intensityScore, wtpScore), productAngle, summary, evidence[] (verbatim quotes with subreddit, upvotes, permalink), builderMomentum, firstSeen, lastSeen, signalCount, distinctAuthors. ${PAY_NOTE}`,
      inputSchema: {
        id: z
          .string()
          .optional()
          .describe("Opportunity id (provide exactly one of id or slug)."),
        slug: z
          .string()
          .optional()
          .describe("Opportunity slug (provide exactly one of id or slug)."),
      },
    },
    (args) => getOpportunity(args),
  );

  server.registerTool(
    "gauge_demand",
    {
      description:
        `PAID $0.03 via x402. Demand verdict for any physical-product query, cached 7 days by normalized query (corpus-only synthesis + 1 LLM call). Returns { query, verdictScore (0-100), demandTemperature (cold|warm|hot), rationale, topEvidence[], relatedOpportunities[], cache, fetchedAt }. ${PAY_NOTE}`,
      inputSchema: {
        query: z
          .string()
          .min(3)
          .max(200)
          .describe("The product/demand query to gauge (3..200 chars). Required."),
        category: z
          .string()
          .optional()
          .describe("Optional category slug to scope the corpus match."),
      },
    },
    (args) => gaugeDemand(args),
  );

  server.registerTool(
    "gauge_demand_live",
    {
      description:
        `PAID $0.10 via x402. Demand verdict backed by a LIVE Reddit search at request time (up to 50 posts) plus the mined corpus and one LLM synthesis call, under a ~45s budget. Same verdict shape as gauge_demand (cache always miss); timeout → no-charge 504. ${PAY_NOTE}`,
      inputSchema: {
        query: z
          .string()
          .min(3)
          .max(200)
          .describe("The product/demand query to gauge with live research (3..200 chars). Required."),
        category: z
          .string()
          .optional()
          .describe("Optional category slug to scope the corpus match."),
      },
    },
    (args) => gaugeDemandLive(args),
  );
}
