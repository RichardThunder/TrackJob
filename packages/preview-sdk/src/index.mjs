import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "playwright";
import {
  BrowserControlInterrupted,
  BrowserSessionNotFoundError,
} from "./errors.mjs";
import { duration, requireInput } from "./actions.mjs";
import { resolveViewport } from "./presets.mjs";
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
  #closed = false;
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
    const directory = resolve(
      this.profileRoot,
      createHash("sha256").update(key).digest("hex"),
    );
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const viewport = resolveViewport(overrides.viewport ?? this.viewport);
    const context = await chromium.launchPersistentContext(directory, {
      timeout: options.timeoutMs,
      acceptDownloads: false,
      ...this.launchOptions,
      ...overrides.launchOptions,
      viewport,
    });
    try {
      context.setDefaultTimeout(options.timeoutMs);
      context.setDefaultNavigationTimeout(options.timeoutMs);
      if (!context.pages().length) await context.newPage();
      const session = new PreviewSession(context, key, viewport, options);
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
    this.#closed = true;
    while (this.#opening.size || this.#byId.size) {
      await Promise.allSettled(this.#opening.values());
      await Promise.all(this.list().map((session) => session.close()));
    }
  }
}
