import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { PassThrough, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { PreviewBrowser, BrowserInvalidInputError } from "../src/index.mjs";
import { PreviewClient } from "../src/client.mjs";
import { startPreviewServer } from "../src/server.mjs";
import {
  createPreviewMcpServer,
  MCP_PROTOCOL_VERSIONS,
  MCP_TOOL_DEFINITIONS,
} from "trackjob-preview-sdk/mcp";
import { parseMcpCliArgs } from "../src/mcp-cli.mjs";
import { fixtureSite } from "./fixture.mjs";

function rpc(method, params, id = 1) {
  return {
    jsonrpc: "2.0",
    id,
    method,
    ...(params === undefined ? {} : { params }),
  };
}

function invoke(server) {
  const request = (method, params) => server.handleMessage(rpc(method, params));
  const call = (name, args) =>
    request("tools/call", { name: "preview_" + name, arguments: args });
  const result = async (name, args) => {
    const response = await call(name, args);
    assert.ok(response.result, JSON.stringify(response));
    assert.equal(
      response.result.isError,
      undefined,
      JSON.stringify(response.result),
    );
    const { structuredContent, content } = response.result;
    assert.deepEqual(JSON.parse(content[0].text), structuredContent);
    assert.ok(
      structuredContent &&
        typeof structuredContent === "object" &&
        !Array.isArray(structuredContent),
    );
    return response.result;
  };
  const tool = async (name, args) =>
    (await result(name, args)).structuredContent;
  const error = async (code, name, args) => {
    const response = await call(name, args);
    assert.equal(response.result?.isError, true, JSON.stringify(response));
    const info = response.result.structuredContent.error;
    assert.equal(info.code, code, JSON.stringify(info));
    assert.deepEqual(JSON.parse(response.result.content[0].text), {
      error: info,
    });
    return info;
  };
  const read = async (uri) => {
    const response = await request("resources/read", { uri });
    assert.equal(response.result.contents[0].uri, uri);
    assert.equal(response.result.contents[0].mimeType, "application/json");
    return JSON.parse(response.result.contents[0].text);
  };
  return { request, call, result, tool, error, read };
}

function settings({ dir, url, uploadRoot, executablePath }) {
  return {
    profileRoot: join(dir, "profiles"),
    isolation: "context",
    uploadRoot,
    allowedOrigins: [url],
    timeoutMs: 5000,
    launchOptions: { executablePath, headless: true },
  };
}

test("validates backends and handles MCP discovery and JSON-RPC errors", async () => {
  for (const config of [
    undefined,
    {},
    { browser: null },
    { browserOptions: {}, clientOptions: {} },
  ])
    assert.throws(
      () => createPreviewMcpServer(config),
      BrowserInvalidInputError,
    );
  const server = createPreviewMcpServer({
    browserOptions: { profileRoot: "./profiles" },
    name: "preview-test",
    version: "test-version",
    instructions: "Use a fixture.",
  });
  try {
    const { request, error } = invoke(server);
    for (const protocolVersion of [
      ...MCP_PROTOCOL_VERSIONS,
      "unknown",
      undefined,
    ]) {
      const { result } = await request("initialize", { protocolVersion });
      assert.deepEqual(result, {
        protocolVersion: MCP_PROTOCOL_VERSIONS.includes(protocolVersion)
          ? protocolVersion
          : MCP_PROTOCOL_VERSIONS[0],
        capabilities: {
          tools: { listChanged: false },
          resources: { listChanged: false },
        },
        serverInfo: { name: "preview-test", version: "test-version" },
        instructions: "Use a fixture.",
      });
    }
    assert.deepEqual(await server.handleMessage(rpc("ping", undefined, 0)), {
      jsonrpc: "2.0",
      id: 0,
      result: {},
    });
    assert.deepEqual(
      await server.handleMessage(rpc("ping", undefined, "ping")),
      { jsonrpc: "2.0", id: "ping", result: {} },
    );
    for (const method of [
      "notifications/initialized",
      "notifications/cancelled",
      "tools/call",
      "unknown",
    ])
      assert.equal(
        await server.handleMessage({ jsonrpc: "2.0", method }),
        null,
      );
    for (const value of [
      [],
      null,
      42,
      {},
      { jsonrpc: "1.0", method: "ping", id: 1 },
      { jsonrpc: "2.0", method: true, id: 1 },
      ...[null, true, {}, [], Infinity].map((id) => rpc("ping", undefined, id)),
    ]) {
      const response = await server.handleMessage(value);
      assert.equal(response.error.code, -32600);
      assert.equal(response.id, null);
    }
    assert.equal((await request("other")).error.code, -32601);
    for (const params of [
      null,
      [],
      {},
      { name: "unknown" },
      ...[[], null, 3].map((args) => ({
        name: "preview_status",
        arguments: args,
      })),
    ])
      assert.equal((await request("tools/call", params)).error.code, -32602);
    assert.ok(
      (await error("INVALID_INPUT", "session_open")).message.includes("key"),
    );
    assert.equal((await request("resources/read", {})).error.code, -32602);
    assert.equal(
      (await request("resources/read", { uri: "preview://invalid" })).error
        .code,
      -32002,
    );
    assert.equal(
      (
        await request("resources/read", {
          uri: "preview://sessions/%aa/status",
        })
      ).error.code,
      -32602,
    );
    const { tools } = (await request("tools/list")).result;
    assert.equal(tools, server.tools);
    assert.equal(tools, MCP_TOOL_DEFINITIONS);
    assert.equal(new Set(tools.map(({ name }) => name)).size, 20);
    assert.ok(
      tools.every((tool) => Object.isFrozen(tool.inputSchema.properties)),
    );
    assert.deepEqual(
      (await request("resources/list")).result.resources.map(({ uri }) => uri),
      ["preview://workspaces", "preview://sessions"],
    );
    assert.equal(
      (await request("resources/templates/list")).result.resourceTemplates[0]
        .uriTemplate,
      "preview://sessions/{sessionId}/status",
    );
    assert.ok(
      (await error("SESSION_NOT_FOUND", "status")).hint.includes(
        "preview_session_open",
      ),
    );
  } finally {
    await server.close();
  }
  assert.equal((await server.handleMessage(rpc("ping"))).error.code, -32603);
});

test("stdio handles UTF-8 fragments, CRLF, malformed and oversized frames, and EOF", async () => {
  const input = new PassThrough();
  let stdout = "";
  const output = new Writable({
    write(chunk, _encoding, callback) {
      setImmediate(() => {
        stdout += chunk.toString();
        callback();
      });
    },
  });
  const server = createPreviewMcpServer({
    browserOptions: { profileRoot: "./profiles" },
  });
  const transport = server.connectStdio({ input, output, maxMessageBytes: 96 });
  const utf8 = Buffer.from(JSON.stringify(rpc("ping", undefined, "📷")));
  const split = utf8.indexOf(Buffer.from("📷")) + 2;
  input.write(utf8.subarray(0, split));
  input.write(utf8.subarray(split));
  input.write("\r\n\n\t\r\n{broken\n[]\n");
  input.write(Buffer.from([0xff, 0x0a]));
  input.write("x".repeat(128));
  input.end(
    "xxxx\n" +
      JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) +
      "\n" +
      JSON.stringify(rpc("ping", undefined, "last")),
  );
  await transport.closed;
  await transport.close();
  await server.close();
  const frames = stdout
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.deepEqual(
    frames.map(({ id, error }) => [id, error?.code]),
    [
      ["📷", undefined],
      [null, -32700],
      [null, -32600],
      [null, -32700],
      [null, -32600],
      ["last", undefined],
    ],
  );
});

