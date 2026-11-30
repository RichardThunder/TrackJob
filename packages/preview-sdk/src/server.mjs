import { createServer } from "node:http";
import { timingSafeEqual } from "node:crypto";
import {
  PreviewBrowser,
  PreviewSdkError,
  BrowserInvalidInputError,
  BrowserSessionNotFoundError,
} from "./index.mjs";

const statuses = new Map(
  Object.entries({
    INVALID_INPUT: 400,
    INVALID_JSON: 400,
    UNAUTHORIZED: 401,
    POLICY_VIOLATION: 403,
    SESSION_NOT_FOUND: 404,
    TAB_NOT_FOUND: 404,
    NOT_FOUND: 404,
    METHOD_NOT_ALLOWED: 405,
    CONTROL_INTERRUPTED: 409,
    SESSION_PAUSED: 409,
    DIALOG_PENDING: 409,
    NO_PENDING_DIALOG: 409,
    NO_PENDING_FILE_CHOOSER: 409,
    STALE_REF: 409,
    LAST_TAB: 409,
    PAYLOAD_TOO_LARGE: 413,
    ACTION_FAILED: 422,
    TIMEOUT: 504,
  }),
);

function fail(code, message) {
  throw new PreviewSdkError(message, code);
}

function decode(part) {
  try {
    return decodeURIComponent(part);
  } catch {
    throw new BrowserInvalidInputError("Malformed URL component");
  }
}

async function readBody(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) {
      req.resume();
      fail("PAYLOAD_TOO_LARGE", "Request body too large");
    }
    chunks.push(chunk);
  }
  if (!size) return {};
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    fail("INVALID_JSON", "Malformed JSON");
  }
  if (!body || typeof body !== "object" || Array.isArray(body))
    throw new BrowserInvalidInputError("Expected a JSON object");
  return body;
}

function send(res, status, body) {
  const json = JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(json);
}

async function streamEvents(
  req,
  res,
  session,
  query,
  interval,
  maxSseBufferBytes,
) {
  const status = await session.status();
  if (res.destroyed) return;
  session.control.assertOpen();
  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  const formatEvent = (name, data) =>
    "event: " + name + "\ndata: " + JSON.stringify(data ?? null) + "\n\n";
  const events = [
    "state",
    "dialog",
    "filechooser",
    "navigation",
    "tabs",
    "console",
    "close",
  ];
  if (query.get("frames") === "1") events.push("frame");
  const viewer = query.get("viewer");
  const listeners = new Map();
  let timer;
  function cleanup() {
    clearInterval(timer);
    for (const [name, fn] of listeners) session.off(name, fn);
    req.off("close", cleanup);
    res.off("close", cleanup);
  }
  function writeChunk(chunk, { skippable = false } = {}) {
    if (res.destroyed || res.writableLength > maxSseBufferBytes) {
      cleanup();
      res.destroy();
      return false;
    }
    if (skippable && res.writableNeedDrain) return true;
    if (res.writableLength + Buffer.byteLength(chunk) > maxSseBufferBytes) {
      cleanup();
      res.destroy();
      return false;
    }
    res.write(chunk);
    return true;
  }
  if (!writeChunk(formatEvent("status", status))) return;
  timer = setInterval(() => {
    if (!writeChunk(": ping\n\n", { skippable: true })) return;
    if (viewer && session.control.controller === viewer)
      session.renewViewerLease(viewer);
  }, interval).unref();
  for (const name of events) {
    const fn = (data) => {
      const payload = formatEvent(name, data);
      if (name === "close") {
        const wrote = writeChunk(payload);
        cleanup();
        if (wrote && !res.destroyed) res.end();
        return;
      }
      writeChunk(payload, { skippable: name === "frame" });
    };
    listeners.set(name, fn);
    session.on(name, fn);
  }
  req.once("close", cleanup);
  res.once("close", cleanup);
}

const commands = new Map(
  Object.entries({
    snapshot: (s, b) => s.snapshot(b),
    async act(s, { resume, timeoutMs, ...action }) {
      const result = await s.act(action, { resume, timeoutMs });
      return { ok: true, result };
    },
    async "wait-for"(s, b) {
      await s.waitFor(b);
      return { ok: true };
    },
    async evaluate(s, { expression, ...opts }) {
      if (typeof expression !== "string")
        throw new BrowserInvalidInputError("Expected a string expression");
      return { value: await s.evaluate(expression, opts) };
    },
    async screenshot(
      s,
      { fullPage, type = "png", quality, resume, timeoutMs },
    ) {
      const image = await s.screenshot({
        fullPage,
        type,
        quality,
        resume,
        timeoutMs,
      });
      return { image: image.toString("base64"), mimeType: "image/" + type };
    },
    async resize(s, { resume, ...size }) {
      return { viewport: await s.resize(size, { resume }) };
    },
    async appearance(s, { colorScheme, resume }) {
      await s.setAppearance(colorScheme, { resume });
      return { colorScheme };
    },
    async dialog(s, b) {
      await s.handleDialog(b);
      return { ok: true };
    },
    async handoff(s) {
      await s.handoff();
      return { ok: true };
    },
    async resume(s) {
      await s.resume();
      return { ok: true };
    },
    "viewer/view": (s, b) => s.view(b.after, b.viewer),
    async "viewer/input"(s, b) {
      await s.input(b.viewer, b.event);
      return { ok: true };
    },
  }),
);

