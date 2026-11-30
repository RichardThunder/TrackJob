import { once } from "node:events";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { scenario } from "./workspace-scenario.mjs";
for (const mode of ["profile", "context"])
  test(
    mode + " workspace isolation, parallel controls, restart and clone",
    () => scenario(mode),
  );

import assert from "node:assert/strict";
import { fixture, fixtureSite } from "./fixture.mjs";
import { startPreviewServer } from "../src/server.mjs";
import { PreviewClient } from "../src/client.mjs";

test("remote shared groups, targeted SSE and group deletion", async (t) => {
  const { browser, session, url } = await fixture(t, { isolation: "context" });
  const service = await startPreviewServer({
    browser,
    allowUnauthenticated: true,
  });
  t.after(() => service.close());
  const remote = new PreviewClient({ baseUrl: service.url }).session(
    session.id,
  );
  const first = session.activeTabId;
  const shared = await remote.createTabGroup("Shared");
  const second = await remote.newTab(url, { groupId: shared.groupId });
  await remote.tab(first).evaluate("localStorage.color='blue'");
  assert.equal(
    await remote.evaluate("localStorage.color", { tabId: second }),
    "blue",
  );
  const events = remote
    .tab(first)
    .subscribe({ signal: AbortSignal.timeout(5000) });
  try {
    assert.equal((await events.next()).value.data.activeTabId, first);
    await remote.tab(second).navigate(url + "/other");
    await remote.tab(first).navigate(url + "/target");
    const { value } = await events.next();
    assert.equal(value.event, "navigation");
    assert.equal(value.data.tabId, first);
  } finally {
    await events.return();
  }
  await remote.closeTabGroup(shared.groupId);
  assert.deepEqual(
    (await remote.tabs()).map((t) => t.tabId),
    [first],
  );
  assert.deepEqual(
    (await remote.listTabGroups()).map((g) => g.groupId),
    ["default"],
  );
});

test("new tabs can open in the background during human takeover", async (t) => {
  const { session, url, browser } = await fixture(t);
  const service = await startPreviewServer({
    browser,
    allowUnauthenticated: true,
  });
  t.after(() => service.close());
  const remote = new PreviewClient({ baseUrl: service.url }).session(
    session.id,
  );
  const first = session.activeTabId;
  await remote.newTab(url, { activate: false });
  assert.equal(session.activeTabId, first);
  await session.take("viewer");
  for (const opts of [{ activate: false }, {}, { activate: true }]) {
    const id = await remote.newTab(url, opts);
    assert.equal(await session.tab(id).evaluate("location.origin"), url);
    assert.equal(session.activeTabId, first);
    assert.equal(session.control.controller, "viewer");
  }
  await assert.rejects(remote.newTab(url, { activate: null }), {
    code: "INVALID_INPUT",
  });
});

test("group handoff and resume are scoped, and a modal group can close", async (t) => {
  const { session, url, browser } = await fixture(t);
  const service = await startPreviewServer({
    browser,
    allowUnauthenticated: true,
  });
  t.after(() => service.close());
  const remote = new PreviewClient({ baseUrl: service.url }).session(
    session.id,
  );
  const other = session.tab(session.activeTabId);
  const { groupId } = await session.createTabGroup("editors", {
    isolated: true,
  });
  const ids = await Promise.all(
    [1, 2].map(() => session.newTab(url, { groupId })),
  );
  for (const api of [session, remote]) {
    await api.handoffGroup(groupId);
    for (const id of ids)
      await assert.rejects(api.tab(id).evaluate("42"), {
        code: "SESSION_PAUSED",
      });
    assert.equal(await other.evaluate("42"), 42);
    await api.resumeGroup(groupId);
    for (const id of ids) assert.equal(await api.tab(id).evaluate("42"), 42);
  }
  await assert.rejects(session.tab(ids[0]).click("#alert"), {
    code: "DIALOG_PENDING",
  });
  await session.saveState();
  await remote.closeTabGroup(groupId);
  assert.equal(session.tabs().length, 1);
});