test("stdio keeps serving pings during an operation and can detach an idle transport", async () => {
  const pending = Promise.withResolvers();
  const remote = new PreviewClient({
    baseUrl: "http://localhost",
    fetch: () => pending.promise,
  });
  const server = createPreviewMcpServer({ client: remote });
  const input = new PassThrough();
  const output = new PassThrough();
  const line = once(output, "data");
  const transport = server.connectStdio({ input, output });
  input.write(
    JSON.stringify(rpc("resources/list")) +
      "\n" +
      JSON.stringify(rpc("ping", undefined, 2)) +
      "\n",
  );
  assert.deepEqual(JSON.parse((await line)[0]), {
    jsonrpc: "2.0",
    id: 2,
    result: {},
  });
  await transport.close();
  pending.resolve(Response.json({ sessions: [] }));
  await server.close();
  assert.equal(input.destroyed, false);
  assert.equal(output.destroyed, false);
});

test(
  "local MCP covers all tools, resources, targeting, and recoverable errors",
  { timeout: 45000 },
  async (t) => {
    const site = await fixtureSite(t);
    const { url, dir, file } = site;
    const browser = new PreviewBrowser({
      ...settings(site),
      urlPolicy: (href) => !href.endsWith("/blocked"),
    });
    const server = createPreviewMcpServer({ browser });
    const { tool, request, error, result, read } = invoke(server);
    try {
      assert.deepEqual(await tool("workspace_list"), { workspaces: [] });
      const only = await browser.open("first");
      assert.equal((await tool("status")).id, only.id);
      const other = await browser.open("other");
      assert.equal((await tool("status")).id, only.id);
      const { session } = await tool("session_open", {
        key: "demo",
        metadata: { start: 1 },
      });
      assert.equal((await tool("status")).id, session.id);
      assert.equal((await tool("status", { sessionId: "other" })).id, other.id);
      assert.deepEqual(await tool("session_close"), {
        ok: true,
        sessionId: session.id,
      });
      const ambiguous = await error("INVALID_INPUT", "status");
      assert.deepEqual(ambiguous.details.sessions, [
        { id: only.id, key: "first" },
        { id: other.id, key: "other" },
      ]);
      await tool("session_close", { sessionId: other.id });
      assert.equal((await tool("status")).id, only.id);
      const { session: live } = await tool("session_open", {
        key: "demo",
        isolation: "context",
        viewport: { preset: "iphone-se" },
        timeoutMs: 5000,
      });
      const primary = live.activeTabId;
      const { url: firstUrl } = await tool("navigate", { url });
      assert.equal(firstUrl, url + "/");
      assert.deepEqual(
        await tool("navigate", { url: url + "/two", tabId: primary }),
        { ok: true, url: url + "/two" },
      );
      for (const [action, path] of [
        ["back", "/"],
        ["forward", "/two"],
        ["reload", "/two"],
      ])
        assert.deepEqual(await tool("history", { action, tabId: primary }), {
          ok: true,
          url: url + path,
        });
      assert.deepEqual(
        await tool("wait_for", { selector: "#button", tabId: primary }),
        { ok: true },
      );
      assert.match(
        (
          await error("TIMEOUT", "wait_for", {
            selector: "#missing",
            timeoutMs: 50,
          })
        ).hint,
        /retrying/,
      );
      for (const denied of ["https://outside.invalid/", url + "/blocked"])
        assert.match(
          (await error("POLICY_VIOLATION", "navigate", { url: denied })).hint,
          /allowed URL/,
        );
      assert.deepEqual(await tool("evaluate", { expression: "undefined" }), {
        hasValue: false,
        value: null,
      });
      assert.deepEqual(await tool("evaluate", { expression: "[1,2]" }), {
        hasValue: true,
        value: [1, 2],
      });

      const snapshot = await result("snapshot", {
        tabId: primary,
        includeImage: true,
        maxElements: 40,
        imageFormat: "jpeg",
      });
      const {
        structuredContent: snap,
        content: [text, image],
      } = snapshot;
      assert.equal(snap.hasImage, true);
      assert.equal(snap.imageMimeType, "image/jpeg");
      assert.ok(snap.width > 0 && snap.height > 0);
      assert.equal(image.type, "image");
      assert.equal(image.mimeType, "image/jpeg");
      assert.equal(Buffer.from(image.data, "base64").readUInt16BE(0), 0xffd8);
      assert.ok(!("image" in snap));
      assert.ok(!text.text.includes(image.data));
      const old = snap.elements.find(({ name }) => name === "Run").ref;
      await tool("snapshot", { tabId: primary });
      const stale = await error("STALE_REF", "act", {
        action: "click",
        locator: "aria-ref=" + old,
        tabId: primary,
      });
      assert.match(stale.hint, /preview_snapshot/);
      assert.deepEqual(
        await tool("act", {
          action: "select",
          selector: "#choice",
          values: "Beta",
        }),
        { ok: true, action: "select", result: ["b"] },
      );
      await tool("act", {
        action: "type",
        selector: "#name",
        text: "hi",
        clear: true,
      });
      await tool("act", { action: "press", selector: "#name", key: " " });
      await tool("act", {
        action: "press",
        selector: "#name",
        key: "KeyA",
        modifiers: ["Shift"],
      });
      assert.equal(
        (
          await tool("evaluate", {
            expression: "document.querySelector('#name').value",
          })
        ).value,
        "hi A",
      );
      await error("INVALID_INPUT", "act", {
        action: "press",
        key: "a",
        modifiers: ["Ctrl"],
      });
      await error("INVALID_INPUT", "session_open", { key: "   " });
      await tool("act", { action: "hover", selector: "#button" });
      await tool("act", { action: "click", selector: "#button" });
      await tool("act", { action: "scroll", deltaX: 0, deltaY: 20 });
      await tool("act", {
        action: "drag",
        source: "#button",
        target: { x: 10, y: 10 },
        steps: 2,
      });
      const outside = join(dir, "outside.txt");
      await writeFile(outside, "outside");
      await error("POLICY_VIOLATION", "act", {
        action: "upload",
        selector: "#file",
        paths: [outside],
      });
      await tool("act", { action: "upload", selector: "#file", paths: [file] });
      assert.equal(
        (
          await tool("evaluate", {
            expression: "document.querySelector('#file').files[0].name",
          })
        ).value,
        "sample.txt",
      );
      await error("INVALID_INPUT", "screenshot", { savePath: outside });
      const screen = await result("screenshot", {
        tabId: primary,
        fullPage: true,
      });
      assert.equal(screen.content[1].mimeType, "image/png");
      const bytes = Buffer.from(screen.content[1].data, "base64");
      assert.equal(bytes.subarray(1, 4).toString(), "PNG");
      assert.deepEqual(screen.structuredContent, {
        mimeType: "image/png",
        bytes: bytes.length,
        fullPage: true,
      });

      const { group } = await tool("tab_groups", {
        action: "create",
        name: "private",
        isolated: true,
      });
      assert.equal(group.isolated, true);
      const { tabId: second, activeTabId } = await tool("tabs", {
        action: "new",
        groupId: group.groupId,
        activate: false,
        url,
      });
      assert.equal(activeTabId, primary);
      assert.equal(
        (await tool("status", { tabId: second })).activeTabId,
        second,
      );
      assert.equal(
        (await tool("tabs", { action: "select", tabId: primary })).tabId,
        primary,
      );
      assert.equal((await tool("tabs", { action: "list" })).tabs.length, 2);
      assert.equal(
        (await tool("tab_groups", { action: "list" })).groups.length,
        2,
      );
      const tasks = [
        {
          tabId: primary,
          method: "evaluate",
          args: [
            "localStorage.setItem('mcp','primary'); localStorage.getItem('mcp')",
          ],
        },
        {
          tabId: second,
          method: "evaluate",
          args: ["localStorage.getItem('mcp')"],
        },
      ];
      assert.deepEqual(await tool("parallel", { tasks, maxConcurrency: 2 }), {
        results: ["primary", null],
      });
      await error("INVALID_INPUT", "parallel", {
        tasks: [
          {
            tabId: primary,
            method: "evaluate",
            args: ["1", { tabId: second }],
          },
        ],
      });
      assert.match(
        (
          await error("DIALOG_PENDING", "evaluate", {
            expression: "window.answer = prompt('value')",
            tabId: second,
          })
        ).hint,
        /preview_dialog/,
      );
      assert.equal(
        (await tool("status", { tabId: second })).pendingDialog.type,
        "prompt",
      );
      assert.deepEqual(
        await tool("dialog", { promptText: "accepted", tabId: second }),
        { ok: true, accept: true },
      );
      assert.equal(
        (await tool("evaluate", { expression: "window.answer", tabId: second }))
          .value,
        "accepted",
      );
      assert.equal(
        (await tool("handoff", { action: "handoff", tabId: second })).status
          .paused,
        true,
      );
      assert.match(
        (
          await error("SESSION_PAUSED", "evaluate", {
            expression: "1",
            tabId: second,
          })
        ).hint,
        /preview_handoff/,
      );
      assert.equal(
        (await tool("handoff", { action: "resume", tabId: second })).status
          .paused,
        false,
      );
      await tool("tab_groups", { action: "handoff", groupId: group.groupId });
      assert.equal((await tool("status", { tabId: second })).paused, true);
      await tool("tab_groups", { action: "resume", groupId: group.groupId });
      assert.equal((await tool("status", { tabId: second })).paused, false);
      assert.deepEqual(
        await tool("viewport", {
          tabId: second,
          width: 480,
          height: 640,
          colorScheme: "dark",
        }),
        { viewport: { width: 480, height: 640 }, colorScheme: "dark" },
      );
      assert.equal(
        (await tool("tabs", { action: "select", tabId: second })).activeTabId,
        second,
      );
      assert.equal(
        (await tool("tabs", { action: "close", tabId: second })).activeTabId,
        primary,
      );
      await tool("tab_groups", { action: "close", groupId: group.groupId });

      await tool("state", {
        action: "set_metadata",
        metadata: { label: "mcp" },
      });
      await tool("state", { action: "save" });
      assert.equal(
        (await read("preview://workspaces")).workspaces.find(
          ({ key }) => key === "demo",
        ).active,
        true,
      );
      assert.ok(
        (await tool("workspace_list")).workspaces.some(
          ({ key, active }) => key === "other" && !active,
        ),
      );
      assert.equal((await read("preview://sessions")).sessions.length, 2);
      const uri =
        "preview://sessions/" + encodeURIComponent(live.id) + "/status";
      assert.ok(
        (await request("resources/list")).result.resources.some(
          (entry) => entry.uri === uri,
        ),
      );
      assert.deepEqual((await read(uri)).metadata, { label: "mcp" });
      const { session: clone } = await tool("workspace_clone", {
        sourceKey: "demo",
        targetKey: "copy",
      });
      assert.equal((await tool("status")).id, clone.id);
      assert.deepEqual(clone.metadata, { label: "mcp" });
      assert.deepEqual(await tool("workspace_delete", { key: "copy" }), {
        ok: true,
        key: "copy",
      });
      await error("INVALID_INPUT", "status");
      await tool("session_close", { sessionId: "first" });
      assert.equal((await tool("status")).id, live.id);
      await tool("workspace_delete", { key: "demo" });
      assert.equal(
        (await request("resources/read", { uri })).error.code,
        -32002,
      );
      await tool("workspace_delete", { key: "other" });
      await tool("workspace_delete", { key: "first" });
      assert.deepEqual(await tool("workspace_list"), { workspaces: [] });

      await tool("session_open", { key: "survivor" });
      await server.close();
      assert.ok(browser.getByKey("survivor"));
    } finally {
      await server.close();
      await browser.close();
    }
  },
);

