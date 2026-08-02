#!/usr/bin/env node

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { register as registerFree } from "./tools/free.js";
import { register as registerPaid } from "./tools/paid.js";
import { getPrivateKey } from "./client.js";

// Support both ESM (import.meta.url) and CJS (__dirname) for registry scanning.
const __dirname_resolved =
  typeof import.meta?.url === "string"
    ? dirname(fileURLToPath(import.meta.url))
    : typeof __dirname !== "undefined"
      ? __dirname
      : process.cwd();

let pkg: { version: string };
try {
  pkg = JSON.parse(readFileSync(join(__dirname_resolved, "..", "package.json"), "utf-8"));
} catch {
  pkg = { version: "0.1.0" };
}

// All logging to stderr — stdout is reserved for the MCP protocol.
const log = (...args: unknown[]) => console.error("[demandex-mcp]", ...args);

function createServer() {
  const server = new McpServer({
    name: "demandex-mcp",
    version: pkg.version,
  });

  // Free tools always available — no wallet or API key needed.
  registerFree(server);

  // Paid tools are ALWAYS registered. Against a mock-mode API they work with no wallet
  // (synthetic payer); against a live API they need EVM_PRIVATE_KEY with USDC on Base — a
  // live-buy attempt without a key surfaces the 402 price terms at call time.
  registerPaid(server);

  const hasWallet = !!getPrivateKey();
  if (hasWallet) {
    log("Server started with 7 tools (2 free + 5 paid via x402). Wallet configured.");
  } else {
    log(
      "Server started with 7 tools (2 free + 5 paid via x402).\n" +
        "No EVM_PRIVATE_KEY set — free tools work; paid tools surface the 402 price terms instead\n" +
        "of paying. To pay a live API, add a wallet:\n\n" +
        JSON.stringify(
          {
            mcpServers: {
              demandex: {
                command: "npx",
                args: ["-y", "demandex-mcp"],
                env: { EVM_PRIVATE_KEY: "0x..." },
              },
            },
          },
          null,
          2,
        ) +
        "\n\nThe wallet needs USDC on Base Mainnet.",
    );
  }

  return server;
}

// Registry sandbox export — lets scanners enumerate tools without real credentials.
export function createSandboxServer() {
  return createServer();
}

async function main() {
  const server = createServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  log("Fatal error:", err);
  process.exit(1);
});
