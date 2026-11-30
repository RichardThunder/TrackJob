import { readFileSync } from "node:fs";
import {
  PreviewBrowser,
  PreviewSdkError,
  BrowserInvalidInputError,
  BrowserSessionNotFoundError,
} from "./index.mjs";
import { PreviewClient } from "./client.mjs";
import { requireInput } from "./actions.mjs";
import {
  isObject,
  MCP_TOOL_DEFINITIONS,
  validateToolArguments,
} from "./mcp-tools.mjs";
import { bindStdio, rpcError } from "./mcp-stdio.mjs";

export { MCP_TOOL_DEFINITIONS };

export const MCP_PROTOCOL_VERSIONS = Object.freeze([
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
]);

const packageVersion = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
).version;
const definitions = new Map(
  MCP_TOOL_DEFINITIONS.map((tool) => [tool.name, tool]),
);
const statusUri = "preview://sessions/{sessionId}/status";
const resources = [
  {
    uri: "preview://workspaces",
    name: "Workspaces",
    mimeType: "application/json",
  },
  {
    uri: "preview://sessions",
    name: "Live sessions",
    mimeType: "application/json",
  },
];
const hints = new Map(
  Object.entries({
    STALE_REF:
      "Call preview_snapshot on the same tab and use a fresh aria-ref.",
    SESSION_PAUSED:
      "Call preview_handoff with action resume once the human is done, or pass resume: true to an eligible tool.",
    DIALOG_PENDING:
      "Call preview_status to inspect the dialog, then preview_dialog on the same tab.",
    SESSION_NOT_FOUND:
      "Call preview_session_open first or use a live ID or workspace key from preview://sessions.",
    POLICY_VIOLATION:
      "Use an allowed URL or a file inside the configured upload root.",
    TIMEOUT:
      "Inspect the current state before retrying. Increase timeoutMs if the operation needs more time.",
  }),
);

function success(id, result) {
  return { jsonrpc: "2.0", id, result };
}

function toolResult(value, images = [], isError = false) {
  const text = JSON.stringify(value);
  const structuredContent = JSON.parse(text);
  requireInput(isObject(structuredContent), "Expected a JSON object result");
  return {
    ...(isError && { isError: true }),
    content: [{ type: "text", text }, ...images],
    structuredContent,
  };
}

function imageBlock(data, mimeType) {
  return { type: "image", data, mimeType };
}

function snapshotData({ image, ...data }, images) {
  if (image) {
    images.push(imageBlock(image, data.imageMimeType));
    data.hasImage = true;
  }
  return data;
}

function toolError(error, redact) {
  const code =
    error?.name === "TimeoutError"
      ? "TIMEOUT"
      : error instanceof PreviewSdkError && typeof error.code === "string"
        ? error.code
        : "INTERNAL_ERROR";
  const info = {
    code: redact(code),
    message:
      code === "INTERNAL_ERROR"
        ? "Preview operation failed"
        : redact(error.message),
  };
  if (typeof error?.reason === "string") info.reason = redact(error.reason);
  if (hints.has(code)) info.hint = hints.get(code);
  if (isObject(error?.details) && Object.keys(error.details).length) {
    try {
      info.details = JSON.parse(
        JSON.stringify(error.details, (_key, value) => {
          if (typeof value === "string") return redact(value);
          if (isObject(value))
            return Object.fromEntries(
              Object.entries(value).map(([key, item]) => [redact(key), item]),
            );
          return value;
        }),
      );
    } catch {
      // An SDK extension may attach diagnostics that cannot cross JSON-RPC.
    }
  }
  return toolResult({ error: info }, [], true);
}

async function tabCommand(
  session,
  { action, url, tabId, groupId, activate, ...opts },
) {
  let selected;
  if (action === "new")
    selected = await session.newTab(url, { ...opts, groupId, activate });
  if (action === "select" || action === "close") {
    requireInput(
      tabId !== undefined,
      "tabId is required to select or close a tab",
    );
    if (action === "select") selected = await session.selectTab(tabId, opts);
    else await session.closeTab(tabId, opts);
  }
  const tabs = await session.tabs();
  return {
    tabs,
    activeTabId: tabs.find((entry) => entry.active)?.tabId ?? null,
    ...(selected !== undefined && { tabId: selected }),
  };
}

