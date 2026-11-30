import test from "node:test";
import assert from "node:assert/strict";
import { access, readFile, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { createServer } from "node:net";
import { PreviewBrowser } from "../src/index.mjs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  createPreviewHttpHandler,
  startPreviewServer,
} from "trackjob-preview-sdk/server";
import {
  PreviewClient,
  PreviewSdkError,
  BrowserActionError,
  BrowserControlInterrupted,
  BrowserInvalidInputError,
  BrowserPolicyError,
  BrowserSessionNotFoundError,
  BrowserSessionPausedError,
} from "trackjob-preview-sdk/client";
import { fixtureSite } from "./fixture.mjs";

const token = "test-secret";

async function setup(t, options) {
  const site = await fixtureSite(t);
  const service = await startPreviewServer({
    browserOptions: {
      profileRoot: join(site.dir, "profiles"),
      uploadRoot: site.uploadRoot,
      allowedOrigins: [site.url],
      timeoutMs: 5000,
      launchOptions: { executablePath: site.executablePath },
    },
    token,
    basePath: "/preview",
    ...options,
  });
  t.after(() => service.close());
  const client = new PreviewClient({ baseUrl: service.url, token });
  return { ...site, service, client };
}

test("authentication, request limits, CORS and ownership", async (t) => {
  assert.throws(() => createPreviewHttpHandler({}), BrowserInvalidInputError);
  await assert.rejects(startPreviewServer(), BrowserInvalidInputError);
  let closes = 0;
  const service = await startPreviewServer({
    browser: {
      list: () => [],
      close() {
        closes++;
      },
    },
    allowUnauthenticated: true,
  });
  assert.deepEqual(
    await new PreviewClient({ baseUrl: service.url }).list(),
    [],
  );
  await service.close();
  assert.equal(closes, 0);

  const {
    client,
    service: { url },
  } = await setup(t, {
    maxBodyBytes: 128,
    corsOrigin: "https://viewer.example",
  });
  assert.deepEqual(await new PreviewClient({ baseUrl: url }).health(), {
    ok: true,
  });
  for (const auth of [undefined, "test-secrex"]) {
    await assert.rejects(
      new PreviewClient({ baseUrl: url, token: auth }).list(),
      { code: "UNAUTHORIZED", message: "Unauthorized" },
    );
  }
  assert.equal((await fetch(new URL("/health", url))).status, 404);
  const preflight = await fetch(url + "/sessions", { method: "OPTIONS" });
  assert.equal(preflight.status, 204);
  assert.equal(
    preflight.headers.get("Access-Control-Allow-Origin"),
    "https://viewer.example",
  );
  for (const [body, code, status] of [
    ["{", "INVALID_JSON", 400],
    ["x".repeat(1024), "PAYLOAD_TOO_LARGE", 413],
    ["", "INVALID_INPUT", 400],
  ]) {
    const response = await fetch(url + "/sessions", {
      method: "POST",
      headers: { Authorization: "Bearer " + token },
      body,
    });
    assert.equal(response.status, status);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.equal((await response.json()).error.code, code);
  }
  await assert.rejects(client.request("/sessions/%"), BrowserInvalidInputError);
  await assert.rejects(client.request("/sessions", "PUT"), {
    code: "METHOD_NOT_ALLOWED",
  });
});

