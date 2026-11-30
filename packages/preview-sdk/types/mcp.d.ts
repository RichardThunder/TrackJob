import type { Readable, Writable } from "node:stream";
import type { PreviewBrowser, PreviewBrowserOptions } from "./index.js";
import type { PreviewClient, PreviewClientOptions } from "./client.js";

export const MCP_PROTOCOL_VERSIONS: readonly [
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
];
export type McpProtocolVersion = (typeof MCP_PROTOCOL_VERSIONS)[number];

export type McpToolName = `preview_${
  | "workspace_list"
  | "session_open"
  | "session_close"
  | "workspace_clone"
  | "workspace_delete"
  | "status"
  | "snapshot"
  | "screenshot"
  | "navigate"
  | "history"
  | "wait_for"
  | "act"
  | "evaluate"
  | "dialog"
  | "parallel"
  | "tabs"
  | "tab_groups"
  | "viewport"
  | "handoff"
  | "state"}`;

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonObject
  | JsonValue[];
export interface JsonObject {
  [key: string]: JsonValue;
}

export interface McpInputSchema {
  readonly type?:
    | "object"
    | "array"
    | "integer"
    | "number"
    | "string"
    | "boolean";
  readonly description?: string;
  readonly properties?: Readonly<Record<string, McpInputSchema>>;
  readonly required?: readonly string[];
  readonly additionalProperties?: boolean;
  readonly items?: McpInputSchema;
  readonly anyOf?: readonly McpInputSchema[];
  readonly enum?: readonly string[];
  readonly minLength?: number;
  readonly pattern?: string;
  readonly minimum?: number;
  readonly maximum?: number;
  readonly default?: JsonValue;
}

export interface McpToolDefinition {
  readonly name: McpToolName;
  readonly description: string;
  readonly inputSchema: McpInputSchema & {
    readonly type: "object";
    readonly properties: Readonly<Record<string, McpInputSchema>>;
    readonly required: readonly string[];
    readonly additionalProperties: false;
  };
  readonly annotations: {
    readonly readOnlyHint?: boolean;
    readonly destructiveHint?: boolean;
    readonly idempotentHint?: boolean;
  };
}

export const MCP_TOOL_DEFINITIONS: readonly McpToolDefinition[];

export type McpContent =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: "image/png" | "image/jpeg" };

export interface McpToolError {
  code: string;
  message: string;
  reason?: string;
  details?: JsonObject;
  hint?: string;
}

export type McpToolResult =
  | { content: McpContent[]; structuredContent: JsonObject; isError?: never }
  | {
      content: [{ type: "text"; text: string }];
      structuredContent: { error: McpToolError };
      isError: true;
    };

export interface McpResource {
  uri: string;
  name: string;
  mimeType: "application/json";
}

export interface McpResourceTemplate {
  uriTemplate: string;
  name: string;
  description: string;
  mimeType: "application/json";
}

export interface McpInitializeResult {
  protocolVersion: McpProtocolVersion;
  capabilities: {
    tools: { listChanged: false };
    resources: { listChanged: false };
  };
  serverInfo: { name: string; version: string };
  instructions?: string;
}

export type McpResult =
  | McpInitializeResult
  | Record<string, never>
  | { tools: readonly McpToolDefinition[] }
  | McpToolResult
  | { resources: McpResource[] }
  | { resourceTemplates: McpResourceTemplate[] }
  | {
      contents: Array<{
        uri: string;
        mimeType: "application/json";
        text: string;
      }>;
    };

export type McpResponse =
  | { jsonrpc: "2.0"; id: string | number; result: McpResult }
  | {
      jsonrpc: "2.0";
      id: string | number | null;
      error: { code: number; message: string };
    };

type Backends = {
  browser: PreviewBrowser;
  browserOptions: PreviewBrowserOptions;
  client: PreviewClient;
  clientOptions: PreviewClientOptions;
};
type Backend = {
  [K in keyof Backends]: Pick<Backends, K> &
    Partial<Record<Exclude<keyof Backends, K>, never>>;
}[keyof Backends];

export type PreviewMcpServerOptions = Backend & {
  name?: string;
  version?: string;
  instructions?: string;
};

export interface McpStdioOptions {
  input?: Readable;
  output?: Writable;
  maxMessageBytes?: number;
}

export interface McpStdioConnection {
  readonly closed: Promise<void>;
  close(): Promise<void>;
}

export interface PreviewMcpServer {
  readonly tools: readonly McpToolDefinition[];
  handleMessage(message: unknown): Promise<McpResponse | null>;
  connectStdio(options?: McpStdioOptions): McpStdioConnection;
  close(options?: { closeBrowser?: boolean }): Promise<void>;
}

export function createPreviewMcpServer(
  options: PreviewMcpServerOptions,
): PreviewMcpServer;