test(
  "remote MCP uses HTTP policies, workspace keys, tab scope, and independent lifetimes",
  { timeout: 45000 },
  async (t) => {
    const site = await fixtureSite(t);
    const token = "remote-mcp-test-secret";
    const host = await startPreviewServer({
      browserOptions: settings(site),
      token,
    });
    const clientOptions = { baseUrl: host.url, token };
    const client = new PreviewClient(clientOptions);
    const server = createPreviewMcpServer({ clientOptions });
    const { tool, error, result, read, request } = invoke(server);
    const { url, dir } = site;
    try {
      const one = await client.open("outside");
      assert.equal((await tool("status")).id, one.id);
      const { session } = await tool("session_open", {
        key: "remote",
        viewport: "desktop",
      });
      const primary = session.activeTabId;
      assert.equal(
        (await tool("status", { sessionId: "remote" })).id,
        session.id,
      );
      assert.equal((await tool("status")).id, session.id);
      assert.equal(
        (await tool("navigate", { url, sessionId: "remote" })).url,
        url + "/",
      );
      assert.equal(
        (await tool("history", { action: "reload" })).url,
        url + "/",
      );
      await tool("wait_for", { text: "Run", tabId: primary });
      await tool("act", {
        action: "fill",
        selector: "#name",
        value: "remote",
        tabId: primary,
      });
      assert.equal(
        (
          await tool("evaluate", {
            expression: "document.querySelector('#name').value",
          })
        ).value,
        "remote",
      );
      await error("POLICY_VIOLATION", "navigate", {
        url: "https://outside.invalid/",
      });
      await error("POLICY_VIOLATION", "act", {
        action: "upload",
        selector: "#file",
        paths: [dir],
      });
      await error("INVALID_INPUT", "screenshot", {
        savePath: join(dir, "screenshot.png"),
      });
      const snap = await result("snapshot", { includeImage: true });
      assert.equal(snap.content[1].type, "image");
      assert.ok(!snap.content[0].text.includes(snap.content[1].data));
      const shot = await result("screenshot", { type: "jpeg", quality: 55 });
      assert.equal(shot.content[1].mimeType, "image/jpeg");

      const { group } = await tool("tab_groups", {
        action: "create",
        name: "isolated",
        isolated: true,
      });
      const { tabId } = await tool("tabs", {
        action: "new",
        url,
        groupId: group.groupId,
        activate: false,
      });
      assert.equal(
        (await tool("tabs", { action: "list" })).activeTabId,
        primary,
      );
      assert.deepEqual(
        await tool("parallel", {
          tasks: [{ tabId, method: "evaluate", args: ["2 + 3"] }],
        }),
        { results: [5] },
      );
      assert.equal(
        (
          await tool("viewport", {
            tabId,
            preset: "pixel-7",
            colorScheme: "dark",
          })
        ).colorScheme,
        "dark",
      );
      await error("DIALOG_PENDING", "evaluate", {
        expression: "alert('remote')",
        tabId,
      });
      await tool("dialog", { accept: false, tabId });
      await tool("handoff", { action: "handoff", tabId });
      await error("SESSION_PAUSED", "act", {
        action: "click",
        selector: "#button",
        tabId,
      });
      await tool("handoff", { action: "resume", tabId });
      await tool("tabs", { action: "select", tabId });
      await tool("tabs", { action: "close", tabId });
      await tool("tab_groups", { action: "close", groupId: group.groupId });
      await tool("state", {
        action: "set_metadata",
        metadata: { remote: true },
      });
      await tool("state", { action: "save" });

      const uri =
        "preview://sessions/" + encodeURIComponent(session.id) + "/status";
      assert.ok(
        (await request("resources/list")).result.resources.some(
          (entry) => entry.uri === uri,
        ),
      );
      assert.deepEqual((await read(uri)).metadata, { remote: true });
      assert.equal((await read("preview://sessions")).sessions.length, 2);
      assert.equal((await read("preview://workspaces")).workspaces.length, 2);
      assert.equal((await tool("workspace_list")).workspaces.length, 2);
      const { session: clone } = await tool("workspace_clone", {
        sourceKey: "remote",
        targetKey: "remote-copy",
      });
      assert.equal((await tool("status")).id, clone.id);
      await tool("workspace_delete", { key: "remote-copy" });
      await error("INVALID_INPUT", "status");
      await tool("session_close", { sessionId: "remote" });
      assert.equal(
        (await request("resources/read", { uri })).error.code,
        -32002,
      );
      await server.close({ closeBrowser: true });
      assert.deepEqual(await client.health(), { ok: true });
      assert.equal((await one.status()).id, one.id);
    } finally {
      await server.close();
      await host.close();
    }
  },
);

