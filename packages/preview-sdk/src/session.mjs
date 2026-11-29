import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { SessionControl } from "./session-control.mjs";
import {
  PreviewSdkError,
  BrowserActionError,
  BrowserControlInterrupted,
  BrowserSessionPausedError,
} from "./errors.mjs";
import { resolveViewport } from "./presets.mjs";
import { attachDiagnostics, captureSnapshot, invalidate } from "./snapshot.mjs";
import {
  bounded,
  checkUrl,
  coords,
  duration,
  evaluateExpression,
  executeAction,
  requireInput,
  waitForCondition,
} from "./actions.mjs";
import { Screencast } from "./screencast.mjs";

const targetOf = (value) =>
  typeof value === "string" ? { locator: value } : value;
function actionFailure(error) {
  if (error instanceof PreviewSdkError || error.name === "TimeoutError")
    throw error;
  throw new BrowserActionError(error.message);
}
function dialogInfo(dialog) {
  return (
    dialog && {
      type: dialog.type(),
      message: dialog.message(),
      defaultValue: dialog.defaultValue(),
    }
  );
}
export class PreviewSession extends EventEmitter {
  #tabs = new Map();
  #active;
  #next = 0;
  #paused = false;
  #viewerTimeout;
  #cast;
  #closing;
  #shutdownSignal = new AbortController();
  refSequence = 0;