test("discovery includes closed checkpoints and live workspaces across HTTP", async (t) => {
  const { session, browser } = await fixture(t, { isolation: "context" });
  const service = await startPreviewServer({
    browser,
    allowUnauthenticated: true,
  });
  t.after(() => service.close());
  const client = new PreviewClient({ baseUrl: service.url });
  await session.setMetadata({ account: "personal" });
  assert.deepEqual(
    (await browser.listSavedWorkspaces()).map((w) => [w.id, w.active]),
    [[session.id, true]],
  );
  await session.close();
  const saved = {
    key: session.key,
    metadata: { account: "personal" },
    isolation: "context",
    active: false,
  };
  assert.deepEqual(await client.listWorkspaces(), [saved]);
  const clone = await client.cloneWorkspace(session.key, "copy/one");
  assert.deepEqual(await client.listWorkspaces(), [
    { ...saved, key: "copy/one", id: clone.id, active: true },
    saved,
  ]);
  await client.deleteWorkspace(clone.key);
  assert.deepEqual(await browser.listSavedWorkspaces(), [saved]);
});

test("cross-origin sessionStorage rehydrates once per tab and origin", async (t) => {
  const { session, browser, url } = await fixture(t, {
    isolation: "context",
    allowedOrigins: undefined,
  });
  const other = (await fixtureSite(t)).url;
  const first = session.activeTabId;
  await session.evaluate(
    "sessionStorage.setItem('__proto__','first'); sessionStorage.x='old'; sessionStorage.x='updated'; sessionStorage.temp='remove'; sessionStorage.removeItem('temp')",
  );
  const second = await session.newTab(url);
  await session.evaluate("sessionStorage.x='second'");
  await session.navigate(other, { tabId: first });
  await session.tab(first).evaluate("sessionStorage.x='other'");
  await session.close();
  const restored = await browser.open("test");
  const tab = restored.tab(first);
  assert.equal(await tab.evaluate("sessionStorage.x"), "other");
  assert.equal(
    await restored.tab(second).evaluate("sessionStorage.x"),
    "second",
  );
  await tab.navigate(url + "/revisit");
  assert.deepEqual(
    await tab.evaluate(
      "[sessionStorage.getItem('__proto__'),sessionStorage.x,sessionStorage.length]",
    ),
    ["first", "updated", 2],
  );
  await tab.evaluate("sessionStorage.clear()");
  await tab.navigate(other);
  assert.equal(await tab.evaluate("sessionStorage.x"), "other");
  await tab.navigate(url);
  assert.equal(await tab.evaluate("sessionStorage.length"), 0);
  await tab.navigate(other);
  await restored.close();
  const reopened = await browser.open("test");
  await reopened.tab(first).navigate(url);
  assert.equal(await reopened.tab(first).evaluate("sessionStorage.length"), 0);
});

test(
  "restored drafts notify bubbling input and change listeners despite a modal",
  { timeout: 15000 },
  async (t) => {
    const { session, browser, url } = await fixture(t);
    const { createServer } = await import("node:http");
    const site = createServer((_req, res) => {
      res.setHeader("Content-Type", "text/html");
      res.end(`<input id="draft"><script>
    window.edits = [];
    document.addEventListener("input", () => { if (window.triggerModal !== false) alert("restoring"); });
    for (const type of ["input","change"]) document.addEventListener(type, e => edits.push([type,e.target.value]));
    </script>`);
    });
    await new Promise((resolve) => site.listen(0, "127.0.0.1", resolve));
    t.after(() => site.close());
    const origin = "http://127.0.0.1:" + site.address().port;
    browser.options.allowedOrigins = session.options.allowedOrigins = [
      origin,
      url,
    ];
    await session.navigate(origin);
    await session.evaluate("window.triggerModal = false");
    await session.fill("#draft", "unfinished");
    await session.close();
    const restored = await browser.open("test");
    assert.deepEqual(await restored.evaluate("edits"), [
      ["input", "unfinished"],
      ["change", "unfinished"],
    ]);
  },
);