test("SDK error payloads cannot echo the remote bearer token", async () => {
  const token = "private-bearer";
  const server = createPreviewMcpServer({
    clientOptions: {
      baseUrl: "http://localhost",
      token,
      fetch: async (_url, { headers }) => {
        assert.equal(headers.Authorization, "Bearer " + token);
        return Response.json(
          {
            error: {
              code: "POLICY_VIOLATION",
              message: token,
              details: { [token]: token },
            },
          },
          { status: 403 },
        );
      },
    },
  });
  try {
    const { call } = invoke(server);
    const response = await call("workspace_list");
    assert.equal(
      response.result.structuredContent.error.code,
      "POLICY_VIOLATION",
    );
    assert.ok(!JSON.stringify(response).includes(token));
  } finally {
    await server.close();
  }
});

const bin = fileURLToPath(
  new URL("../bin/preview-sdk-mcp.mjs", import.meta.url),
);
const env = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !key.startsWith("PREVIEW_")),
);

test("MCP CLI validates settings, handles help/version and keeps secrets out of diagnostics", () => {
  const local = parseMcpCliArgs(
    [
      "--profile-root",
      "/selected",
      "--allowed-origins",
      "https://one.test, https://two.test",
      "--viewport",
      "ipad-mini",
      "--timeout-ms",
      "0",
    ],
    {
      PREVIEW_PROFILE_ROOT: "/ignored",
      PREVIEW_ISOLATION: "context",
      PREVIEW_CHROMIUM: "/chromium",
      PREVIEW_VIEWER_TIMEOUT_MS: "123",
    },
  ).browserOptions;
  assert.equal(local.profileRoot, "/selected");
  assert.equal(local.isolation, "context");
  assert.deepEqual(local.allowedOrigins, [
    "https://one.test",
    "https://two.test",
  ]);
  assert.equal(local.launchOptions.executablePath, "/chromium");
  assert.equal(local.viewport, "ipad-mini");
  assert.equal(local.timeoutMs, 0);
  assert.equal(local.viewerTimeoutMs, 123);
  assert.equal(parseMcpCliArgs([]).browserOptions.profileRoot, "./profiles");

  const token = "mcp-cli-secret";
  const remote = parseMcpCliArgs(
    ["--server-url", "https://one.test/api", "--request-timeout-ms", "123"],
    {
      PREVIEW_URL: "https://ignored.test",
      PREVIEW_TOKEN: token,
    },
  ).clientOptions;
  assert.deepEqual(remote, {
    baseUrl: "https://one.test/api",
    token,
    timeoutMs: 123,
  });
  assert.equal(
    parseMcpCliArgs([], { PREVIEW_URL: "http://one.test" }).clientOptions.token,
    undefined,
  );

  for (const [flag, value] of [
    ["isolation", "bad"],
    ["viewport", "bad"],
    ["timeout-ms", "-1"],
    ["viewer-timeout-ms", "0"],
    ["allowed-origins", ", ,"],
    ["server-url", "/somewhere"],
  ])
    assert.throws(
      () => parseMcpCliArgs(["--" + flag, value]),
      new RegExp("--" + flag),
    );
  assert.throws(
    () =>
      parseMcpCliArgs(["--request-timeout-ms", "a"], {
        PREVIEW_URL: "https://one.test",
      }),
    /--request-timeout-ms/,
  );
  for (const [flag, pattern] of [
    ["-h", /PREVIEW_PROFILE_ROOT/],
    ["-v", /^0\.2\.0\s*$/],
  ]) {
    const child = spawnSync(process.execPath, [bin, flag], {
      env,
      encoding: "utf8",
      timeout: 10000,
    });
    assert.equal(child.status, 0, child.stderr);
    assert.match(child.stdout, pattern);
    assert.equal(child.stderr, "");
  }
  for (const args of [
    ["--token", token, "--unknown=" + token],
    ["--server-url", "https://user:" + token + "@one.test"],
    ["--token=" + token, "--server-url", token],
    ["--server-url", "https://one.test", "--token", token + "\n"],
  ]) {
    const child = spawnSync(process.execPath, [bin, ...args], {
      env: { ...env, PREVIEW_TOKEN: token },
      encoding: "utf8",
      timeout: 10000,
    });
    assert.equal(child.status, 1);
    assert.equal(child.stdout, "");
    assert.ok(child.stderr && !child.stderr.includes(token));
  }
});