test("remote automation, tabs, document snapshots and HTTP path restrictions", async (t) => {
  const { client, service, url, dir, file } = await setup(t);
  const s = await client.open("automation", {
    launchOptions: { executablePath: "/invalid" },
    uploadRoot: "/",
  });
  assert.equal((await client.get(s.id)).key, "automation");
  assert.deepEqual(
    (await client.list()).map((item) => item.id),
    [s.id],
  );
  await s.navigate(url, { waitUntil: "none" });
  await s.waitFor({ selector: "#button" });
  await s.navigate(url + "/two");
  assert.equal((await s.goBack()).url, url + "/");
  assert.equal((await s.goForward()).url, url + "/two");
  await s.reload();
  const snapshot = await s.snapshot();
  await s.click(
    "aria-ref=" + snapshot.elements.find((e) => e.name === "Run").ref,
  );
  assert.equal(await s.evaluate("button.dataset.clicked"), "yes");
  await s.fill("#name", "old");
  await s.type("#name", "new", { clear: true });
  assert.equal(
    await s.evaluate("document.querySelector('#name').value"),
    "new",
  );
  await s.select("#choice", "Beta");
  assert.equal(await s.evaluate("choice.value"), "b");
  await s.drag("#source", "#dest");
  await s.waitFor({ text: "dropped", selector: "#dest" });
  await s.scroll(0, 200, { x: 10, y: 10 });
  await s.upload([file], { selector: "#file" });
  assert.equal(await s.evaluate("file.files[0].name"), "sample.txt");
  await writeFile(join(dir, "outside.txt"), "outside");
  await assert.rejects(
    s.upload([dir + "/files/../outside.txt"], { selector: "#file" }),
    BrowserPolicyError,
  );
  const savePath = join(dir, "forbidden.png");
  const image = await s.screenshot({ savePath });
  assert.ok(Buffer.isBuffer(image));
  assert.equal(image.toString("ascii", 1, 4), "PNG");
  await assert.rejects(access(savePath), { code: "ENOENT" });
  await assert.rejects(
    s.post("evaluate", { expression: {} }),
    BrowserInvalidInputError,
  );
  assert.deepEqual(await s.resize("iphone-se"), { width: 375, height: 667 });
  await s.setAppearance("dark");
  assert.equal(
    await s.evaluate("matchMedia('(prefers-color-scheme: dark)').matches"),
    true,
  );
  const original = (await s.tabs())[0].tabId;
  await assert.rejects(
    s.newTab(url, { waitUntil: "invalid" }),
    BrowserInvalidInputError,
  );
  assert.equal((await s.tabs()).length, 1);
  const other = await s.newTab(url + "/document.svg", { waitUntil: "none" });
  assert.equal(await s.evaluate("document.body === null"), true);
  const svg = await s.snapshot();
  assert.equal(svg.text, "");
  assert.equal(typeof svg.ariaSnapshot, "string");
  await s.selectTab(original);
  await s.closeTab(other);
  assert.deepEqual(
    (await s.tabs()).map((tab) => tab.tabId),
    [original],
  );
  await s.close();
  await assert.rejects(client.get(s.id), BrowserSessionNotFoundError);
  assert.equal(service.browser.list().length, 0);
});

test("viewer control and typed errors across HTTP", async (t) => {
  const { client, url } = await setup(t);
  const s = await client.open("control");
  await s.navigate(url);
  await s.click("#name");
  await s.handoff();
  assert.equal((await s.take("viewer")).paused, true);
  await assert.rejects(s.click("#button"), BrowserControlInterrupted);
  await s.input("viewer", { type: "text", text: "human" });
  assert.equal((await s.view(0, "viewer")).owner, "viewer");
  assert.equal((await s.release("viewer")).paused, true);
  await assert.rejects(s.click("#button"), BrowserSessionPausedError);
  await s.resume();
  assert.equal(
    await s.evaluate("document.querySelector('#name').value"),
    "human",
  );
  await s.click("#button");
});