  constructor(context, key, viewport, options) {
    super();
    Object.assign(this, {
      id: "preview:" + randomUUID(),
      context,
      key,
      viewport,
      options,
      colorScheme: "system",
    });
    this.control = new SessionControl("runner", () => {
      for (const tab of this.#tabs.values()) invalidate(tab);
      this.#state();
    });
    this.#cast = new Screencast(this);
    context.pages().forEach((page) => this.#register(page));
    context.on("page", (page) => this.#register(page));
    context.once("close", () => {
      this.#shutdownSignal.abort();
      clearTimeout(this.#viewerTimeout);
      void this.#cast.close();
      void this.control.close();
      this.emit("close");
    });
  }
  get paused() {
    return this.#paused;
  }
  get page() {
    return this.#tab().page;
  }
  get activeTabId() {
    return this.#active?.id;
  }
  #state() {
    this.emit("state", {
      owner: this.control.controller,
      paused: this.#paused,
      activeTabId: this.activeTabId,
    });
  }
  tabs() {
    return [...this.#tabs.values()].map(({ id, page }) => ({
      tabId: id,
      url: page.url(),
      active: id === this.activeTabId,
    }));
  }
  #register(page) {
    for (const tab of this.#tabs.values()) if (tab.page === page) return tab;
    const tab = {
      id: "tab-" + ++this.#next,
      page,
      refs: new Map(),
      snapshotId: 0,
      navigationGeneration: 0,
      dialog: null,
      chooser: null,
      loading: false,
      title: "",
    };
    this.#tabs.set(tab.id, tab);
    this.#active ??= tab;
    attachDiagnostics(this, tab);
    page.on("framenavigated", (frame) => {
      if (frame !== page.mainFrame()) return;
      invalidate(tab);
      tab.navigationGeneration++;
      tab.chooser = null;
      this.emit("navigation", { tabId: tab.id, url: page.url() });
    });
    function documentRequest(req) {
      if (!req.isNavigationRequest()) return false;
      // Playwright may receive an initial navigation before its frame exists.
      try {
        return req.frame() === page.mainFrame();
      } catch {
        return false;
      }
    }
    page.on("request", (req) => {
      if (documentRequest(req)) tab.loading = true;
    });
    page.on("requestfailed", (req) => {
      if (documentRequest(req)) tab.loading = false;
    });
    page.on("domcontentloaded", () => {
      tab.loading = false;
    });
    page.on("load", () => {
      tab.loading = false;
    });
    page.on("dialog", (dialog) => {
      tab.dialog = dialog;
      tab.interrupt?.();
      this.emit("dialog", { tabId: tab.id, ...dialogInfo(dialog) });
    });
    page.on("filechooser", (chooser) => {
      tab.chooser = chooser;
      this.emit("filechooser", {
        tabId: tab.id,
        multiple: chooser.isMultiple(),
      });
    });
    page.once("close", () => {
      invalidate(tab);
      this.#tabs.delete(tab.id);
      if (tab === this.#active) this.#active = this.#tabs.values().next().value;
      void this.#cast.refresh().catch(() => {});
      this.emit("tabs", this.tabs());
    });
    this.emit("tabs", this.tabs());
    return tab;
  }
  #tab(id = this.activeTabId) {
    const tab = this.#tabs.get(id);
    if (!tab)
      throw new BrowserActionError("Tab not found", "TAB_NOT_FOUND", {
        tabId: id,
      });
    return tab;
  }
  async #activate(tab) {
    if (this.#active !== tab) {
      if (this.#active) invalidate(this.#active);
      this.#active = tab;
    }
    await tab.page.bringToFront();
    await tab.page.setViewportSize(this.viewport);
    await tab.page.emulateMedia({
      colorScheme: this.colorScheme === "system" ? null : this.colorScheme,
    });
    await this.#cast.refresh();
    this.emit("tabs", this.tabs());
    return tab.id;
  }
  newTab(url, options = {}) {
    return this.#agent(
      async () => {
        if (url !== undefined) url = await checkUrl(url, this.options);
        const nav = this.#navOptions(options, true);
        const tab = this.#register(await this.context.newPage());
        await this.#activate(tab);
        if (url !== undefined)
          await this.#interruptible(tab, () => this.#goto(tab.page, url, nav));
        return tab.id;
      },
      options,
      true,
    ).catch(actionFailure);
  }
  selectTab(id, options) {
    return this.#agent(() => this.#activate(this.#tab(id)), options, true);
  }
  closeTab(id, options) {
    return this.#agent(
      async () => {
        const tab = this.#tab(id);
        if (this.#tabs.size <= 1)
          throw new BrowserActionError(
            "Cannot close the last remaining tab",
            "LAST_TAB",
            { tabId: tab.id },
          );
        await tab.dialog?.dismiss().catch(() => {});
        await tab.page.close();
        if (this.#active) await this.#activate(this.#active);
      },
      options,
      true,
    );
  }
  async status() {
    return this.control.observe(async () => {
      const tab = this.#active;
      if (tab && !tab.dialog)
        tab.title = await bounded(tab.page.title(), 300).catch(() => tab.title);
      return {
        id: this.id,
        key: this.key,
        activeTabId: tab?.id,
        url: tab?.page.url(),
        title: tab?.title,
        loading: !!tab?.loading,
        viewport: this.viewport,
        colorScheme: this.colorScheme,
        owner: this.control.controller,
        paused: this.#paused,
        pendingDialog: dialogInfo(tab?.dialog),
        pendingFileChooser: tab?.chooser
          ? { multiple: tab.chooser.isMultiple() }
          : null,
        tabs: this.tabs(),
      };
    });
  }
  snapshot(options) {
    return captureSnapshot(this, this.#tab(), options);
  }
  #navOptions(
    { waitUntil = "domcontentloaded", timeoutMs = this.options.timeoutMs },
    allowNone = false,
  ) {
    requireInput(
      ["load", "domcontentloaded", "networkidle", "commit"].includes(
        waitUntil,
      ) ||
        (allowNone && waitUntil === "none"),
      "Invalid waitUntil",
    );
    return { waitUntil, timeout: duration(timeoutMs) };
  }
  #goto(page, url, nav) {
    if (nav.waitUntil !== "none") return page.goto(url, nav);
    const navigation = page
      .goto(url, { ...nav, waitUntil: "domcontentloaded" })
      .catch(() => {});
    this.control.track(navigation);
    return null;
  }
  navigate(url, options = {}) {
    return this.agent(async (page) => {
      const checkedUrl = await checkUrl(url, this.options);
      return this.#goto(page, checkedUrl, this.#navOptions(options, true));
    }, options).catch(actionFailure);
  }
  goBack(options = {}) {
    return this.agent(
      (page) => page.goBack(this.#navOptions(options)),
      options,
    ).catch(actionFailure);
  }
  goForward(options = {}) {
    return this.agent(
      (page) => page.goForward(this.#navOptions(options)),
      options,
    ).catch(actionFailure);
  }
  reload(options = {}) {
    return this.agent(
      (page) => page.reload(this.#navOptions(options)),
      options,
    ).catch(actionFailure);
  }
  act(action, options = {}) {
    return this.agent(
      () =>
        executeAction(this, this.#tab(), {
          ...action,
          timeoutMs: options.timeoutMs ?? action.timeoutMs,
        }),
      options,
    );
  }
  click(target, opts = {}) {
    return this.act({ ...targetOf(target), ...opts, type: "click" }, opts);
  }
  type(target, text, opts = {}) {
    return this.act({ ...targetOf(target), text, ...opts, type: "type" }, opts);
  }
  fill(target, value, opts = {}) {
    return this.act(
      { ...targetOf(target), value, ...opts, type: "fill" },
      opts,
    );
  }
  hover(target, opts = {}) {
    return this.act({ ...targetOf(target), ...opts, type: "hover" }, opts);
  }
  select(target, values, opts = {}) {
    return this.act(
      { ...targetOf(target), values, ...opts, type: "select" },
      opts,
    );
  }
  drag(source, target, opts = {}) {
    return this.act(
      {
        source: targetOf(source),
        target: targetOf(target),
        ...opts,
        type: "drag",
      },
      opts,
    );
  }
  press(key, opts = {}) {
    return this.act({ key, ...opts, type: "press" }, opts);
  }
  scroll(deltaX, deltaY, opts = {}) {
    return this.act({ deltaX, deltaY, ...opts, type: "scroll" }, opts);
  }
  upload(paths, opts = {}) {
    return this.act({ paths, ...opts, type: "upload" }, opts);
  }
  waitFor(conditions, opts = {}) {
    return this.agent(
      () =>
        waitForCondition(this.#tab(), {
          ...conditions,
          timeoutMs:
            opts.timeoutMs ?? conditions.timeoutMs ?? this.options.timeoutMs,
        }),
      { ...conditions, ...opts },
    );
  }
  evaluate(expression, opts = {}) {
    return this.agent(
      () =>
        evaluateExpression(this.#tab(), expression, {
          ...opts,
          timeoutMs: opts.timeoutMs ?? this.options.timeoutMs,
        }),
      opts,
    );
  }
  screenshot({ fullPage, type = "png", quality, savePath, ...opts } = {}) {
    return this.agent((page) => {
      requireInput(
        type === "png" || type === "jpeg",
        "Invalid screenshot type",
      );
      requireInput(
        fullPage === undefined || typeof fullPage === "boolean",
        "Invalid fullPage",
      );
      requireInput(
        quality === undefined ||
          (type === "jpeg" &&
            Number.isInteger(quality) &&
            quality >= 0 &&
            quality <= 100),
        "Invalid screenshot quality",
      );
      requireInput(
        savePath === undefined ||
          (typeof savePath === "string" && savePath.length > 0),
        "Invalid savePath",
      );
      return page.screenshot({
        fullPage,
        type,
        quality,
        path: savePath,
        timeout: opts.timeoutMs,
      });
    }, opts).catch(actionFailure);
  }
  resize(size, opts) {
    return this.agent(async (page) => {
      const viewport = resolveViewport(size);
      await page.setViewportSize(viewport);
      this.viewport = viewport;
      await this.#cast.refresh();
      return viewport;
    }, opts);
  }
  setAppearance(scheme, opts) {
    return this.agent(async (page) => {
      requireInput(
        ["system", "dark", "light"].includes(scheme),
        "Invalid color scheme",
      );
      await page.emulateMedia({
        colorScheme: scheme === "system" ? null : scheme,
      });
      this.colorScheme = scheme;
    }, opts);
  }
  async #dialog({ accept = true, promptText, tabId } = {}) {
    requireInput(
      typeof accept === "boolean" &&
        (promptText === undefined || typeof promptText === "string"),
      "Invalid dialog response",
    );
    const tab = this.#tab(tabId),
      dialog = tab.dialog;
    if (!dialog)
      throw new BrowserActionError("No pending dialog", "NO_PENDING_DIALOG");
    if (accept) await dialog.accept(promptText);
    else await dialog.dismiss();
    if (tab.dialog === dialog) tab.dialog = null;
  }
  handleDialog(opts = {}) {
    return this.#agent(() => this.#dialog(opts), opts, true);
  }
  // Release the command queue when Chromium opens a modal inside a pending click/evaluate.
  async #interruptible(tab, run) {
    if (!tab) return run();
    const pending = () =>
      new BrowserActionError(
        "Handle the pending dialog first",
        "DIALOG_PENDING",
      );
    if (tab.dialog) throw pending();
    const signal = new Promise((_, reject) => {
      tab.interrupt = () => reject(pending());
    });
    try {
      return await Promise.race([run(), signal]);
    } finally {
      tab.interrupt = null;
    }
  }
  #agent(
    run,
    { resume = false, timeoutMs = this.options.timeoutMs } = {},
    allowDialog = false,
  ) {
    duration(timeoutMs);
    const deadline = timeoutMs ? performance.now() + timeoutMs : undefined;
    return this.control.agent(
      "runner",
      async () => {
        if (this.#paused && !resume) throw new BrowserSessionPausedError();
        if (this.#paused) {
          this.#paused = false;
          this.#state();
        }
        const signal = this.#shutdownSignal.signal;
        const closed = Promise.withResolvers();
        const stop = () =>
          closed.reject(new BrowserControlInterrupted({ reason: "closed" }));
        signal.addEventListener("abort", stop, { once: true });
        const work = Promise.race([
          closed.promise,
          Promise.resolve().then(() =>
            allowDialog ? run() : this.#interruptible(this.#active, run),
          ),
        ]).finally(() => signal.removeEventListener("abort", stop));
        // A host callback may keep running after its caller times out. Drain it before
        // granting another operator control, or release it when the context is closed.
        this.control.track(work);
        return bounded(work, timeoutMs);
      },
      deadline,
    );
  }
  agent(run, opts) {
    return this.#agent(() => run(this.#tab().page), opts);
  }
  async handoff() {
    this.#paused = true;
    for (const tab of this.#tabs.values()) invalidate(tab);
    this.#state();
    await this.control.system(async () => {});
  }
  resume() {
    return this.#agent(async () => {}, { resume: true }, true);
  }
  renewViewerLease(viewer) {
    if (!viewer || viewer !== this.control.controller) return;
    clearTimeout(this.#viewerTimeout);
    this.#viewerTimeout = setTimeout(
      () => this.control.disconnect(viewer).catch(() => {}),
      this.options.viewerTimeoutMs,
    ).unref();
  }
  async take(viewer) {
    requireInput(
      typeof viewer === "string" && viewer.length,
      "Expected viewer id",
    );
    await this.control.take(viewer);
    this.#paused = true;
    this.renewViewerLease(viewer);
    this.#state();
  }
  async release(viewer) {
    requireInput(
      typeof viewer === "string" && viewer.length,
      "Expected viewer id",
    );
    if (viewer === this.control.controller) clearTimeout(this.#viewerTimeout);
    await this.control.release(viewer);
  }
  async view(after = 0, viewer) {
    this.control.assertOpen();
    requireInput(
      Number.isSafeInteger(after) && after >= 0,
      "Invalid frame sequence",
    );
    this.renewViewerLease(viewer);
    await this.#cast.poll();
    const frame = this.#cast.frame;
    return {
      frame: frame?.sequence > after ? frame : null,
      owner: this.control.controller,
      paused: this.#paused,
      viewport: this.viewport,
    };
  }
  input(viewer, event) {
    requireInput(
      typeof viewer === "string" &&
        viewer.length &&
        event &&
        typeof event === "object" &&
        [null, Object.prototype].includes(Object.getPrototypeOf(event)),
      "Invalid viewer input",
    );
    this.renewViewerLease(viewer);
    const run = (e) =>
      e.type === "dialog"
        ? this.#dialog(e)
        : this.#interruptible(this.#tab(), () => this.#input(e));
    if (event.type === "mousemove" || event.type === "wheel") {
      coords(event);
      if (event.type === "wheel")
        requireInput(
          Number.isFinite(event.dx) && Number.isFinite(event.dy),
          "Invalid wheel deltas",
        );
      return this.control.humanLatest(viewer, event.type, event, run, (a, b) =>
        b.type === "wheel" ? { ...b, dx: a.dx + b.dx, dy: a.dy + b.dy } : b,
      );
    }
    return this.control.human(viewer, () => run(event));
  }
  async #input(event) {
    const e = { ...event };
    const page = this.page;
    const clamp = (n, min, max) => Math.max(min, Math.min(max, n));
    if (
      [
        "click",
        "dblclick",
        "mousedown",
        "mouseup",
        "mousemove",
        "wheel",
      ].includes(e.type)
    ) {
      coords(e);
      e.x = clamp(e.x, 0, this.viewport.width - 1);
      e.y = clamp(e.y, 0, this.viewport.height - 1);
    }
    switch (e.type) {
      case "click":
      case "dblclick":
        return executeAction(this, this.#tab(), {
          x: e.x,
          y: e.y,
          button: e.button,
          modifiers: e.modifiers,
          type: "click",
          clickCount: e.type === "dblclick" ? 2 : e.clickCount,
        });
      case "mousedown":
      case "mouseup":
      case "mousemove":
        await page.mouse.move(...coords(e));
        if (e.type === "mousemove") return;
        requireInput(
          ["left", "right", "middle"].includes(e.button ?? "left"),
          "Invalid button",
        );
        return e.type === "mousedown"
          ? page.mouse.down({ button: e.button })
          : page.mouse.up({ button: e.button });
      case "wheel":
        return executeAction(this, this.#tab(), {
          x: e.x,
          y: e.y,
          type: "scroll",
          deltaX: clamp(e.dx, -10000, 10000),
          deltaY: clamp(e.dy, -10000, 10000),
        });
      case "key":
        return executeAction(this, this.#tab(), {
          key: e.key,
          modifiers: e.modifiers,
          type: "press",
        });
      case "keydown":
      case "keyup":
        requireInput(typeof e.key === "string" && e.key, "Expected key");
        return e.type === "keydown"
          ? page.keyboard.down(e.key)
          : page.keyboard.up(e.key);
      case "text":
      case "paste":
        requireInput(
          typeof e.text === "string" && e.text.length <= 65536,
          "Expected at most 65536 characters",
        );
        return page.keyboard.insertText(e.text);
      case "navigate":
        return page.goto(
          await checkUrl(e.url, this.options),
          this.#navOptions({}),
        );
      case "reload":
        return page.reload(this.#navOptions({}));
      case "back":
        return page.goBack(this.#navOptions({}));
      case "forward":
        return page.goForward(this.#navOptions({}));
      case "upload":
        return executeAction(this, this.#tab(), e);
      default:
        requireInput(false, "Unsupported viewer input");
    }
  }
  close() {
    this.#closing ??= this.#shutdown();
    return this.#closing;
  }
  async #shutdown() {
    this.#shutdownSignal.abort();
    clearTimeout(this.#viewerTimeout);
    const drain = this.control.close();
    await Promise.allSettled(
      [...this.#tabs.values()].map((tab) => tab.dialog?.dismiss()),
    );
    await this.#cast.close();
    await this.context.close();
    await drain;
  }
}