test(
  "restore preserves healthy tabs alongside unreachable and timed-out tabs and missing groups",
  { timeout: 15000 },
  async (t) => {
    const { browser, session, url } = await fixture(t, {
      isolation: "context",
    });
    const first = session.activeTabId;
    await session.fill("#name", "healthy");
    const broken = await session.newTab();
    const stalled = await session.newTab();
    await session.close();
    const file = join(browser.directory("test"), "checkpoint.json");
    const state = JSON.parse(await readFile(file));
    state.tabs.find((tab) => tab.tabId === first).groupId = "deleted";
    state.tabs.find((tab) => tab.tabId === broken).url = url + "/fail";
    state.tabs.find((tab) => tab.tabId === stalled).url = url + "/stall";
    await writeFile(file, JSON.stringify(state));
    const restored = await browser.open("test", {
      timeoutMs: 1500,
      urlPolicy: (href) =>
        href.endsWith("/stall") ? new Promise(() => {}) : true,
    });
    assert.equal(
      await restored
        .tab(first)
        .evaluate("document.querySelector('#name').value"),
      "healthy",
    );
    assert.equal(restored.tab(first).groupId, "default");
    for (const id of [broken, stalled]) {
      assert.equal(
        await restored.tab(id).evaluate("location.href"),
        "about:blank",
      );
    }
    await restored.close();
  },
);

test("tab creation rechecks membership and concurrent group closes leave a live tab", async (t) => {
  const { browser, session, url } = await fixture(t);
  const first = session.activeTabId;
  const group = await session.createTabGroup("closing");
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  session.options.urlPolicy = () => {
    entered.resolve();
    return release.promise;
  };
  const creating = session.newTab(url, { groupId: group.groupId });
  await entered.promise;
  await session.closeTabGroup(group.groupId);
  release.resolve(true);
  await assert.rejects(creating, { code: "INVALID_INPUT" });

  const groups = await Promise.all(
    ["one", "two"].map((name) => session.createTabGroup(name)),
  );
  await Promise.all(
    groups.map(({ groupId }) => session.newTab(undefined, { groupId })),
  );
  await session.closeTab(first);
  await Promise.all(
    groups.map(({ groupId }) => session.closeTabGroup(groupId)),
  );
  assert.equal((await session.status()).tabs.length, 1);
  await session.close();
  const state = JSON.parse(
    await readFile(join(browser.directory("test"), "checkpoint.json")),
  );
  assert.deepEqual(
    state.tabs.map((tab) => tab.groupId),
    ["default"],
  );
  assert.equal((await (await browser.open("test")).status()).tabs.length, 1);
});

test("browser closes all contexts and the shared engine after a checkpoint error", async (t) => {
  const { browser, session } = await fixture(t, { isolation: "context" });
  const engine = session.context.browser();
  const other = await browser.open("other");
  session.metadata = { circular: session };
  await assert.rejects(browser.close(), /circular/i);
  assert.equal(engine.isConnected(), false);
  assert.equal(other.control.closed, true);
  assert.deepEqual(browser.list(), []);
});

test("shared engine is replaced after disconnection", async (t) => {
  const { browser, session } = await fixture(t, { isolation: "context" });
  const engine = session.context.browser();
  await engine.close();
  const live = await browser.open("test");
  assert.notEqual(live.context.browser(), engine);
  assert.equal(await live.evaluate("42"), 42);
});

test("opening a closing workspace waits for its checkpoint", async (t) => {
  const { browser, session } = await fixture(t, { isolation: "context" });
  const release = Promise.withResolvers();
  const save = session.saveState.bind(session);
  session.saveState = async () => {
    await release.promise;
    await save();
  };
  const closing = session.close();
  const opening = browser.open("test");
  release.resolve();
  await closing;
  const live = await opening;
  assert.notEqual(live.id, session.id);
  assert.equal(browser.getByKey("test"), live);
  assert.equal(await live.evaluate("42"), 42);
});

test(
  "closing a tab drains a modal navigation with no deadline",
  { timeout: 10000 },
  async (t) => {
    const { session, url } = await fixture(t);
    const id = await session.newTab();
    await session.page.route("**/blocked.js", () => {});
    await session.page.route("**/modal", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: '<script>alert("waiting")</script><script src="/blocked.js"></script>',
      }),
    );
    const dialog = session.page.waitForEvent("dialog");
    await session.navigate(url + "/modal", { waitUntil: "none", timeoutMs: 0 });
    await dialog;
    await session.closeTab(id, { timeoutMs: 0 });
    assert.equal((await session.status()).tabs.length, 1);
  },
);

