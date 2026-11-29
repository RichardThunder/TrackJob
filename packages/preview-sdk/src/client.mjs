import {
  PreviewSdkError,
  BrowserControlInterrupted,
  BrowserSessionPausedError,
  BrowserSessionNotFoundError,
  BrowserPolicyError,
  BrowserActionError,
  BrowserInvalidInputError,
} from "./errors.mjs";

export * from "./errors.mjs";

export function remoteError({ code, message, reason, details } = {}) {
  switch (code) {
    case "TIMEOUT":
      return new DOMException(message, "TimeoutError");
    case "CONTROL_INTERRUPTED":
      return new BrowserControlInterrupted({
        message,
        reason: reason ?? details?.reason,
      });
    case "SESSION_PAUSED":
      return new BrowserSessionPausedError(message);
    case "SESSION_NOT_FOUND":
      return new BrowserSessionNotFoundError(details?.id);
    case "POLICY_VIOLATION":
      return new BrowserPolicyError(message, details);
    case "INVALID_INPUT":
      return new BrowserInvalidInputError(message);
    case "ACTION_FAILED":
    case "DIALOG_PENDING":
    case "NO_PENDING_DIALOG":
    case "NO_PENDING_FILE_CHOOSER":
    case "STALE_REF":
    case "TAB_NOT_FOUND":
    case "LAST_TAB":
      return new BrowserActionError(message, code, details);
    default:
      return new PreviewSdkError(message, code, details);
  }
}

const maxTimerMs = 2147483647;

function timeoutSignal(ms) {
  if (ms <= maxTimerMs) return AbortSignal.timeout(ms);
  // Node timers accept signed 32-bit delays. An operation's grace period
  // can extend a valid timeout beyond that boundary.
  const controller = new AbortController();
  const first = AbortSignal.timeout(maxTimerMs);
  first.addEventListener(
    "abort",
    () => {
      const rest = timeoutSignal(ms - maxTimerMs);
      rest.addEventListener("abort", () => controller.abort(rest.reason), {
        once: true,
      });
    },
    { once: true },
  );
  return controller.signal;
}

export class PreviewClient {
  constructor({
    baseUrl,
    token,
    fetch = globalThis.fetch,
    timeoutMs = 30000,
  } = {}) {
    if (
      typeof baseUrl !== "string" ||
      !URL.canParse(baseUrl) ||
      !["http:", "https:"].includes(new URL(baseUrl).protocol)
    )
      throw new BrowserInvalidInputError(
        "Expected an absolute HTTP or HTTPS baseUrl",
      );
    if (
      !Number.isSafeInteger(timeoutMs) ||
      timeoutMs < 0 ||
      timeoutMs > maxTimerMs
    )
      throw new BrowserInvalidInputError("Invalid timeoutMs");
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.token = token;
    this.fetch = fetch;
    this.timeoutMs = timeoutMs;
  }

  async request(
    path,
    method = "GET",
    body,
    { stream = false, signal, timeoutMs } = {},
  ) {
    const headers = {
      Accept: stream ? "text/event-stream" : "application/json",
    };
    if (this.token) headers.Authorization = "Bearer " + this.token;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const effectiveTimeout = timeoutMs ?? this.timeoutMs;
    const response = await this.fetch(this.baseUrl + path, {
      method,
      headers,
      body: JSON.stringify(body),
      signal:
        signal ??
        (!stream && effectiveTimeout
          ? timeoutSignal(effectiveTimeout)
          : undefined),
    });
    if (!response.ok) {
      const text = await response.text();
      let payload;
      try {
        payload = JSON.parse(text);
      } catch {
        // Proxies may return HTML or plain text.
      }
      if (payload?.error && typeof payload.error === "object")
        throw remoteError(payload.error);
      throw new PreviewSdkError(
        text.trim().slice(0, 500) ||
          response.statusText ||
          "HTTP " + response.status,
        "HTTP_ERROR",
        { status: response.status },
      );
    }
    return stream ? response : response.json();
  }
  health() {
    return this.request("/health");
  }
  async open(key, options = {}) {
    const { session } = await this.request("/sessions", "POST", {
      ...options,
      key,
    });
    return new RemotePreviewSession(this, session.id, session.key);
  }
  async listWorkspaces() {
    return (await this.request("/workspaces")).workspaces;
  }
  async cloneWorkspace(sourceKey, targetKey) {
    const { session } = await this.request("/workspaces/clone", "POST", {
      sourceKey,
      targetKey,
    });
    return new RemotePreviewSession(this, session.id, session.key);
  }
  deleteWorkspace(key) {
    return this.request("/workspaces/" + encodeURIComponent(key), "DELETE");
  }
  async list() {
    return (await this.request("/sessions")).sessions;
  }
  session(id) {
    return new RemotePreviewSession(this, id);
  }
  async get(id) {
    const session = this.session(id);
    session.key = (await session.status()).key;
    return session;
  }
  close(id) {
    return this.request("/sessions/" + encodeURIComponent(id), "DELETE");
  }
}

