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

test("restored drafts notify bubbling input and change listeners", async (t) => {
  const { session, browser, url } = await fixture(t);
  const { createServer } = await import("node:http");
  const site = createServer((_req, res) => {
    res.setHeader("Content-Type", "text/html");
    res.end(`<input id="draft"><script>
    window.edits = [];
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
  await session.fill("#draft", "unfinished");
  await session.close();
  const restored = await browser.open("test");
  assert.deepEqual(await restored.evaluate("edits"), [
    ["input", "unfinished"],
    ["change", "unfinished"],
  ]);
});