for (const name of ["take", "release"]) {
  commands.set("viewer/" + name, async (s, b) => {
    await s[name](b.viewer);
    return { ok: true, owner: s.control.controller, paused: s.paused };
  });
}
for (const [name, method] of Object.entries({
  navigate: "navigate",
  back: "goBack",
  forward: "goForward",
  reload: "reload",
})) {
  commands.set(name, async (s, { url, ...opts }) => {
    if (name === "navigate") await s.navigate(url, opts);
    else await s[method](opts);
    return { ok: true, url: s.activeTabId ? s.page.url() : null };
  });
}

function configuration({
  token,
  allowUnauthenticated,
  basePath = "",
  maxBodyBytes = 256 * 1024,
  maxSseBufferBytes = 1024 * 1024,
  sseHeartbeatMs = 15000,
  corsOrigin,
}) {
  const secret =
    typeof token === "string" && token.trim()
      ? Buffer.from("Bearer " + token)
      : null;
  if (!secret && allowUnauthenticated !== true)
    throw new BrowserInvalidInputError("A bearer token is required");
  if (
    !Number.isSafeInteger(maxSseBufferBytes) ||
    maxSseBufferBytes < 0 ||
    !Number.isSafeInteger(maxBodyBytes) ||
    maxBodyBytes < 0 ||
    !Number.isSafeInteger(sseHeartbeatMs) ||
    sseHeartbeatMs < 1
  )
    throw new BrowserInvalidInputError(
      "Invalid request limit or heartbeat interval",
    );
  return {
    secret,
    prefix: ("/" + basePath).replace(/^\/+/, "/").replace(/\/+$/, ""),
    maxBodyBytes,
    maxSseBufferBytes,
    sseHeartbeatMs,
    corsOrigin,
  };
}