function parseEvent(block) {
  let event = "message";
  const lines = [];
  for (const line of block.split(/\r?\n/)) {
    const colon = line.indexOf(":");
    const field = colon < 0 ? line : line.slice(0, colon);
    const value = colon < 0 ? "" : line.slice(colon + 1).replace(/^ /, "");
    if (field === "event") event = value || "message";
    if (field === "data") lines.push(value);
  }
  if (lines.length) return { event, data: JSON.parse(lines.join("\n")) };
}

const targetOf = (value) =>
  typeof value === "string" ? { locator: value } : value;

const controlOptions = ({ resume, timeoutMs }) => ({ resume, timeoutMs });

export class RemotePreviewSession {
  constructor(client, id, key) {
    this.client = client;
    this.id = id;
    this.key = key;
    this.path = "/sessions/" + encodeURIComponent(id);
  }

  tab(tabId) {
    const tab = new RemotePreviewSession(this.client, this.id, this.key);
    tab.tabId = tabId;
    return tab;
  }
  createTabGroup(name, options = {}) {
    return this.post("groups", { name, ...options });
  }
  listTabGroups() {
    return this.client.request(this.path + "/groups");
  }
  handoffGroup(id) {
    return this.post("groups/" + encodeURIComponent(id) + "/handoff");
  }
  resumeGroup(id) {
    return this.post("groups/" + encodeURIComponent(id) + "/resume");
  }
  closeTabGroup(id) {
    return this.client.request(
      this.path + "/groups/" + encodeURIComponent(id),
      "DELETE",
    );
  }
  saveState() {
    return this.post("save-state");
  }
  setMetadata(metadata) {
    return this.post("metadata", { metadata });
  }
  parallel(tasks, options) {
    return this.post("parallel", { tasks, ...options });
  }
  post(path, body = {}) {
    if (this.tabId !== undefined) body = { ...body, tabId: this.tabId };
    const opTimeout = body.timeoutMs;
    let timeoutMs = this.client.timeoutMs;
    if (opTimeout === 0) timeoutMs = 0;
    else if (timeoutMs && Number.isSafeInteger(opTimeout) && opTimeout > 0)
      timeoutMs = Math.max(timeoutMs, opTimeout + 5000);
    return this.client.request(this.path + "/" + path, "POST", body, {
      timeoutMs,
    });
  }
  status({ tabId = this.tabId } = {}) {
    return this.client.request(
      this.path + (tabId ? "?tabId=" + encodeURIComponent(tabId) : ""),
    );
  }
  snapshot(opts) {
    return this.post("snapshot", opts);
  }
  navigate(url, opts) {
    return this.post("navigate", { ...opts, url });
  }
  goBack(opts) {
    return this.post("back", opts);
  }
  goForward(opts) {
    return this.post("forward", opts);
  }
  reload(opts) {
    return this.post("reload", opts);
  }
  async act(action, opts) {
    return (await this.post("act", { ...action, ...opts })).result;
  }
  click(target, opts = {}) {
    return this.act(
      { ...opts, target: targetOf(target), type: "click" },
      controlOptions(opts),
    );
  }
  type(target, text, opts = {}) {
    return this.act(
      { ...opts, target: targetOf(target), text, type: "type" },
      controlOptions(opts),
    );
  }
  fill(target, value, opts = {}) {
    return this.act(
      { ...opts, target: targetOf(target), value, type: "fill" },
      controlOptions(opts),
    );
  }
  hover(target, opts = {}) {
    return this.act(
      { ...opts, target: targetOf(target), type: "hover" },
      controlOptions(opts),
    );
  }
  select(target, values, opts = {}) {
    return this.act(
      { ...opts, target: targetOf(target), values, type: "select" },
      controlOptions(opts),
    );
  }
  drag(source, target, opts = {}) {
    return this.act(
      {
        ...opts,
        source: targetOf(source),
        target: targetOf(target),
        type: "drag",
      },
      controlOptions(opts),
    );
  }
  press(key, opts = {}) {
    return this.act({ key, ...opts, type: "press" }, controlOptions(opts));
  }
  scroll(deltaX, deltaY, opts = {}) {
    return this.act(
      { deltaX, deltaY, ...opts, type: "scroll" },
      controlOptions(opts),
    );
  }
  upload(paths, opts = {}) {
    return this.act({ paths, ...opts, type: "upload" }, controlOptions(opts));
  }
  waitFor(conditions, opts) {
    return this.post("wait-for", { ...conditions, ...opts });
  }
  async evaluate(expression, opts) {
    if (typeof expression !== "string")
      throw new BrowserInvalidInputError("Expected a string expression");
    return (await this.post("evaluate", { ...opts, expression })).value;
  }
  async screenshot(opts) {
    return Buffer.from((await this.post("screenshot", opts)).image, "base64");
  }
  async resize(size, opts) {
    return (
      await this.post("resize", {
        ...(typeof size === "string" ? { preset: size } : size),
        ...opts,
      })
    ).viewport;
  }
  async setAppearance(colorScheme, opts) {
    return (await this.post("appearance", { ...opts, colorScheme }))
      .colorScheme;
  }
  handleDialog(opts) {
    return this.post("dialog", opts);
  }
  async tabs() {
    return (await this.client.request(this.path + "/tabs")).tabs;
  }
  async newTab(url, opts) {
    return (await this.post("tabs", { ...opts, url })).tabId;
  }
  async selectTab(tabId, opts) {
    return (
      await this.post("tabs/" + encodeURIComponent(tabId) + "/select", opts)
    ).tabId;
  }
  closeTab(tabId, opts) {
    return this.client.request(
      this.path + "/tabs/" + encodeURIComponent(tabId),
      "DELETE",
      opts,
    );
  }
  handoff(opts) {
    return this.post("handoff", opts);
  }
  resume(opts) {
    return this.post("resume", opts);
  }
  view(after, viewer, opts) {
    return this.post("viewer/view", { ...opts, after, viewer });
  }
  take(viewer, opts) {
    return this.post("viewer/take", { ...opts, viewer });
  }
  release(viewer, opts) {
    return this.post("viewer/release", { ...opts, viewer });
  }
  input(viewer, event, opts) {
    return this.post("viewer/input", { ...opts, viewer, event });
  }
  close() {
    return this.client.close(this.id);
  }

