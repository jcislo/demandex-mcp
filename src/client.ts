import { privateKeyToAccount } from "viem/accounts";
import type { PrivateKeyAccount } from "viem";

/** Demandex API base URL. Override with DEMANDEX_API_URL (e.g. a local dev instance). */
export const BASE_URL =
  process.env.DEMANDEX_API_URL || "https://api.demandex.dev";

/** Default per-request abort (ms). Live-research gauge overrides this to ≥90s. */
const DEFAULT_TIMEOUT_MS = 30_000;

/**
 * Fetch with an abort timeout. `init` may carry method/headers/body.
 * `timeoutMs` overrides the default 30s — POST /v1/gauge/live runs a live Reddit
 * search under a ~45s server budget, so its tool passes a ≥90s client timeout.
 */
export function fetchWithTimeout(
  fetchFn: typeof fetch,
  url: string,
  init?: RequestInit,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return fetchFn(url, { ...init, signal: controller.signal }).finally(() =>
    clearTimeout(timer),
  );
}

/**
 * True when the Demandex API is running in `mode: mock` (no real chain settlement).
 * Determined once from GET /health and cached for the process lifetime — the
 * server does not change modes while running. Any failure to reach /health is
 * treated as NOT mock (fall through to the live x402 flow) and is not cached.
 */
let mockModePromise: Promise<boolean> | undefined;
export function isMockMode(): Promise<boolean> {
  if (mockModePromise) return mockModePromise;
  const p = (async (): Promise<boolean> => {
    const res = await fetchWithTimeout(fetch, `${BASE_URL}/health`);
    if (!res.ok) throw new Error(`health ${res.status}`);
    const body = (await res.json()) as { mode?: string };
    return body.mode === "mock";
  })().catch(() => {
    // Do not cache a failed probe — allow a later call to retry.
    mockModePromise = undefined;
    return false;
  });
  mockModePromise = p;
  return p;
}

/**
 * Resolve the wallet account from EVM_PRIVATE_KEY (falling back to PRIVATE_KEY).
 * Only ever called on the live payment path (mock mode uses a synthetic payer), so a
 * missing/invalid key here is a user-facing "cannot pay live" state surfaced by the paid tools.
 */
export function getPrivateKey(): string | undefined {
  return process.env.EVM_PRIVATE_KEY || process.env.PRIVATE_KEY;
}

export function getAccount(): PrivateKeyAccount {
  const privateKey = getPrivateKey();
  if (!privateKey) {
    throw new Error(
      "EVM_PRIVATE_KEY (or PRIVATE_KEY) environment variable is required to pay for Demandex calls on a live API. " +
        "Set it to your wallet private key (0x-prefixed hex) with USDC on Base Mainnet.",
    );
  }
  try {
    return privateKeyToAccount(privateKey as `0x${string}`);
  } catch {
    throw new Error(
      "EVM_PRIVATE_KEY is invalid. Expected a 0x-prefixed 64-character hex string (32 bytes).",
    );
  }
}