function makeHandler(
  browser,
  {
    secret,
    prefix,
    maxBodyBytes,
    maxSseBufferBytes,
    sseHeartbeatMs,
    corsOrigin,
  },
) {
  return async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      if (
        typeof req.url !== "string" ||
        !req.url.startsWith("/") ||
        req.url.startsWith("//")
      )
        throw new BrowserInvalidInputError("Invalid request URL");
      let url;
      try {
        url = new URL(req.url, "http://localhost");
      } catch {
        throw new BrowserInvalidInputError("Invalid request URL");
      }
      if (url.origin !== "http://localhost")
        throw new BrowserInvalidInputError("Invalid request URL");
      const { pathname, searchParams } = url;
      if (!pathname.startsWith(prefix + "/"))
        fail("NOT_FOUND", "Route not found");
      const parts = pathname.slice(prefix.length + 1).split("/");
      const [root, rawId, action, rawTab, verb] = parts;
      const method = req.method;
      function expect(...methods) {
        if (!methods.includes(method)) {
          res.setHeader("Allow", methods.join(", "));
          fail("METHOD_NOT_ALLOWED", "Method not allowed");
        }
      }
      if (corsOrigin) {
        res.setHeader("Access-Control-Allow-Origin", corsOrigin);
        if (method === "OPTIONS") {
          res.writeHead(204, {
            "Access-Control-Allow-Headers": "Authorization, Content-Type",
            "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
          });
          return res.end();
        }
      }
      if (root === "health" && parts.length === 1 && method === "GET")
        return send(res, 200, { ok: true });
      const supplied = Buffer.from(req.headers.authorization ?? "");
      if (
        secret &&
        (secret.length !== supplied.length ||
          !timingSafeEqual(secret, supplied))
      )
        fail("UNAUTHORIZED", "Unauthorized");
      if (root === "health" && parts.length === 1) expect("GET");
      if (root === "workspaces") {
        if (parts.length === 1) {
          expect("GET");
          return send(res, 200, {
            workspaces: await browser.listSavedWorkspaces(),
          });
        }
        if (parts.length === 2) {
          if (rawId === "clone" && method === "POST") {
            const { sourceKey, targetKey } = await readBody(req, maxBodyBytes);
            if (
              ![sourceKey, targetKey].every(
                (key) => typeof key === "string" && key.trim(),
              )
            )
              throw new BrowserInvalidInputError(
                "Expected non-empty workspace keys",
              );
            const cloned = await browser.cloneWorkspace(sourceKey, targetKey);
            return send(res, 201, { session: await cloned.status() });
          }
          expect(...(rawId === "clone" ? ["DELETE", "POST"] : ["DELETE"]));
          await browser.deleteWorkspace(decode(rawId));
          return send(res, 200, { ok: true });
        }
      }
      if (root !== "sessions") fail("NOT_FOUND", "Route not found");
      if (parts.length === 1) {
        expect("GET", "POST");
        if (method === "GET")
          return send(res, 200, {
            sessions: await Promise.all(browser.list().map((s) => s.status())),
          });
        const {
          key,
          viewport,
          timeoutMs,
          viewerTimeoutMs,
          isolation,
          restore,
          metadata,
        } = await readBody(req, maxBodyBytes);
        if (typeof key !== "string" || !key.trim())
          throw new BrowserInvalidInputError("Expected non-empty session key");
        const options = Object.fromEntries(
          Object.entries({
            viewport,
            timeoutMs,
            viewerTimeoutMs,
            isolation,
            restore,
            metadata,
          }).filter(([, v]) => v !== undefined),
        );
        const session = await browser.open(key, options);
        return send(res, 201, { session: await session.status() });
      }
      const id = decode(rawId);
      const s = browser.get(id);
      if (!s) throw new BrowserSessionNotFoundError(id);
      if (parts.length === 2 || (parts.length === 3 && action === "status")) {
        expect(...(action ? ["GET"] : ["GET", "DELETE"]));
        if (method === "GET")
          return send(
            res,
            200,
            await s.status({ tabId: searchParams.get("tabId") ?? undefined }),
          );
        await s.close();
        return send(res, 200, { ok: true });
      }
      const body = () => readBody(req, maxBodyBytes);
      if (action === "events" && parts.length === 3) {
        expect("GET");
        return await streamEvents(
          req,
          res,
          searchParams.has("tabId") ? s.tab(searchParams.get("tabId")) : s,
          searchParams,
          sseHeartbeatMs,
          maxSseBufferBytes,
        );
      }
      if (action === "tabs") {
        if (parts.length === 3) {
          expect("GET", "POST");
          if (method === "GET")
            return send(res, 200, {
              tabs: s.tabs(),
              activeTabId: s.activeTabId,
            });
          const { url, ...opts } = await body();
          const tabId = await s.newTab(url, opts);
          return send(res, 201, { tabId, tabs: s.tabs() });
        }
        const tabId = decode(rawTab);
        if (parts.length === 5 && verb === "select") {
          expect("POST");
          await s.selectTab(tabId, await body());
          return send(res, 200, { tabId, tabs: s.tabs() });
        }
        if (parts.length === 4) {
          expect("DELETE");
          await s.closeTab(tabId, await body());
          return send(res, 200, {
            ok: true,
            tabs: s.tabs(),
            activeTabId: s.activeTabId,
          });
        }
      }
      if (action === "groups" && parts.length === 3) {
        expect("GET", "POST");
        if (method === "GET") return send(res, 200, s.listTabGroups());
        const { name, isolated } = await body();
        return send(res, 201, await s.createTabGroup(name, { isolated }));
      }
      if (
        action === "groups" &&
        parts.length === 5 &&
        ["handoff", "resume"].includes(verb)
      ) {
        expect("POST");
        if (verb === "handoff") await s.handoffGroup(decode(rawTab));
        else await s.resumeGroup(decode(rawTab));
        return send(res, 200, { ok: true });
      }
      if (action === "groups" && parts.length === 4) {
        expect("DELETE");
        await s.closeTabGroup(decode(rawTab));
        return send(res, 200, { ok: true });
      }
      if (
        parts.length === 3 &&
        ["save-state", "metadata", "parallel"].includes(action)
      ) {
        expect("POST");
        const data = await body();
        if (action === "parallel")
          return send(res, 200, await s.parallel(data.tasks, data));
        if (action === "metadata") await s.setMetadata(data.metadata);
        else await s.saveState();
        return send(res, 200, { ok: true });
      }
      const command = commands.get(parts.slice(2).join("/"));
      if (!command) fail("NOT_FOUND", "Route not found");
      expect("POST");
      const { tabId = searchParams.get("tabId"), ...params } = await body();
      send(res, 200, await command(tabId == null ? s : s.tab(tabId), params));
    } catch (err) {
      if (res.destroyed || res.headersSent) return res.end();
      const code =
        err.name === "TimeoutError"
          ? "TIMEOUT"
          : err instanceof PreviewSdkError
            ? err.code
            : null;
      if (!statuses.has(code))
        return send(res, 500, {
          error: { code: "INTERNAL_ERROR", message: "Internal server error" },
        });
      const error = { code, message: err.message };
      if (err.reason) error.reason = err.reason;
      if (err.details && Object.keys(err.details).length)
        error.details = err.details;
      send(res, statuses.get(code), { error });
    }
  };
}

export function createPreviewHttpHandler(browser, options = {}) {
  return makeHandler(browser, configuration(options));
}

export async function startPreviewServer(options = {}) {
  const config = configuration(options);
  const { host = "127.0.0.1", port = 0 } = options;
  const browser = options.browser ?? new PreviewBrowser(options.browserOptions);
  const server = createServer(makeHandler(browser, config));
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve();
    });
  });
  const hostname = host.includes(":") ? "[" + host + "]" : host;
  return {
    server,
    browser,
    url: "http://" + hostname + ":" + server.address().port + config.prefix,
    async close({ closeBrowser = !options.browser } = {}) {
      const stopped = new Promise((resolve) => server.close(resolve));
      server.closeAllConnections();
      await stopped;
      if (closeBrowser) await browser.close();
    },
  };
}