async function exerciseCli(t, { args, environment = env, url, signal }) {
  const child = spawn(process.execPath, [bin, ...args], {
    env: environment,
    stdio: ["pipe", "pipe", "pipe"],
  });
  const closed = once(child, "close");
  t.after(async () => {
    child.kill("SIGKILL");
    await closed;
  });
  let stdout = "",
    stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => {
    stdout += chunk;
  });
  child.stderr.setEncoding("utf8").on("data", (chunk) => {
    stderr += chunk;
  });
  const lines = createInterface({ input: child.stdout })[
    Symbol.asyncIterator
  ]();
  const send = async (method, params, id) => {
    child.stdin.write(JSON.stringify(rpc(method, params, id)) + "\n");
    const item = await lines.next();
    assert.ok(!item.done, stderr);
    const frame = JSON.parse(item.value);
    assert.equal(frame.jsonrpc, "2.0");
    assert.equal(frame.id, id);
    assert.ok(frame.result && !frame.result.isError, JSON.stringify(frame));
    return frame.result;
  };
  assert.equal(
    (await send("initialize", { protocolVersion: MCP_PROTOCOL_VERSIONS[0] }, 1))
      .serverInfo.name,
    "trackjob-preview-sdk",
  );
  child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
  await send(
    "tools/call",
    { name: "preview_session_open", arguments: { key: "cli-test" } },
    2,
  );
  await send("tools/call", { name: "preview_navigate", arguments: { url } }, 3);
  const evaluation = await send(
    "tools/call",
    {
      name: "preview_evaluate",
      arguments: { expression: "document.title" },
    },
    4,
  );
  assert.equal(evaluation.structuredContent.value, "Local fixture");
  if (signal) child.kill(signal);
  else child.stdin.end();
  assert.deepEqual(await closed, [0, null], stderr);
  assert.equal(stderr, "");
  const frames = stdout
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.deepEqual(
    frames.map(({ id }) => id),
    [1, 2, 3, 4],
  );
  if (environment.PREVIEW_TOKEN)
    assert.ok(!stdout.includes(environment.PREVIEW_TOKEN));
}

