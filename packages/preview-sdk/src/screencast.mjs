// Serialize CDP attachment and detachment so a late frame cannot replace the active tab.
export class Screencast {
  #tail = Promise.resolve();
  #client;
  #page;
  #size;
  #timer;
  #until = 0;
  #closed = false;
  frame = null;

  constructor(session) {
    this.session = session;
    session.on("newListener", (name) => {
      if (name === "frame")
        queueMicrotask(() => this.refresh().catch(() => {}));
    });
    session.on("removeListener", (name) => {
      if (name === "frame") this.refresh().catch(() => {});
    });
  }
  poll() {
    this.#until =
      Date.now() +
      (this.session.options.screencastOptions?.idleTimeoutMs ?? 5000);
    return this.refresh();
  }
  refresh() {
    const work = this.#tail.then(() => this.#update());
    this.#tail = work.catch(() => {});
    return work;
  }
  async #update() {
    const session = this.session;
    clearTimeout(this.#timer);
    const push = session.listenerCount("frame") > 0;
    const remaining = this.#until - Date.now();
    const page =
      !this.#closed && (push || remaining > 0) && session.activeTabId
        ? session.page
        : null;
    if (!push && page)
      this.#timer = setTimeout(
        () => this.refresh().catch(() => {}),
        remaining,
      ).unref();
    if (
      this.#client &&
      this.#page === page &&
      this.#size?.width === session.viewport.width &&
      this.#size?.height === session.viewport.height
    )
      return;
    if (this.#client) {
      const old = this.#client;
      this.#client = null;
      this.frame = null;
      await old.send("Page.stopScreencast").catch(() => {});
      await old.detach().catch(() => {});
    }
    if (!page) return;
    const cdp = await session.context.newCDPSession(page);
    this.#client = cdp;
    this.#page = page;
    this.#size = { ...session.viewport };
    cdp.on("Page.screencastFrame", ({ data, sessionId }) => {
      void cdp.send("Page.screencastFrameAck", { sessionId }).catch(() => {});
      if (
        this.#client !== cdp ||
        !session.activeTabId ||
        session.page !== page ||
        this.#closed
      )
        return;
      this.frame = {
        sequence: ++session.workspace.frameSequence,
        jpeg: data,
        tabId: session.activeTabId,
      };
      session.emit("frame", this.frame);
    });
    const { quality = 65, everyNthFrame = 1 } =
      session.options.screencastOptions ?? {};
    try {
      await cdp.send("Page.startScreencast", {
        format: "jpeg",
        quality,
        everyNthFrame,
        maxWidth: session.viewport.width,
        maxHeight: session.viewport.height,
      });
    } catch (error) {
      this.#client = null;
      await cdp.detach().catch(() => {});
      throw error;
    }
  }
  close() {
    this.#closed = true;
    return this.refresh();
  }
}
