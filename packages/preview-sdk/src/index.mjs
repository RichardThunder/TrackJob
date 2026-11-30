import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdir, rm, copyFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "playwright";
import {
  BrowserControlInterrupted,
  BrowserSessionNotFoundError,
} from "./errors.mjs";
import { duration, requireInput } from "./actions.mjs";
import { resolveViewport } from "./presets.mjs";
import { readJson, writeJson, restoreContext } from "./checkpoint.mjs";
import { PreviewSession } from "./session.mjs";

export * from "./errors.mjs";
export * from "./presets.mjs";
export { SessionControl } from "./session-control.mjs";
export { PreviewSession };

function validateTimeouts({ timeoutMs, viewerTimeoutMs }) {
  duration(timeoutMs);
  requireInput(
    Number.isSafeInteger(viewerTimeoutMs) &&
      viewerTimeoutMs >= 1 &&
      viewerTimeoutMs <= 2147483647,
    "Invalid viewerTimeoutMs",
  );
}

export class PreviewBrowser extends EventEmitter {
  #byId = new Map();
  #byKey = new Map();
  #engine;
  #closing = new Map();
  #shutdownClosings;
  #closed = false;
  #shutdownPromise;
  #maintenance = new Map();
  #opening = new Map();

  constructor({ profileRoot, launchOptions = {}, viewport, ...options } = {}) {
    super();
    if (!profileRoot) throw new Error("profileRoot is required");
    this.profileRoot = resolve(profileRoot);
    this.launchOptions = launchOptions;
    this.viewport = resolveViewport(viewport);
    this.options = { timeoutMs: 20000, viewerTimeoutMs: 25000, ...options };
    validateTimeouts(this.options);
  }
  async open(key, options = {}) {
    if (this.#closed) throw new BrowserControlInterrupted({ reason: "closed" });
    if (this.#maintenance.has(key)) {
      await this.#maintenance.get(key);
      return this.open(key, options);
    }
    if (this.#closing.has(key)) {
      await this.#closing.get(key).catch(() => {});
      return this.open(key, options);
    }
    const existing = this.#byKey.get(key) ?? this.#opening.get(key);
    if (existing) {
      validateTimeouts({ ...this.options, ...options });
      return existing;
    }
    const pending = this.#launch(key, options);
    this.#opening.set(key, pending);
    try {
      return await pending;
    } finally {
      this.#opening.delete(key);
    }
  }
  async #launch(key, overrides) {
    const options = { ...this.options, ...overrides };
    validateTimeouts(options);
    const directory = this.directory(key);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const state =
      options.restore === false
        ? null
        : await readJson(directory, "checkpoint.json").catch((err) => {
            if (err.code !== "ENOENT") throw err;
            return null;
          });
    requireInput(
      !state ||
        overrides.isolation === undefined ||
        overrides.isolation === state.isolation,
      `Workspace uses ${state?.isolation} isolation. Pass restore: false to switch modes.`,
    );
    const isolation =
      overrides.isolation ??
      state?.isolation ??
      this.options.isolation ??
      "profile";
    requireInput(
      ["context", "profile"].includes(isolation),
      "Invalid isolation",
    );
    const viewport = resolveViewport(
      overrides.viewport ?? state?.viewport ?? this.viewport,
    );
    const launchOptions = { ...this.launchOptions, ...overrides.launchOptions };
    const engine = async () => {
      for (;;) {
        if (!this.#engine) {
          const pending = chromium.launch(launchOptions).then((browser) => {
            browser.once("disconnected", () => {
              if (this.#engine === pending) this.#engine = undefined;
            });
            return browser;
          });
          this.#engine = pending;
        }
        const pending = this.#engine;
        try {
          const browser = await pending;
          if (browser.isConnected()) return browser;
        } catch (error) {
          if (this.#engine === pending) this.#engine = undefined;
          throw error;
        }
        if (this.#engine === pending) this.#engine = undefined;
      }
    };
    let context;
    const newContext = async (storageFile) => {
      const browser = context?.browser() ?? (await engine());
      const storageState = storageFile
        ? await readJson(directory, storageFile)
        : undefined;
      const slot = await restoreContext(browser, {
        viewport,
        acceptDownloads: false,
        storageState,
      });
      slot.setDefaultTimeout(options.timeoutMs);
      slot.setDefaultNavigationTimeout(options.timeoutMs);
      return slot;
    };
    const primary = state?.groups.find(
      (g) => g.groupId === "default",
    )?.storageFile;
    context =
      isolation === "context"
        ? await newContext(primary)
        : await chromium.launchPersistentContext(directory, {
            timeout: options.timeoutMs,
            acceptDownloads: false,
            ...launchOptions,
            viewport,
          });
    try {
      if (isolation === "profile" && primary)
        await context.addCookies((await readJson(directory, primary)).cookies);
      context.setDefaultTimeout(options.timeoutMs);
      context.setDefaultNavigationTimeout(options.timeoutMs);
      const session = new PreviewSession(context, key, viewport, {
        ...options,
        isolation,
        directory,
        newContext,
        onClosing: (work) => {
          const tracked = work.finally(() => {
            if (this.#closing.get(key) === tracked) this.#closing.delete(key);
          });
          void tracked.catch(() => {});
          this.#closing.set(key, tracked);
          this.#shutdownClosings?.add(tracked);
        },
      });
      await session.initialize(state);
      this.#byId.set(session.id, session);
      this.#byKey.set(key, session);
      session.once("close", () => {
        this.#byId.delete(session.id);
        this.#byKey.delete(key);
        this.emit("session:close", session);
      });
      this.emit("session:open", session);
      return session;
    } catch (error) {
      await context.close();
      throw error;
    }
  }
  directory(key) {
    return resolve(
      this.profileRoot,
      createHash("sha256").update(key).digest("hex"),
    );
  }
  openWorkspace(key, opts) {
    return this.open(key, opts);
  }
  listWorkspaces() {
    return this.list();
  }
  async listSavedWorkspaces() {
    const entries = await readdir(this.profileRoot, {
      withFileTypes: true,
    }).catch((err) => {
      if (err.code === "ENOENT") return [];
      throw err;
    });
    const saved = new Map();
    await Promise.all(
      entries
        .filter(
          (entry) => entry.isDirectory() && /^[0-9a-f]{64}$/.test(entry.name),
        )
        .map(async (entry) => {
          const dir = resolve(this.profileRoot, entry.name);
          try {
            const state = await readJson(dir, "checkpoint.json");
            if (
              typeof state?.key === "string" &&
              this.directory(state.key) === dir &&
              ["profile", "context"].includes(state.isolation) &&
              Array.isArray(state.tabs) &&
              Array.isArray(state.groups)
            )
              saved.set(state.key, {
                key: state.key,
                isolation: state.isolation,
                metadata: state.metadata,
                active: false,
              });
          } catch (err) {
            if (err.code !== "ENOENT" && !(err instanceof SyntaxError))
              throw err;
          }
        }),
    );
    for (const { key, isolation, metadata, id } of this.list())
      saved.set(key, { key, isolation, metadata, active: true, id });
    return [...saved.values()].sort((a, b) => a.key.localeCompare(b.key));
  }
  getWorkspace(idOrKey) {
    return this.get(idOrKey) ?? this.getByKey(idOrKey);
  }
  async #exclusive(key, operation) {
    const pending = (this.#maintenance.get(key) ?? Promise.resolve())
      .catch(() => {})
      .then(operation);
    this.#maintenance.set(key, pending);
    try {
      return await pending;
    } finally {
      if (this.#maintenance.get(key) === pending) this.#maintenance.delete(key);
    }
  }
  deleteWorkspace(key) {
    return this.#exclusive(key, async () => {
      const session = await (this.#byKey.get(key) ?? this.#opening.get(key));
      await session?.close();
      await rm(this.directory(key), { recursive: true, force: true });
    });
  }
  async cloneWorkspace(sourceKey, targetKey) {
    requireInput(sourceKey !== targetKey, "Clone requires a new key");
    await this.#exclusive(targetKey, async () => {
      await this.#opening.get(targetKey);
      const source = await (this.#byKey.get(sourceKey) ??
        this.#opening.get(sourceKey));
      const from = this.directory(sourceKey),
        to = this.directory(targetKey);
      const copy = async () => {
        const state = await readJson(from, "checkpoint.json");
        await mkdir(to, { mode: 0o700 });
        try {
          for (const { storageFile } of state.groups)
            if (storageFile)
              await copyFile(
                resolve(from, storageFile),
                resolve(to, storageFile),
              );
          await writeJson(to, "checkpoint.json", {
            ...state,
            key: targetKey,
            isolation: "context",
          });
        } catch (err) {
          await rm(to, { recursive: true, force: true });
          throw err;
        }
      };
      if (source) await source.withCheckpoint(copy);
      else await copy();
    });
    return this.open(targetKey);
  }
  get(id) {
    return this.#byId.get(id);
  }
  getByKey(key) {
    return this.#byKey.get(key);
  }
  list() {
    return [...this.#byId.values()];
  }
  async close(id) {
    if (id !== undefined) {
      const session = this.get(id);
      if (!session) throw new BrowserSessionNotFoundError(id);
      return session.close();
    }
    this.#shutdownPromise ??= this.#shutdownAll().finally(() => {
      this.#shutdownPromise = undefined;
    });
    return this.#shutdownPromise;
  }
  async #shutdownAll() {
    this.#closed = true;
    const observedClosings = new Set(this.#closing.values());
    this.#shutdownClosings = observedClosings;
    let failure;
    const attempted = new Set();
    try {
      while (true) {
        const pending = [];
        for (const closing of observedClosings) {
          if (attempted.has(closing)) continue;
          attempted.add(closing);
          pending.push(closing);
        }
        for (const session of this.list()) {
          if (attempted.has(session)) continue;
          attempted.add(session);
          pending.push(session.close());
        }
        for (const closing of observedClosings) {
          if (attempted.has(closing)) continue;
          attempted.add(closing);
          pending.push(closing);
        }
        const opening = [...this.#opening.values()].filter(
          (openPromise) => !attempted.has(openPromise),
        );
        for (const openPromise of opening) attempted.add(openPromise);
        if (!pending.length && !opening.length) break;
        const [closeResults] = await Promise.all([
          pending.length ? Promise.allSettled(pending) : [],
          opening.length ? Promise.allSettled(opening) : null,
        ]);
        failure ??= closeResults.find((result) => result.status === "rejected");
      }
    } finally {
      if (this.#shutdownClosings === observedClosings) {
        this.#shutdownClosings = undefined;
      }
      const engine = this.#engine;
      this.#engine = undefined;
      try {
        await (await engine)?.close();
      } catch (error) {
        if (!failure) throw error;
      }
    }
    if (failure) throw failure.reason;
  }
}
