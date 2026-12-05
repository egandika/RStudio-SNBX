/** MCP stdio adapter. Start Vite separately; stdout is reserved exclusively for MCP JSON-RPC. */
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createMcpServer } from "./mcpServer";
const token = process.env.SBOX_AGENT_TOKEN;
if (!token)
  throw new Error(
    "Set SBOX_AGENT_TOKEN to the same token as the running Vite server",
  );
const base = (
  process.env.SBOX_AGENT_URL ?? "http://localhost:5173/api/agent"
).replace(/\/$/, "");
const server = createMcpServer(async (tool, args, signal) => {
  const response = await fetch(`${base}/${tool}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      ...args,
      ...(tool !== "sbox_native_studio" && !args.browserId && process.env.SBOX_BROWSER_ID
        ? { browserId: process.env.SBOX_BROWSER_ID }
        : {}),
    }),
    signal,
  });
  const data = (await response.json()) as { error?: string; result?: unknown };
  if (!response.ok || data.error)
    throw new Error(data.error ?? `HTTP ${response.status}`);
  return data.result;
});
await server.connect(new StdioServerTransport());