test("background tab appearance and viewer coordinates remain independent across restart", async (t) => {
  const { browser, session, url } = await fixture(t, { isolation: "context" });
  const first = session.activeTabId;
  const original = session.viewport;
  const small = { width: 420, height: 360 };
  const second = await session.newTab(url, { activate: false });
  await session.tab(second).resize(small);
  await session.tab(second).setAppearance("dark");
  await session.take("viewer");
  await session.page.evaluate(() =>
    document.addEventListener(
      "click",
      (e) => (window.hit = [e.clientX, e.clientY]),
    ),
  );
  await session.input("viewer", { type: "click", x: 1e6, y: 10 });
  assert.deepEqual(await session.page.evaluate(() => window.hit), [
    original.width - 1,
    10,
  ]);
  await session.release("viewer");
  assert.deepEqual((await session.status()).viewport, original);
  assert.equal(session.colorScheme, "system");
  await session.close();
  const workspace = await browser.open("test");
  for (const [id, viewport, scheme] of [
    [second, small, "dark"],
    [first, original, "system"],
  ]) {
    await workspace.selectTab(id);
    assert.deepEqual(workspace.viewport, viewport);
    assert.equal((await workspace.status()).colorScheme, scheme);
    assert.deepEqual(await workspace.evaluate("[innerWidth, innerHeight]"), [
      viewport.width,
      viewport.height,
    ]);
  }
});

test("changing persisted isolation requires a fresh workspace", async (t) => {
  const { browser, session } = await fixture(t, { isolation: "context" });
  await session.evaluate("localStorage.proof = 'kept'");
  await session.close();
  await assert.rejects(browser.open("test", { isolation: "profile" }), {
    name: "BrowserInvalidInputError",
  });
  const restored = await browser.open("test");
  assert.equal(await restored.evaluate("localStorage.proof"), "kept");
  await restored.close();
  assert.equal(
    (await browser.open("test", { isolation: "profile", restore: false }))
      .isolation,
    "profile",
  );
});

test("paused closeTab rejects immediately without waiting behind a modal", async (t) => {
  const { session, url } = await fixture(t, { isolation: "context" });
  const extra = await session.newTab(url);
  await session.tab(extra).handoff();
  const dialog = once(session, "dialog");
  void session.tab(extra).page.evaluate("setTimeout(() => alert('paused'), 0)");
  await dialog;
  const started = performance.now();
  await assert.rejects(session.closeTab(extra, { timeoutMs: 0 }), {
    code: "SESSION_PAUSED",
  });
  assert.ok(performance.now() - started < 500);
  await session.handleDialog({ tabId: extra, accept: true, resume: true });
  await session.closeTab(extra);
});

test("expired closeTab does not close the page when a late modal arrives", async (t) => {
  const { session, url } = await fixture(t, { isolation: "context" });
  const extra = await session.newTab(url);
  const gate = Promise.withResolvers();
  const blocker = assert.rejects(
    session.tab(extra).agent(() => gate.promise, { timeoutMs: 0 }),
    { code: "DIALOG_PENDING" },
  );
  await new Promise((resolve) => setTimeout(resolve, 20));
  const started = performance.now();
  await assert.rejects(session.closeTab(extra, { timeoutMs: 50 }), {
    name: "TimeoutError",
  });
  assert.ok(performance.now() - started < 500);
  const dialog = once(session, "dialog");
  void session.tab(extra).page.evaluate("setTimeout(() => alert('late'), 150)");
  await dialog;
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(session.tab(extra).page.isClosed(), false);
  await session.tab(extra).dismissPendingDialog();
  gate.resolve();
  await blocker;
  await session.closeTab(extra);
});

