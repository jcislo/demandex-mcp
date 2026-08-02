/** Turn a non-OK Demandex API response into an MCP error result. No secrets are ever logged. */
export async function errorResult(res: Response) {
  const body = await res.text().catch(() => "");
  const snippet = body.length > 800 ? body.slice(0, 800) + "…" : body;
  if (res.status === 402) {
    return {
      content: [
        {
          type: "text" as const,
          text:
            `Payment required (HTTP 402). This is a PAID Demandex endpoint. To pay, set ` +
            `EVM_PRIVATE_KEY (or PRIVATE_KEY) to a wallet holding USDC on Base Mainnet; this MCP ` +
            `then settles the call automatically via x402. Without a key the call surfaces the 402 ` +
            `price terms below instead of paying. Demandex is pay-per-call — no accounts, no bundles. ` +
            `402 terms: ${snippet}`,
        },
      ],
      isError: true as const,
    };
  }
  return {
    content: [{ type: "text" as const, text: `Demandex API error ${res.status}: ${snippet}` }],
    isError: true as const,
  };
}