  async *subscribe({
    frames = false,
    viewer,
    signal,
    tabId = this.tabId,
  } = {}) {
    const controller = new AbortController();
    const connection = signal
      ? AbortSignal.any([signal, controller.signal])
      : controller.signal;
    const query = new URLSearchParams();
    if (tabId) query.set("tabId", tabId);
    if (frames) query.set("frames", "1");
    if (viewer) query.set("viewer", viewer);
    const suffix = query.size ? "?" + query : "";
    let reader;
    const cancelReader = () => reader?.cancel().catch(() => {});
    try {
      const response = await this.client.request(
        this.path + "/events" + suffix,
        "GET",
        undefined,
        {
          stream: true,
          signal: connection,
        },
      );
      reader = response.body.getReader();
      connection.addEventListener("abort", cancelReader, { once: true });
      const decoder = new TextDecoder();
      let buffer = "";
      while (!connection.aborted) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let boundary;
        while (!connection.aborted && (boundary = /\r?\n\r?\n/.exec(buffer))) {
          const event = parseEvent(buffer.slice(0, boundary.index));
          buffer = buffer.slice(boundary.index + boundary[0].length);
          if (event) yield event;
        }
      }
    } catch (err) {
      if (!signal?.aborted) throw err;
    } finally {
      connection.removeEventListener("abort", cancelReader);
      controller.abort();
      if (reader) {
        await reader.cancel().catch(() => {});
        reader.releaseLock();
      }
    }
  }
}
