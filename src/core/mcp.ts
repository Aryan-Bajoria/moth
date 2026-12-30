import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { McpServer } from "./settings.ts";
import type { ResultContent, Tool, ToolResult } from "./tools/tool.ts";

interface ServerStatus {
  name: string;
  tools: number;
  error?: string;
}

const imageTypes = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;
type ImageType = (typeof imageTypes)[number];

async function connect(server: McpServer): Promise<Client> {
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const client = new Client({ name: "moth", version: "0.1.0" });
  if ("url" in server) {
    const { StreamableHTTPClientTransport } = await import("@modelcontextprotocol/sdk/client/streamableHttp.js");
    await client.connect(new StreamableHTTPClientTransport(new URL(server.url), { requestInit: { headers: server.headers } }) as Parameters<Client["connect"]>[0]);
  } else {
    const { StdioClientTransport, getDefaultEnvironment } = await import("@modelcontextprotocol/sdk/client/stdio.js");
    const env = { ...getDefaultEnvironment(), ...server.env };
    await client.connect(new StdioClientTransport({ command: server.command, args: server.args, env, stderr: "ignore" }));
  }
  return client;
}

function toResult(content: { type: string; text?: string; data?: string; mimeType?: string }[], failed: boolean): ToolResult {
  const blocks: ResultContent = content.map((part) => {
    if (part.type === "text") return { type: "text", text: part.text ?? "" };
    if (part.type === "image" && imageTypes.includes(part.mimeType as ImageType)) {
      return { type: "image", source: { type: "base64", media_type: part.mimeType as ImageType, data: part.data ?? "" } };
    }
    return { type: "text", text: JSON.stringify(part) };
  });
  const text = blocks.map((block) => (block.type === "text" ? block.text : "(image)")).join("\n");
  return { content: blocks.length ? blocks : "Finished with no output.", text, failed };
}

export class McpServers {
  private clients: Client[] = [];
  tools: Tool[] = [];
  status: ServerStatus[] = [];

  /** Connects to every server at once. One that fails is reported and does not stop the others. */
  async connect(servers: Record<string, McpServer>) {
    const names = Object.keys(servers).sort();
    const results = await Promise.allSettled(names.map((name) => this.load(name, servers[name]!)));
    results.forEach((result, index) => {
      const name = names[index]!;
      if (result.status === "rejected") {
        this.status.push({ name, tools: 0, error: result.reason instanceof Error ? result.reason.message : String(result.reason) });
        return;
      }
      this.tools.push(...result.value);
      this.status.push({ name, tools: result.value.length });
    });
  }

  private async load(name: string, server: McpServer): Promise<Tool[]> {
    const client = await connect(server);
    this.clients.push(client);
    const { tools } = await client.listTools();
    return tools.map((tool) => ({
      name: `mcp__${name}__${tool.name}`.replace(/[^\w-]/g, "_").slice(0, 64),
      description: tool.description ?? "",
      schema: tool.inputSchema,
      parse: (input) => input,
      title: () => `${name}: ${tool.title ?? tool.name}`,
      access: (input) => ({ kind: "external", detail: JSON.stringify(input, null, 2) }),
      async run(input, { signal }) {
        const result = await client.callTool({ name: tool.name, arguments: input }, undefined, { signal, timeout: 600_000 });
        return toResult(result.content as Parameters<typeof toResult>[0], Boolean(result.isError));
      },
    }));
  }

  close() {
    for (const client of this.clients) void client.close();
  }
}