async function groupCommand(session, { action, name, isolated, groupId }) {
  if (action === "list") return { groups: await session.listTabGroups() };
  if (action === "create") {
    requireInput(name !== undefined, "name is required to create a tab group");
    return { group: await session.createTabGroup(name, { isolated }) };
  }
  requireInput(groupId !== undefined, "groupId is required");
  const method = {
    close: "closeTabGroup",
    handoff: "handoffGroup",
    resume: "resumeGroup",
  }[action];
  await session[method](groupId);
  return { ok: true, groupId };
}

async function tabOperation(target, name, args, images, remote) {
  switch (name) {
    case "preview_status":
      return target.status();
    case "preview_snapshot":
      return snapshotData(await target.snapshot(args), images);
    case "preview_screenshot": {
      const { type = "png", fullPage = false, ...opts } = args;
      const buffer = await target.screenshot({ type, fullPage, ...opts });
      const mimeType = "image/" + type;
      images.push(imageBlock(buffer.toString("base64"), mimeType));
      return { mimeType, bytes: buffer.length, fullPage };
    }
    case "preview_navigate": {
      const { url, ...opts } = args;
      const result = await target.navigate(url, opts);
      return {
        ok: true,
        url: remote ? result.url : target.activeTabId ? target.page.url() : null,
      };
    }
    case "preview_history": {
      const { action, ...opts } = args;
      const method = { back: "goBack", forward: "goForward", reload: "reload" }[
        action
      ];
      const result = await target[method](opts);
      return {
        ok: true,
        url: remote ? result.url : target.activeTabId ? target.page.url() : null,
      };
    }
    case "preview_wait_for": {
      const { resume, timeoutMs, ...conditions } = args;
      await target.waitFor(conditions, { resume, timeoutMs });
      return { ok: true };
    }
    case "preview_act": {
      const { action, resume, timeoutMs, ...input } = args;
      const result = await target.act(
        { type: action, ...input },
        { resume, timeoutMs },
      );
      return { ok: true, action, ...(result !== undefined && { result }) };
    }
    case "preview_evaluate": {
      const { expression, ...opts } = args;
      const value = await target.evaluate(expression, opts);
      return {
        hasValue: value !== undefined,
        value: value === undefined ? null : value,
      };
    }
    case "preview_dialog": {
      const { accept = true, ...opts } = args;
      await target.handleDialog({ accept, ...opts });
      return { ok: true, accept };
    }
    case "preview_viewport": {
      const { colorScheme, resume, ...size } = args;
      const resize = Object.keys(size).length > 0;
      requireInput(
        resize || colorScheme !== undefined,
        "Specify a viewport or colorScheme",
      );
      const result = {};
      if (resize) result.viewport = await target.resize(size, { resume });
      if (colorScheme !== undefined) {
        await target.setAppearance(colorScheme, { resume });
        result.colorScheme = colorScheme;
      }
      return result;
    }
    case "preview_handoff":
      await target[args.action]();
      return { ok: true, action: args.action, status: await target.status() };
  }
}