test("SSE status, frames, actions, abort, break and session close", async (t) => {
  const { client, service, url } = await setup(t, { sseHeartbeatMs: 20 });
  const s = await client.open("events");
  const local = service.browser.get(s.id);
  const events = [
    "state",
    "dialog",
    "filechooser",
    "navigation",
    "tabs",
    "console",
    "close",
    "frame",
  ];
  const counts = () => events.map((e) => local.listenerCount(e));
  const baseline = counts();
  const controller = new AbortController();
  const signal = AbortSignal.any([
    controller.signal,
    AbortSignal.timeout(10000),
  ]);
  const stream = s.subscribe({ frames: true, signal });
  assert.equal((await stream.next()).value.event, "status");
  await s.navigate(url);
  await s.handoff();
  await s.resume();
  await assert.rejects(s.click("#alert"), { code: "DIALOG_PENDING" });
  await s.handleDialog({ accept: true });
  const seen = new Set();
  for await (const { event, data } of stream) {
    seen.add(event);
    if (event === "frame")
      assert.equal(Buffer.from(data.jpeg, "base64").readUInt16BE(), 0xffd8);
    if (["frame", "navigation", "dialog", "state"].every((e) => seen.has(e)))
      break;
  }
  assert.equal(signal.aborted, false);
  const stopped = s.subscribe({ signal });
  assert.equal((await stopped.next()).value.event, "status");
  const pending = stopped.next();
  controller.abort();
  assert.equal((await pending).done, true);
  for (let i = 0; i < 50 && counts().some((n, j) => n !== baseline[j]); i++)
    await delay(10);
  assert.deepEqual(counts(), baseline);
  const closing = s.subscribe({ signal: AbortSignal.timeout(5000) });
  await closing.next();
  await client.close(s.id);
  const remaining = [];
  for await (const { event } of closing) remaining.push(event);
  assert.equal(remaining.at(-1), "close");
});

test("SSE handles fragmented UTF-8, comments, CRLF and multiline data", async () => {
  const bytes = Buffer.from(
    ': ping\r\n\r\nevent: test\r\ndata: {\r\ndata: "name":"你好"}\r\n\r\n',
  );
  let cancelled = false;
  const client = new PreviewClient({
    baseUrl: "http://example.invalid",
    fetch: async (url) => {
      assert.equal(url, "http://example.invalid/sessions/id/events");
      return new Response(
        new ReadableStream({
          start(controller) {
            for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
          },
          cancel() {
            cancelled = true;
          },
        }),
      );
    },
  });
  for await (const item of client.session("id").subscribe()) {
    assert.deepEqual(item, { event: "test", data: { name: "你好" } });
    break;
  }
  assert.equal(cancelled, true);
});

test("heartbeats renew only the subscribed viewer's lease", async (t) => {
  const { client } = await setup(t, { sseHeartbeatMs: 20 });
  const s = await client.open("lease", { viewerTimeoutMs: 250 });
  const controller = new AbortController();
  const stream = s.subscribe({ viewer: "human", signal: controller.signal });
  try {
    await stream.next();
    await s.take("human");
    await delay(400);
    assert.equal((await s.status()).owner, "human");
    await s.release("human");
    await s.take("another");
    await delay(400);
    assert.equal((await s.status()).owner, null);
  } finally {
    controller.abort();
    await stream.return();
  }
});

test("client configuration and proxy error responses", async () => {
  const baseUrl = "http://localhost";
  for (const invalid of [
    undefined,
    null,
    "/relative",
    "//example.org",
    "file:///tmp/test",
  ])
    assert.throws(
      () => new PreviewClient({ baseUrl: invalid }),
      BrowserInvalidInputError,
    );
  for (const timeoutMs of [-1, 0.5, "100", 2147483648])
    assert.throws(
      () => new PreviewClient({ baseUrl, timeoutMs }),
      BrowserInvalidInputError,
    );
  for (const [body, message] of [
    ["  <html>Bad Gateway</html> ", "<html>Bad Gateway</html>"],
    ["null", "null"],
    ["{}", "{}"],
    ["", "Bad Gateway"],
    ["a".repeat(600), "a".repeat(500)],
  ]) {
    const client = new PreviewClient({
      baseUrl,
      fetch: () =>
        new Response(body, {
          status: 502,
          statusText: "Bad Gateway",
        }),
    });
    await assert.rejects(
      client.health(),
      (error) =>
        error instanceof PreviewSdkError &&
        error.code === "HTTP_ERROR" &&
        error.details.status === 502 &&
        error.message === message,
    );
  }
});

