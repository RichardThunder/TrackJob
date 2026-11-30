import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { PreviewTab } from "./tab.mjs";
import {
  BrowserActionError,
  BrowserControlInterrupted,
  BrowserSessionPausedError,
} from "./errors.mjs";
import { bounded, checkUrl, duration, requireInput } from "./actions.mjs";
import { access, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  writeJson,
  captureDocument,
  preloadStorage,
  restoreDocument,
} from "./checkpoint.mjs";

// Each entry locates the options argument in the corresponding public API.
const operations = {
  status: 0,
  snapshot: 0,
  navigate: 1,
  goBack: 0,
  goForward: 0,
  reload: 0,
  act: 1,
  click: 1,
  type: 2,
  fill: 2,
  hover: 1,
  select: 2,
  drag: 2,
  press: 1,
  scroll: 2,
  upload: 1,
  waitFor: 1,
  evaluate: 1,
  screenshot: 0,
  resize: 1,
  setAppearance: 1,
  handleDialog: 0,
  agent: 1,
  handoff: 0,
  resume: 0,
  renewViewerLease: 1,
  take: 1,
  release: 1,
  view: 2,
  input: 2,
};
const batchMethods = new Set([
  "navigate",
  "click",
  "fill",
  "press",
  "evaluate",
  "waitFor",
  "act",
  "snapshot",
  "reload",
]);

// Wait for sibling writes or context creations before retrying or cleaning up.
async function joinOperations(operations) {
  try {
    return await Promise.all(operations);
  } catch (error) {
    await Promise.allSettled(operations);
    throw error;
  }
}

export class PreviewSession extends EventEmitter {
  #tabs = new Map();
  #groups = new Map();
  #sequence = 0;
  #revision = 0;
  #closingTabs = new Set();
  #structure = Promise.resolve();
  #active;
  #last;
  #closing;
  #saved = Promise.resolve();
  #ready = false;
  #timer;
  #frame = (frame) => this.emit("frame", frame);
  frameSequence = 0;
  refSequence = 0;