test("concurrent browser.close() calls await the same engine shutdown", async (t) => {
  const { browser, session } = await fixture(t, { isolation: "context" });
  const engine = session.context.browser();
  const gate = Promise.withResolvers();
  const realClose = engine.close.bind(engine);
  let closeStarted = false;
  engine.close = async () => {
    closeStarted = true;
    await gate.promise;
    return realClose();
  };
  let secondResolved = false;
  const first = browser.close();
  while (!closeStarted) await new Promise((resolve) => setTimeout(resolve, 10));
  const second = browser.close().then(() => {
    secondResolved = true;
  });
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(secondResolved, false);
  assert.equal(engine.isConnected(), true);
  gate.resolve();
  await Promise.all([first, second]);
  assert.equal(secondResolved, true);
  assert.equal(engine.isConnected(), false);
});

test("browser.close() closes shared engine once even if session close rejects without emitting close", async (t) => {
  const { browser, session } = await fixture(t, { isolation: "context" });
  const engine = session.context.browser();
  let calls = 0;
  const failing = Promise.reject(new Error("disposal boom"));
  void failing.catch(() => {});
  session.close = () => {
    calls++;
    return failing;
  };
  await assert.rejects(browser.close(), /disposal boom/);
  assert.equal(calls, 1);
  assert.equal(engine.isConnected(), false);
});

test("closeTab checks pause and shared deadline before structural queue releases", async (t) => {
  const { session, url } = await fixture(t, { isolation: "context" });
  const group = await session.createTabGroup("busy", { isolated: true });
  const groupTab = await session.newTab(url, { groupId: group.groupId });
  const pausedTab = await session.newTab(url);
  const timedTab = await session.newTab(url);
  await session.tab(pausedTab).handoff();

  const gate = Promise.withResolvers();
  const realClose = session.tab(groupTab).page.close.bind(session.tab(groupTab).page);
  let holdStarted = false;
  session.tab(groupTab).page.close = async () => {
    holdStarted = true;
    await gate.promise;
    return realClose();
  };

  const groupClose = session.closeTabGroup(group.groupId);
  while (!holdStarted) await new Promise((resolve) => setTimeout(resolve, 10));

  const pauseStart = performance.now();
  await assert.rejects(session.closeTab(pausedTab, { timeoutMs: 0 }), {
    code: "SESSION_PAUSED",
  });
  assert.ok(performance.now() - pauseStart < 100);

  const timeoutStart = performance.now();
  await assert.rejects(session.closeTab(timedTab, { timeoutMs: 25 }), {
    name: "TimeoutError",
  });
  assert.ok(performance.now() - timeoutStart < 150);

  gate.resolve();
  await groupClose;
  assert.equal(session.tab(timedTab).page.isClosed(), false);
  await session.closeTab(pausedTab, { resume: true });
  await session.closeTab(timedTab);
});

test("browser.close() started from session:close retains an unwinding checkpoint error", async (t) => {
  const { browser, session } = await fixture(t, { isolation: "context" });
  const engine = session.context.browser();
  session.metadata = { circular: session };
  let browserShutdown;
  browser.once("session:close", () => {
    browserShutdown = browser.close();
  });
  await assert.rejects(session.close(), /circular/i);
  assert.ok(browserShutdown);
  await assert.rejects(browserShutdown, /circular/i);
  assert.equal(engine.isConnected(), false);
});

test("browser.close() retains unwinding checkpoint error while another workspace is opening", async (t) => {
  const { browser, session } = await fixture(t, { isolation: "context" });
  const engine = session.context.browser();
  const originalNewContext = engine.newContext;
  const entered = Promise.withResolvers();
  const gate = Promise.withResolvers();
  engine.newContext = async function (...args) {
    engine.newContext = originalNewContext;
    entered.resolve();
    await gate.promise;
    return originalNewContext.apply(this, args);
  };

  const openingB = browser.open("workspace-b", { isolation: "context" });
  await entered.promise;

  session.metadata = { circular: session };
  let shutdowns = [];
  browser.once("session:close", () => {
    shutdowns = [browser.close(), browser.close()];
  });

  await assert.rejects(session.close(), /circular/i);
  assert.equal(shutdowns.length, 2);

  gate.resolve();
  await openingB;

  for (const shutdown of shutdowns) {
    await assert.rejects(shutdown, /circular/i);
  }
  assert.equal(browser.list().length, 0);
  assert.equal(engine.isConnected(), false);
});