export function createPreviewMcpServer(options) {
  const backends = ["browser", "browserOptions", "client", "clientOptions"];
  requireInput(
    isObject(options) &&
      backends.filter((key) => options[key] !== undefined).length === 1,
    "Configure exactly one of browser, browserOptions, client, or clientOptions",
  );
  const backend = backends.find((key) => options[key] !== undefined);
  const supplied = options[backend];
  if (backend === "browser")
    requireInput(supplied instanceof PreviewBrowser, "Invalid browser");
  else if (backend === "client")
    requireInput(supplied instanceof PreviewClient, "Invalid client");
  else requireInput(isObject(supplied), "Invalid " + backend);
  if (backend === "browserOptions")
    requireInput(
      typeof supplied.profileRoot === "string" &&
        supplied.profileRoot.length > 0,
      "browserOptions.profileRoot is required",
    );
  const {
    name = "trackjob-preview-sdk",
    version = packageVersion,
    instructions,
  } = options;
  requireInput(
    typeof name === "string" &&
      name.length &&
      typeof version === "string" &&
      version.length &&
      (instructions === undefined || typeof instructions === "string"),
    "Invalid MCP server information",
  );

  const ownsBrowser = backend === "browserOptions";
  const browser = ownsBrowser
    ? new PreviewBrowser(options.browserOptions)
    : options.browser;
  const requests =
    backend === "clientOptions" ? new AbortController() : undefined;
  let client = options.client;
  if (requests) {
    const { fetch = globalThis.fetch, ...config } = options.clientOptions;
    client = new PreviewClient({
      ...config,
      fetch(url, init) {
        const signal = init.signal
          ? AbortSignal.any([init.signal, requests.signal])
          : requests.signal;
        return fetch(url, { ...init, signal });
      },
    });
  }
  const remote = client !== undefined;
  const token = client?.token;
  const redact =
    typeof token === "string" && token.length
      ? (value) => value.replaceAll(token, "[redacted]")
      : (value) => value;
  const listSessions = () => (remote ? client.list() : browser.list());
  const listWorkspaces = () =>
    remote ? client.listWorkspaces() : browser.listSavedWorkspaces();
  let defaultSessionId, defaultWorkspaceKey, closing;
  const transports = new Set();

  function selectDefault({ id, key }) {
    defaultSessionId = id;
    defaultWorkspaceKey = key;
  }

  async function resolveSession(idOrKey) {
    // A local lookup needs no page inspection. The remote list resolves keys
    // without changing the HTTP client's ID-based API.
    const sessions = await listSessions();
    let found;
    if (idOrKey !== undefined) {
      found =
        sessions.find(({ id }) => id === idOrKey) ??
        sessions.find(({ key }) => key === idOrKey);
    } else {
      found = sessions.find(({ id }) => id === defaultSessionId);
      if (!found && sessions.length === 1) {
        found = sessions[0];
        selectDefault(found);
      }
      if (!found && sessions.length > 1) {
        const candidates = sessions.map(({ id, key }) => ({ id, key }));
        const error = new BrowserInvalidInputError(
          "Multiple live sessions. Provide sessionId as an ID or workspace key.",
        );
        error.details = { sessions: candidates };
        throw error;
      }
    }
    if (!found) throw new BrowserSessionNotFoundError(idOrKey);
    return remote ? client.session(found.id) : found;
  }

  async function runTool(name, args, images) {
    switch (name) {
      case "preview_workspace_list":
        return { workspaces: await listWorkspaces() };
      case "preview_session_open":
      case "preview_workspace_clone": {
        const { key, sourceKey, targetKey, ...opts } = args;
        const host = client ?? browser;
        const session =
          name === "preview_session_open"
            ? await host.open(key, opts)
            : await host.cloneWorkspace(sourceKey, targetKey);
        const status = await session.status();
        selectDefault(status);
        return { session: status };
      }
      case "preview_workspace_delete": {
        const { key } = args;
        const deletedDefault =
          key === defaultWorkspaceKey ? defaultSessionId : undefined;
        await (client ?? browser).deleteWorkspace(key);
        if (deletedDefault !== undefined && deletedDefault === defaultSessionId)
          selectDefault({});
        return { ok: true, key };
      }
    }

    const { sessionId, ...opts } = args;
    const session = await resolveSession(sessionId);
    switch (name) {
      case "preview_session_close":
        await session.close();
        if (session.id === defaultSessionId) selectDefault({});
        return { ok: true, sessionId: session.id };
      case "preview_tabs":
        return tabCommand(session, opts);
      case "preview_tab_groups":
        return groupCommand(session, opts);
      case "preview_parallel": {
        const { tasks, maxConcurrency } = opts;
        // The outer tabId is the sole tab target for a positional batch call.
        for (const task of tasks) {
          requireInput(
            !task.args?.some(
              (arg) => isObject(arg) && Object.hasOwn(arg, "tabId"),
            ),
            "Specify tabId on the batch task, outside its positional arguments",
          );
        }
        const results = await session.parallel(tasks, { maxConcurrency });
        return {
          results: results.map((value, i) =>
            tasks[i].method === "snapshot"
              ? snapshotData(value, images)
              : (value ?? null),
          ),
        };
      }
      case "preview_state": {
        const { action, metadata } = opts;
        if (action === "set_metadata") {
          requireInput(
            metadata !== undefined,
            "metadata is required for set_metadata",
          );
          await session.setMetadata(metadata);
        } else await session.saveState();
        return {
          ok: true,
          action,
          ...(action === "set_metadata" && { metadata }),
        };
      }
      default: {
        const { tabId, ...args } = opts;
        return tabOperation(
          tabId === undefined ? session : session.tab(tabId),
          name,
          args,
          images,
          remote,
        );
      }
    }
  }

  async function handleMessage(message) {
    if (
      !isObject(message) ||
      message.jsonrpc !== "2.0" ||
      typeof message.method !== "string" ||
      (message.id !== undefined &&
        typeof message.id !== "string" &&
        !Number.isFinite(message.id))
    ) {
      return rpcError(null, -32600, "Invalid Request");
    }
    const { id, method, params } = message;
    // This server has no notification handlers that schedule work or reply.
    if (id === undefined) return null;
    if (closing) return rpcError(id, -32603, "MCP server is closed");

    try {
      switch (method) {
        case "initialize":
          return success(id, {
            protocolVersion: MCP_PROTOCOL_VERSIONS.includes(
              params?.protocolVersion,
            )
              ? params.protocolVersion
              : MCP_PROTOCOL_VERSIONS[0],
            capabilities: {
              tools: { listChanged: false },
              resources: { listChanged: false },
            },
            serverInfo: { name, version },
            ...(instructions !== undefined && { instructions }),
          });
        case "ping":
          return success(id, {});
        case "tools/list":
          return success(id, { tools: MCP_TOOL_DEFINITIONS });
        case "tools/call": {
          const definition = isObject(params) && definitions.get(params.name);
          if (
            !definition ||
            (params.arguments !== undefined && !isObject(params.arguments))
          )
            return rpcError(
              id,
              -32602,
              "Expected a known tool name and object arguments",
            );
          try {
            const args = params.arguments ?? {};
            validateToolArguments(args, definition.inputSchema);
            const images = [];
            const value = await runTool(definition.name, args, images);
            return success(id, toolResult(value, images));
          } catch (error) {
            return success(id, toolError(error, redact));
          }
        }
        case "resources/list": {
          const sessions = await listSessions();
          return success(id, {
            resources: [
              ...resources.map((resource) => ({ ...resource })),
              ...sessions.map(({ id, key }) => ({
                uri: "preview://sessions/" + encodeURIComponent(id) + "/status",
                name: "Session status: " + key,
                mimeType: "application/json",
              })),
            ],
          });
        }
        case "resources/templates/list":
          return success(id, {
            resourceTemplates: [
              {
                uriTemplate: statusUri,
                name: "Session status",
                description:
                  "Read status for a live session by its URL-encoded ID.",
                mimeType: "application/json",
              },
            ],
          });
        case "resources/read": {
          const uri = isObject(params) && params.uri;
          if (typeof uri !== "string")
            return rpcError(id, -32602, "Expected a resource URI");
          let data;
          if (uri === resources[0].uri)
            data = { workspaces: await listWorkspaces() };
          else if (uri === resources[1].uri) {
            const sessions = remote
              ? await client.list()
              : await Promise.all(browser.list().map((s) => s.status()));
            data = { sessions };
          } else {
            const match = /^preview:\/\/sessions\/([^/]+)\/status$/.exec(uri);
            if (!match) return rpcError(id, -32002, "Resource not found");
            let sessionId;
            try {
              sessionId = decodeURIComponent(match[1]);
            } catch {
              return rpcError(
                id,
                -32602,
                "Malformed session ID in resource URI",
              );
            }
            const session = remote
              ? client.session(sessionId)
              : browser.get(sessionId);
            if (!session) return rpcError(id, -32002, "Resource not found");
            data = await session.status();
          }
          return success(id, {
            contents: [
              { uri, mimeType: "application/json", text: JSON.stringify(data) },
            ],
          });
        }
        default:
          return rpcError(id, -32601, "Method not found");
      }
    } catch (error) {
      if (error?.code === "SESSION_NOT_FOUND")
        return rpcError(id, -32002, "Resource not found");
      return rpcError(id, -32603, "Preview operation failed");
    }
  }

  return {
    tools: MCP_TOOL_DEFINITIONS,
    handleMessage,
    connectStdio(options) {
      if (closing) throw new BrowserInvalidInputError("MCP server is closed");
      const transport = bindStdio(handleMessage, options);
      transports.add(transport);
      const remove = () => transports.delete(transport);
      void transport.closed.then(remove, remove);
      return transport;
    },
    close({ closeBrowser = ownsBrowser } = {}) {
      closing ??= Promise.resolve().then(async () => {
        requests?.abort();
        const results = await Promise.allSettled([
          ...Array.from(transports, (transport) => transport.close()),
          ...(browser && closeBrowser ? [browser.close()] : []),
        ]);
        const rejected = results.find(({ status }) => status === "rejected");
        if (rejected) throw rejected.reason;
      });
      return closing;
    },
  };
}