test("server rejects invalid session timeouts and protocol-relative request URLs", async (t) => {
  const { client, service, dir } = await setup(t);
  for (const options of [
    { timeoutMs: -1 },
    { viewerTimeoutMs: 0 },
    { viewerTimeoutMs: 2147483648 },
  ]) {
    assert.throws(
      () => new PreviewBrowser({ profileRoot: dir, ...options }),
      BrowserInvalidInputError,
    );
    const response = await fetch(service.url + "/sessions", {
      method: "POST",
      headers: { Authorization: "Bearer " + token },
      body: JSON.stringify({ key: "invalid", ...options }),
    });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error.code, "INVALID_INPUT");
    await assert.rejects(
      client.open("invalid", options),
      BrowserInvalidInputError,
    );
  }
  const response = await new Promise((resolve, reject) => {
    request(service.url, { path: "//evil.com/sessions" }, resolve)
      .on("error", reject)
      .end();
  });
  assert.equal(response.statusCode, 400);
  assert.equal(
    (await new Response(response).json()).error.code,
    "INVALID_INPUT",
  );
});

test("HTTP maps screenshot and navigation validation and runtime errors", async (t) => {
  const { client, service } = await setup(t);
  const s = await client.open("errors");
  const local = service.browser.get(s.id);
  const statuses = [];
  client.fetch = async (...args) => {
    const response = await fetch(...args);
    statuses.push(response.status);
    return response;
  };
  for (const opts of [
    { type: "webp" },
    { quality: 80 },
    { fullPage: "yes" },
    ...[-1, 101, 0.5].map((quality) => ({ type: "jpeg", quality })),
  ]) {
    await assert.rejects(s.screenshot(opts), BrowserInvalidInputError);
    assert.equal(statuses.at(-1), 400);
  }
  for (const savePath of ["", false])
    await assert.rejects(
      local.screenshot({ savePath }),
      BrowserInvalidInputError,
    );
  for (const method of ["goBack", "goForward", "reload"]) {
    await assert.rejects(
      s[method]({ waitUntil: "none" }),
      BrowserInvalidInputError,
    );
    assert.equal(statuses.at(-1), 400);
  }
  const probe = createServer();
  await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const origin = "http://127.0.0.1:" + probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  local.options.allowedOrigins = [origin];
  for (const method of ["navigate", "newTab"]) {
    await assert.rejects(s[method](origin), BrowserActionError);
    assert.equal(statuses.at(-1), 422);
  }
  for (const method of ["goBack", "goForward", "reload", "screenshot"]) {
    const stub = t.mock.method(local.page, method, () => {
      throw new Error("runtime failure");
    });
    await assert.rejects(s[method](), {
      code: "ACTION_FAILED",
      message: "runtime failure",
    });
    assert.equal(statuses.at(-1), 422);
    const timeout = new DOMException("deadline", "TimeoutError");
    stub.mock.mockImplementation(() => {
      throw timeout;
    });
    await assert.rejects(local[method](), (error) => error === timeout);
    stub.mock.restore();
  }
  assert.equal(local.paused, false);
  await local.control.take("host-viewer");
  assert.equal((await s.release("host-viewer")).paused, false);
  await local.handoff();
  assert.equal(local.paused, true);
  await local.resume();
  assert.equal(local.paused, false);
});

test("remote actions honor explicit targets and long operation timeouts", async (t) => {
  const { client, service, url } = await setup(t);
  const { id } = await client.open("deadlines");
  const short = new PreviewClient({
    baseUrl: service.url,
    token,
    timeoutMs: 100,
  });
  const s = short.session(id);
  await s.navigate(url, { timeoutMs: 2000 });
  await s.click("#button", {
    target: "#alert",
    type: "hover",
    timeoutMs: 2000,
  });
  assert.equal(
    await s.evaluate("button.dataset.clicked", { timeoutMs: 2000 }),
    "yes",
  );
  assert.equal(
    await s.evaluate("new Promise(r => setTimeout(() => r(7), 250))", {
      timeoutMs: 2000,
    }),
    7,
  );
});

test("explicit signals, streams and disabled deadlines", async () => {
  let received;
  const client = new PreviewClient({
    baseUrl: "http://localhost",
    fetch: (_url, { signal }) => {
      received = signal;
      return Response.json({});
    },
  });
  await client.session("id").reload({ timeoutMs: 0 });
  assert.equal(received, undefined);
  await client.request("/", "GET", undefined, { stream: true });
  assert.equal(received, undefined);
  const signal = new AbortController().signal;
  await client.request("/", "GET", undefined, { signal, timeoutMs: 5 });
  assert.equal(received, signal);
  client.timeoutMs = 0;
  await client.session("id").reload({ timeoutMs: 500 });
  assert.equal(received, undefined);
});