test(
  "local MCP CLI serves real stdio and closes its browser on EOF",
  { timeout: 35000 },
  async (t) => {
    const site = await fixtureSite(t);
    const { url, dir, executablePath } = site;
    const args = [
      "--profile-root",
      join(dir, "cli-profiles"),
      "--allowed-origins",
      url,
      "--isolation",
      "context",
      ...(executablePath ? ["--chromium", executablePath] : []),
    ];
    await exerciseCli(t, { args, url });
    const browser = new PreviewBrowser({
      ...settings(site),
      profileRoot: join(dir, "cli-profiles"),
    });
    try {
      assert.ok(
        (await browser.listSavedWorkspaces()).some(
          ({ key }) => key === "cli-test",
        ),
      );
    } finally {
      await browser.close();
    }
  },
);

test(
  "remote MCP CLI exits cleanly on SIGTERM with stdin open",
  { timeout: 35000 },
  async (t) => {
    const site = await fixtureSite(t);
    const token = "mcp-stdio-bearer";
    const host = await startPreviewServer({
      browserOptions: settings(site),
      token,
    });
    try {
      await exerciseCli(t, {
        args: ["--server-url", host.url],
        environment: { ...env, PREVIEW_TOKEN: token },
        url: site.url,
        signal: "SIGTERM",
      });
      assert.equal(host.browser.getByKey("cli-test").key, "cli-test");
    } finally {
      await host.close();
    }
  },
);

