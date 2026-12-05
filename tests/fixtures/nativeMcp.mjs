import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
const mode = process.argv[2];
const schema = (properties, required = []) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
const target = { studio_id: { type: "string", enum: ["studio-A"] } };
const model = {
  datamodel_type: { type: "string", enum: ["Edit", "Server", "Client"] },
};
const tools = [
  { name: "list_roblox_studios", inputSchema: schema({}) },
  { name: "get_studio_state", inputSchema: schema(target, ["studio_id"]) },
  {
    name: "execute_luau",
    inputSchema: schema({ ...target, ...model, code: { type: "string" } }, [
      "studio_id",
      "datamodel_type",
      "code",
    ]),
  },
  {
    name: "multi_edit",
    inputSchema: schema({ ...target, ...model, edits: { type: "array" } }, [
      "studio_id",
      "datamodel_type",
      "edits",
    ]),
  },
  { name: "save_place", inputSchema: schema(target, ["studio_id"]) },
  { name: "script_read", inputSchema: schema(target, ["studio_id"]) },
  { name: "upload_asset", inputSchema: schema({}) },
];
const server = new Server(
  { name: "native-adapter-fixture-not-Studio", version: "1.0.0" },
  { capabilities: { tools: {} } },
);
server.setRequestHandler(ListToolsRequestSchema, async () => {
  if (mode === "catalog-hang") return new Promise(() => {});
  if (mode === "duplicate") return { tools: [tools[0], tools[0]] };
  return { tools };
});
server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const { name, arguments: args } = req.params;
  if (args?.code === "hang") return new Promise(() => {});
  if (args?.code === "exit") process.exit(0);
  if (args?.code === "huge")
    return { content: [{ type: "text", text: "x".repeat(5 * 1024 * 1024) }] };
  return {
    isError: args?.code === "error",
    content: [
      {
        type: "text",
        text: JSON.stringify(
          name === "list_roblox_studios"
            ? [{ studio_id: "studio-A", name: "Fixture" }]
            : { name, args },
        ),
      },
    ],
  };
});
await server.connect(new StdioServerTransport());