test("action shorthands forward only control options separately", async (t) => {
  const s = new PreviewClient({ baseUrl: "http://localhost" }).session("id");
  const act = t.mock.method(s, "act", () => {});
  for (const [method, args] of [
    ["click", ["#button"]],
    ["type", ["#name", "text"]],
    ["fill", ["#name", "value"]],
    ["hover", ["#button"]],
    ["select", ["#choice", "b"]],
    ["drag", ["#source", "#dest"]],
    ["press", ["Enter"]],
    ["scroll", [0, 10]],
    ["upload", [["sample.txt"]]],
  ]) {
    const controls = { resume: true, timeoutMs: 2000 };
    s[method](...args, { ...controls, type: "unexpected" });
    const [action, forwarded] = act.mock.calls.at(-1).arguments;
    assert.equal(action.type, method);
    assert.deepEqual(forwarded, controls);
  }
});

test("slow SSE subscribers are removed before the next console write", async () => {
  const { EventEmitter } = await import("node:events");
  const session = Object.assign(new EventEmitter(), {
    status: async () => ({}),
    control: { assertOpen() {} },
  });
  const req = Object.assign(new EventEmitter(), {
    method: "GET",
    url: "/sessions/id/events?frames=1",
    headers: {},
  });
  const messages = [];
  const res = Object.assign(new EventEmitter(), {
    writableLength: 0,
    setHeader() {},
    writeHead() {},
    write(message) {
      messages.push(message);
    },
    destroy() {
      this.destroyed = true;
    },
  });
  const handler = createPreviewHttpHandler(
    { get: () => session },
    { allowUnauthenticated: true, maxSseBufferBytes: 32 },
  );
  await handler(req, res);
  assert.match(messages[0], /event: status/);
  res.writableLength = 33;
  session.emit("console", { text: "dropped" });
  assert.equal(res.destroyed, true);
  assert.equal(messages.length, 1);
  assert.deepEqual(session.eventNames(), []);
  assert.equal(req.listenerCount("close"), 0);
  assert.equal(res.listenerCount("close"), 0);
});

test("SSE projected buffer cap blocks oversized events before writing", async () => {
  const { EventEmitter } = await import("node:events");
  const session = Object.assign(new EventEmitter(), {
    status: async () => ({}),
    control: { assertOpen() {} },
  });
  const req = Object.assign(new EventEmitter(), {
    method: "GET",
    url: "/sessions/id/events",
    headers: {},
  });
  const messages = [];
  const res = Object.assign(new EventEmitter(), {
    writableLength: 0,
    setHeader() {},
    writeHead() {},
    write(message) {
      messages.push(message);
      this.writableLength += Buffer.byteLength(message);
    },
    destroy() {
      this.destroyed = true;
    },
  });
  const handler = createPreviewHttpHandler(
    { get: () => session },
    { allowUnauthenticated: true, maxSseBufferBytes: 64 },
  );
  await handler(req, res);
  assert.equal(messages.length, 1);
  session.emit("console", { text: "x".repeat(4000) });
  assert.equal(res.destroyed, true);
  assert.equal(messages.length, 1);
  assert.ok(res.writableLength <= 64);
  assert.deepEqual(session.eventNames(), []);
});

test("container healthcheck uses the preview port and normalized base path", async (t) => {
  const { service } = await setup(t);
  const { exec } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const dockerfile = await readFile(
    new URL("../Dockerfile", import.meta.url),
    "utf8",
  );
  const [, command] = dockerfile.match(/^HEALTHCHECK .*? CMD (.+)$/m);
  await promisify(exec)(command, {
    env: {
      ...process.env,
      PREVIEW_PORT: new URL(service.url).port,
      PORT: "1",
      PREVIEW_BASE_PATH: "///preview///",
    },
    timeout: 5000,
  });
});