test(
  "remote CLI aborts in-flight HTTP fetches on SIGTERM",
  { timeout: 10000 },
  async (t) => {
    const entered = Promise.withResolvers();
    const disconnected = Promise.withResolvers();
    const host = createServer((_request, response) => {
      response.once("close", disconnected.resolve);
      entered.resolve();
    });
    host.listen(0, "127.0.0.1");
    await once(host, "listening");
    t.after(() => {
      host.closeAllConnections();
      return new Promise((resolve) => host.close(resolve));
    });
    const child = spawn(
      process.execPath,
      [
        bin,
        "--server-url",
        "http://127.0.0.1:" + host.address().port,
        "--request-timeout-ms",
        "0",
      ],
      { env, stdio: ["pipe", "pipe", "pipe"] },
    );
    const closed = once(child, "close");
    t.after(async () => {
      child.kill("SIGKILL");
      await closed;
    });
    let stdout = "",
      stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.setEncoding("utf8").on("data", (chunk) => {
      stderr += chunk;
    });

    child.stdin.write(JSON.stringify(rpc("resources/list")) + "\n");
    await entered.promise;
    child.kill("SIGTERM");
    await disconnected.promise;
    assert.deepEqual(await closed, [0, null], stderr);
    assert.equal(stdout, "");
    assert.equal(stderr, "");
  },
);
