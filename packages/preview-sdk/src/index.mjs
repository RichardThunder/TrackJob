import { randomUUID, createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "playwright";
import { SessionControl } from "./session-control.mjs";

export { BrowserControlInterrupted } from "./session-control.mjs";

export class PreviewBrowser {
  #byId = new Map();
  #byKey = new Map();

  constructor({ profileRoot, launchOptions = {}, viewport = { width: 1120, height: 740 } }) {
    if (!profileRoot) throw new Error("profileRoot is required");
    this.profileRoot = resolve(profileRoot);
    this.launchOptions = launchOptions;
    this.viewport = viewport;
  }

  async open(key) {
    const existing = this.#byKey.get(key);
    if (existing) return existing;
    const pending = this.#launch(key);
    this.#byKey.set(key, pending);
    try {
      return await pending;
    } catch (error) {
      this.#byKey.delete(key);
      throw error;
    }
  }

  async #launch(key) {
    const directory = resolve(this.profileRoot, createHash("sha256").update(key).digest("hex"));
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const context = await chromium.launchPersistentContext(directory, {
      viewport: this.viewport,
      timeout: 20_000,
      acceptDownloads: false,
      ...this.launchOptions,
    });
    try {
      context.setDefaultTimeout(10_000);
      context.setDefaultNavigationTimeout(15_000);
      const page = context.pages()[0] ?? await context.newPage();
      const cdp = await context.newCDPSession(page);
      const session = new PreviewSession(context, page, cdp, this.viewport);
      this.#byId.set(session.id, session);
      context.once("close", () => {
        this.#byId.delete(session.id);
        this.#byKey.delete(key);
      });
      return session;
    } catch (error) {
      await context.close();
      throw error;
    }
  }

  get(id) {
    return this.#byId.get(id);
  }

  async close() {
    const sessions = await Promise.allSettled(this.#byKey.values());
    await Promise.allSettled(sessions.flatMap((r) => r.status === "fulfilled" ? [r.value.close()] : []));
  }
}

class PreviewSession {
  #frame = null;
  #capture = null;
  #seen = 0;
  #paused = false;
  #viewerTimeout = null;

  constructor(context, page, cdp, viewport) {
    this.id = "preview:" + randomUUID();
    this.context = context;
    this.page = page;
    context.once("close", () => clearTimeout(this.#viewerTimeout));
    this.cdp = cdp;
    this.viewport = viewport;
    this.control = new SessionControl("runner");
    cdp.on("Page.screencastFrame", ({ data, sessionId }) => {
      this.#frame = { sequence: ++this.#seen, jpeg: data };
      void cdp.send("Page.screencastFrameAck", { sessionId }).catch(() => {});
    });
  }

  #renewViewer(viewer) {
    if (!viewer || this.control.controller !== viewer) return;
    clearTimeout(this.#viewerTimeout);
    this.#viewerTimeout = setTimeout(() => {
      void this.control.disconnect(viewer).catch(() => {});
    }, 25_000);
    this.#viewerTimeout.unref();
  }

  async view(after = 0, viewer = null) {
    this.#renewViewer(viewer);
    // T3 Preview also uses Chromium's screencast frames and acknowledges each frame.
    this.#capture ??= this.cdp.send("Page.startScreencast", {
      format: "jpeg",
      quality: 65,
      maxWidth: this.viewport.width,
      maxHeight: this.viewport.height,
    }).catch((error) => {
      this.#capture = null;
      throw error;
    });
    await this.#capture;
    return {
      frame: this.#frame?.sequence > after ? this.#frame : null,
      owner: this.control.controller,
      paused: this.#paused,
      viewport: this.viewport,
    };
  }

  async agent(run, { resume = false } = {}) {
    if (this.#paused && !resume) throw new Error("浏览器等待人工处理");
    return this.control.agent("runner", async () => {
      if (this.#paused && !resume) throw new Error("浏览器等待人工处理");
      if (resume) this.#paused = false;
      return run(this.page);
    }, performance.now() + 20_000);
  }

  async handoff() {
    this.#paused = true;
    await this.control.system(async () => {});
  }

  async take(viewer) {
    await this.control.take(viewer);
    this.#paused = true;
    this.#renewViewer(viewer);
  }

  async release(viewer) {
    await this.control.release(viewer);
  }

  async input(viewer, event) {
    this.#renewViewer(viewer);
    await this.control.human(viewer, async () => {
      switch (event.type) {
        case "click":
          await this.page.mouse.click(event.x, event.y);
          break;
        case "wheel":
          await this.page.mouse.move(event.x, event.y);
          await this.page.mouse.wheel(event.dx, event.dy);
          break;
        case "key":
          await this.page.keyboard.press(event.key);
          break;
        case "text":
          await this.page.keyboard.insertText(event.text);
          break;
        default:
          throw new Error("Unsupported viewer input");
      }
    });
  }

  async close() {
    await this.control.close();
    await this.context.close();
  }
}