  constructor(context, key, viewport, options) {
    super();
    Object.assign(this, {
      context,
      key,
      defaultViewport: viewport,
      options,
      id: "preview:" + randomUUID(),
      isolation: options.isolation ?? "profile",
      metadata: options.metadata ?? {},
      defaultColorScheme: "system",
    });
    this.#groups.set("default", {
      groupId: "default",
      name: "Default",
      isolated: false,
      context,
    });
    this.#watch(context, "default");
    this.on("newListener", (name) => {
      if (name === "frame") queueMicrotask(() => this.#syncFrames());
    });
    this.on("removeListener", (name) => {
      if (name === "frame") this.#syncFrames();
    });
    context.once("close", () => {
      clearTimeout(this.#timer);
      this.#ready = false;
      for (const group of this.#groups.values())
        if (group.isolated) void group.context.close().catch(() => {});
      this.emit("close");
    });
  }
  #syncFrames() {
    for (const tab of this.#tabs.values()) {
      const wanted = tab === this.#active && this.listenerCount("frame") > 0;
      if (wanted && !tab.listeners("frame").includes(this.#frame))
        tab.on("frame", this.#frame);
      if (!wanted) tab.off("frame", this.#frame);
    }
  }
  #watch(context, groupId) {
    context.pages().forEach((page) => this.#register(page, groupId));
    context.on("page", (page) => this.#register(page, groupId));
  }
  #register(page, groupId) {
    const id = "tab-" + ++this.#sequence;
    const tab = new PreviewTab(this, page, id, groupId);
    this.#tabs.set(id, tab);
    this.#last = tab;
    this.#active ??= tab;
    for (const name of [
      "state",
      "navigation",
      "dialog",
      "filechooser",
      "console",
    ])
      tab.on(name, (data) =>
        this.emit(name, { ...data, tabId: tab.activeTabId }),
      );
    tab.once("close", () => {
      this.#closingTabs.delete(tab.activeTabId);
      if (this.#tabs.get(tab.activeTabId) === tab)
        this.#tabs.delete(tab.activeTabId);
      if (this.#active === tab) this.#active = this.#tabs.values().next().value;
      this.#changed();
    });
    this.#changed();
    return tab;
  }
  #changed() {
    this.#revision++;
    this.#syncFrames();
    this.emit("tabs", this.tabs());
    if (!this.#ready || this.#closing) return;
    clearTimeout(this.#timer);
    this.#timer = setTimeout(
      () => this.saveState().catch((err) => this.emit("checkpointError", err)),
      50,
    ).unref();
  }
  get viewport() {
    return this.#active?.viewport ?? this.defaultViewport;
  }
  get colorScheme() {
    return this.#active?.colorScheme ?? this.defaultColorScheme;
  }
  #withStructure(run) {
    const pending = this.#structure.then(run);
    this.#structure = pending.catch(() => {});
    return pending;
  }
  get control() {
    return (this.#active ?? this.#last)?.control;
  }
  get paused() {
    return this.#active?.paused ?? false;
  }
  get activeTabId() {
    return this.#active?.activeTabId;
  }
  get page() {
    return this.tab(this.activeTabId).page;
  }
  tab(id) {
    const tab = this.#tabs.get(id);
    if (!tab)
      throw new BrowserActionError("Tab not found", "TAB_NOT_FOUND", {
        tabId: id,
      });
    return tab;
  }
  tabs() {
    return [...this.#tabs.values()].map((t) => ({
      tabId: t.activeTabId,
      groupId: t.groupId,
      url: t.page.url(),
      active: t === this.#active,
    }));
  }
  listTabGroups() {
    return [...this.#groups.values()].map(({ context, ...group }) => ({
      ...group,
      tabIds: this.tabs()
        .filter((t) => t.groupId === group.groupId)
        .map((t) => t.tabId),
    }));
  }
  async #addGroup({
    name,
    isolated = false,
    groupId = randomUUID(),
    storageFile,
  }) {
    requireInput(
      typeof name === "string" && name.trim() && typeof isolated === "boolean",
      "Invalid group",
    );
    const context = isolated
      ? await this.options.newContext(storageFile)
      : this.context;
    if (isolated) this.#watch(context, groupId);
    this.#groups.set(groupId, { name, isolated, groupId, context });
    return groupId;
  }
  async createTabGroup(name, { isolated = false } = {}) {
    const id = await this.#withStructure(() =>
      this.#addGroup({ name, isolated }),
    );
    this.#changed();
    return this.listTabGroups().find((g) => g.groupId === id);
  }
  #groupTabs(id) {
    requireInput(this.#groups.has(id), "Unknown group");
    return [...this.#tabs.values()].filter((t) => t.groupId === id);
  }
  async handoffGroup(id) {
    await Promise.all(this.#groupTabs(id).map((tab) => tab.handoff()));
  }
  async resumeGroup(id) {
    await Promise.all(this.#groupTabs(id).map((tab) => tab.resume()));
  }
  async closeTabGroup(id) {
    return this.#withStructure(async () => {
      const group = this.#groups.get(id);
      requireInput(group && id !== "default", "Invalid group");
      const tabs = this.#groupTabs(id);
      for (const tab of tabs) this.#closingTabs.add(tab.activeTabId);
      try {
        if (this.#closingTabs.size === this.#tabs.size)
          await this.context.newPage();
        await joinOperations(
          tabs.map(async (tab) => {
            await tab.dismissPendingDialog();
            await tab.page.close();
          }),
        );
        if (group.isolated) await group.context.close();
        this.#groups.delete(id);
        this.#changed();
      } finally {
        for (const tab of tabs) this.#closingTabs.delete(tab.activeTabId);
      }
    });
  }
  async #activate(tab) {
    if (tab !== this.#active) this.#active?.invalidate();
    this.#active = tab;
    await tab.page.bringToFront();
    await tab.applyAppearance();
    this.#changed();
    return tab.activeTabId;
  }
  async newTab(url, opts = {}) {
    const groupId = opts.groupId ?? "default";
    if (url !== undefined) url = await checkUrl(url, this.options);
    requireInput(
      [
        undefined,
        "load",
        "commit",
        "networkidle",
        "domcontentloaded",
        "none",
      ].includes(opts.waitUntil),
      "Invalid waitUntil",
    );
    const { activate = true } = opts;
    requireInput(typeof activate === "boolean", "Invalid activate");
    duration(opts.timeoutMs ?? this.options.timeoutMs);
    const tab = await this.#withStructure(async () => {
      const group = this.#groups.get(groupId);
      requireInput(group, "Unknown group");
      const page = await group.context.newPage();
      const created = [...this.#tabs.values()].find((t) => t.page === page);
      created.groupId = groupId;
      if (activate && !this.#active?.control.controller)
        await this.#activate(created);
      else await created.applyAppearance();
      return created;
    });
    await tab.storageObserver;
    if (url !== undefined) await tab.navigate(url, opts);
    this.#changed();
    return tab.activeTabId;
  }
  selectTab(id, opts) {
    const tab = this.tab(id);
    return tab.structural(() => this.#activate(tab), opts);
  }
  async closeTab(id, opts) {
    const timeoutMs = duration(opts?.timeoutMs ?? this.options.timeoutMs);
    const deadline = timeoutMs ? performance.now() + timeoutMs : Infinity;
    const remainingMs = () =>
      timeoutMs ? Math.max(1, Math.ceil(deadline - performance.now())) : 0;
    const assertNotExpired = () => {
      if (performance.now() >= deadline)
        throw new DOMException("Browser operation timed out", "TimeoutError");
    };
    const assertCanClose = (member) => {
      member.control.assertOpen();
      if (member.control.controller !== null)
        throw new BrowserControlInterrupted({
          message: "A human controls this tab.",
          reason: "humanControl",
        });
      if (member.paused && !opts?.resume) throw new BrowserSessionPausedError();
    };
    assertCanClose(this.tab(id));
    const reserve = this.#withStructure(() => {
      assertNotExpired();
      const member = this.tab(id);
      assertCanClose(member);
      if (this.#closingTabs.has(id))
        throw new BrowserActionError("Tab is already closing");
      if (this.#tabs.size - this.#closingTabs.size <= 1)
        throw new BrowserActionError(
          "Cannot close the last remaining tab",
          "LAST_TAB",
          { tabId: id },
        );
      this.#closingTabs.add(id);
      return member;
    });
    void reserve.catch(() => {});
    const tab = await bounded(reserve, remainingMs());
    const generation = tab.control.generation;
    let active = true;
    const modalClose = Promise.withResolvers();
    const authorized = () =>
      active &&
      performance.now() < deadline &&
      this.#closingTabs.has(id) &&
      generation === tab.control.generation &&
      tab.control.agentCanActNow("runner") &&
      (!tab.paused || opts?.resume);
    const closeModal = async () => {
      if (!tab.pendingDialog || !authorized()) return;
      await tab.dismissPendingDialog();
      if (authorized()) modalClose.resolve(tab.page.close());
    };
    const queueBudget = remainingMs();
    const queued = tab.structural(
      () => {
        assertNotExpired();
        if (!authorized()) throw new BrowserControlInterrupted();
        return tab.page.close();
      },
      { ...opts, timeoutMs: queueBudget },
    );
    // Avoid unhandled rejections if modalClose or the shared timeout settles first.
    void queued.catch(() => {});
    try {
      tab.on("dialog", closeModal);
      void closeModal();
      assertNotExpired();
      await bounded(Promise.race([queued, modalClose.promise]), remainingMs());
    } catch (error) {
      if (!tab.page.isClosed()) throw error;
    } finally {
      active = false;
      tab.off("dialog", closeModal);
      this.#closingTabs.delete(id);
    }
  }
  async parallel(tasks, { maxConcurrency = 4 } = {}) {
    requireInput(
      Array.isArray(tasks) &&
        Number.isSafeInteger(maxConcurrency) &&
        maxConcurrency > 0,
      "Invalid batch",
    );
    const jobs = tasks.map((task) => {
      requireInput(
        task && batchMethods.has(task.method) && Array.isArray(task.args ?? []),
        "Invalid batch operation",
      );
      return { ...task, tab: this.tab(task.tabId) };
    });
    const results = new Array(tasks.length);
    let next = 0;
    const worker = async () => {
      try {
        while (next < jobs.length) {
          const i = next++;
          const { method, args = [], tab } = jobs[i];
          const value = await tab[method](...args);
          results[i] = ["navigate", "reload"].includes(method) ? null : value;
        }
      } catch (error) {
        next = jobs.length;
        throw error;
      }
    };
    const completed = await Promise.allSettled(
      Array.from({ length: Math.min(maxConcurrency, jobs.length) }, worker),
    );
    const failed = completed.find((result) => result.status === "rejected");
    if (failed) throw failed.reason;
    return results;
  }
  setMetadata(metadata) {
    requireInput(
      metadata && typeof metadata === "object" && !Array.isArray(metadata),
      "Invalid metadata",
    );
    this.metadata = structuredClone(metadata);
    return this.saveState();
  }
  saveState() {
    return this.withCheckpoint();
  }
  withCheckpoint(after) {
    const save = async () => {
      let revision;
      do {
        revision = this.#revision;
        try {
          await this.#checkpoint(revision);
        } catch (error) {
          if (revision === this.#revision) throw error;
        }
      } while (revision !== this.#revision);
      return after?.();
    };
    this.#saved = this.#saved.then(save, save);
    return this.#saved;
  }
  async #checkpoint(revision) {
    const dir = this.options.directory;
    if (!dir) return;
    const generation = randomUUID();
    const captureGroup = async ({ context, ...group }) => {
      if (group.isolated || group.groupId === "default") {
        group.storageFile = group.groupId + "." + generation + ".storage.json";
        await writeJson(
          dir,
          group.storageFile,
          await context.storageState({ indexedDB: true }),
        );
      }
      return group;
    };
    const captureTab = async (tab) => {
      const page = tab.page;
      let doc = {
        url: page.url(),
        title: "",
        sessionStorage: {},
        formDraft: [],
        scroll: { x: 0, y: 0 },
      };
      const byOrigin = structuredClone(tab.sessionStorageByOrigin);
      if (!tab.pendingDialog && !page.isClosed()) {
        const modal = Promise.withResolvers();
        const onDialog = () => modal.resolve(null);
        page.once("dialog", onDialog);
        try {
          const captured = await Promise.race([
            page.evaluate(captureDocument),
            modal.promise,
          ]);
          if (captured) {
            const { storageEntries, ...snapshot } = captured;
            doc = {
              ...snapshot,
              sessionStorage: Object.fromEntries(storageEntries),
            };
            byOrigin[new URL(doc.url).origin] = doc.sessionStorage;
          }
        } catch (err) {
          if (
            !page.isClosed() &&
            !String(err).includes("Execution context was destroyed")
          )
            throw err;
        } finally {
          page.off("dialog", onDialog);
        }
      }
      if (!page.isClosed())
        return {
          tabId: tab.activeTabId,
          groupId: tab.groupId,
          viewport: tab.viewport,
          colorScheme: tab.colorScheme,
          ...doc,
          sessionStorageByOrigin: byOrigin,
        };
    };
    const [groups, documents] = await joinOperations([
      joinOperations([...this.#groups.values()].map(captureGroup)),
      joinOperations([...this.#tabs.values()].map(captureTab)),
    ]);
    const tabs = documents.filter(Boolean);
    const { key, isolation, metadata, activeTabId } = this;
    if (revision !== this.#revision) return;
    await writeJson(dir, "checkpoint.json", {
      key,
      isolation,
      metadata,
      viewport: this.defaultViewport,
      colorScheme: this.defaultColorScheme,
      activeTabId,
      groups,
      tabs,
    });
    const current = new Set(groups.map((g) => g.storageFile));
    for (const file of await readdir(dir)) {
      if (
        /^(?:default|[a-f0-9-]{36})\.[a-f0-9-]{36}\.storage\.json$/.test(
          file,
        ) &&
        !current.has(file)
      )
        await rm(join(dir, file), { force: true });
    }
  }
  async initialize(state) {
    if (state) {
      this.metadata = state.metadata;
      this.defaultColorScheme = state.colorScheme ?? "system";
      await joinOperations(
        state.groups
          .filter((g) => g.groupId !== "default")
          .map((g) => this.#addGroup(g)),
      );
      const initial = [...this.#tabs.values()];
      this.#sequence = Math.max(
        this.#sequence,
        ...state.tabs.map((t) => Number(t.tabId.slice(4))),
      );
      const restored = await Promise.all(
        state.tabs.map(async (data) => {
          const group =
            this.#groups.get(data.groupId) ?? this.#groups.get("default");
          const allocate = async () => {
            const page = await group.context.newPage();
            const tab = [...this.#tabs.values()].find((t) => t.page === page);
            this.#tabs.delete(tab.activeTabId);
            tab.restoreId(data.tabId);
            this.#tabs.set(data.tabId, tab);
            tab.groupId = group.groupId;
            tab.viewport = this.options.viewport
              ? this.defaultViewport
              : (data.viewport ?? this.defaultViewport);
            tab.colorScheme = data.colorScheme ?? this.defaultColorScheme;
            await tab.applyAppearance();
            return tab;
          };
          let tab = await allocate();
          const page = tab.page;
          const dismiss = () => void tab.dismissPendingDialog();
          page.on("dialog", dismiss);
          const timeout = Math.min(this.options.timeoutMs || 15000, 15000);
          const restore = async () => {
            await preloadStorage(tab, data);
            if (data.url === "about:blank") return;
            const target = await checkUrl(data.url, this.options);
            await page.goto(target, { waitUntil: "domcontentloaded", timeout });
            await page.evaluate(restoreDocument, data);
          };
          try {
            await bounded(restore(), timeout);
          } catch (error) {
            this.emit("restoreError", {
              tabId: data.tabId,
              url: data.url,
              error,
            });
            await page.close();
            tab = await allocate();
          } finally {
            page.off("dialog", dismiss);
          }
          return tab;
        }),
      );
      await Promise.all(initial.map((t) => t.page.close()));
      for (const tab of restored) this.#tabs.delete(tab.activeTabId);
      this.#tabs = new Map([
        ...restored.map((t) => [t.activeTabId, t]),
        ...this.#tabs,
      ]);
      this.#active =
        this.#tabs.get(state.activeTabId) ?? this.#tabs.values().next().value;
      if (this.#active) await this.#activate(this.#active);
    }
    if (!this.#active) await this.context.newPage();
    await this.#active.storageObserver;
    this.#ready = true;
  }
  close() {
    if (!this.#closing) {
      this.#closing = this.#shutdown();
      this.options.onClosing?.(this.#closing);
    }
    return this.#closing;
  }
  async #shutdown() {
    clearTimeout(this.#timer);
    this.#ready = false;
    try {
      await Promise.all(
        [...this.#tabs.values()].map((t) =>
          t.pendingDialog?.dismiss().catch(() => {}),
        ),
      );
      if (
        !this.options.directory ||
        (await access(this.options.directory).then(
          () => true,
          (err) => {
            if (err.code === "ENOENT") return false;
            throw err;
          },
        ))
      )
        await this.saveState();
    } finally {
      await Promise.all(
        [...this.#groups.values()]
          .filter((g) => g.isolated)
          .map((g) => g.context.close()),
      );
      await this.context.close();
    }
  }
}

for (const [method, index] of Object.entries(operations)) {
  PreviewSession.prototype[method] = function (...args) {
    let tab;
    try {
      tab = this.tab(args[index]?.tabId ?? this.activeTabId);
    } catch (err) {
      return Promise.reject(err);
    }
    return tab[method](...args);
  };
}
