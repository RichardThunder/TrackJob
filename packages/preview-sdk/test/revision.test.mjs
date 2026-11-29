import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { fixture } from "./fixture.mjs";
import { BrowserSessionPausedError } from "../src/index.mjs";

test("nonblocking navigation drains before actions and same-document changes settle", async (t) => {
  const { session: s, url } = await fixture(t);
  const gate = Promise.withResolvers();
  await s.page.route("**/slow", async (route) => {
    await gate.promise;
    await route.fulfill({
      contentType: "text/html",
      body: "<title>Arrived</title>",
    });
  });
  await assert.rejects(s.navigate(url, { waitUntil: "invalid" }), {
    code: "INVALID_INPUT",
  });
  await assert.rejects(
    s.navigate("https://denied.test", { waitUntil: "none" }),
    { code: "POLICY_VIOLATION" },
  );
  const requested = s.page.waitForRequest("**/slow");
  try {
    assert.equal(await s.navigate(url + "/slow", { waitUntil: "none" }), null);
    await requested;
    assert.equal((await s.status()).loading, true);
    const title = s.evaluate("document.title");
    gate.resolve();
    assert.equal(await title, "Arrived");
  } finally {
    gate.resolve();
  }
  for (const expression of [
    "history.pushState({}, '', '?p')",
    "history.replaceState({}, '', '?q')",
    "location.hash='hash'",
  ]) {
    const changed = once(s, "navigation");
    await s.evaluate(expression);
    await changed;
    assert.equal((await s.status()).loading, false);
  }
  await assert.rejects(s.navigate(url + "/fail"));
  assert.equal((await s.status()).loading, false);
});

test("snapshot caps references and exposes state while a modal is open", async (t) => {
  const { session: s } = await fixture(t);
  await assert.rejects(s.snapshot({ maxElements: 0 }), {
    code: "INVALID_INPUT",
  });
  const snap = await s.snapshot({ maxElements: 2 });
  assert.equal(snap.elements.length, 2);
  assert.equal(snap.truncatedElements, true);
  assert.equal(snap.accessibilityTree, snap.ariaSnapshot);
  const status = await s.status();
  for (const field of [
    "url",
    "title",
    "loading",
    "viewport",
    "colorScheme",
    "owner",
    "paused",
    "pendingDialog",
    "pendingFileChooser",
  ]) {
    assert.deepEqual(snap[field], status[field]);
  }
  await assert.rejects(s.click("#alert"), { code: "DIALOG_PENDING" });
  const modal = await Promise.race([
    s.snapshot({ includeImage: true }),
    new Promise((_, reject) =>
      setTimeout(() => reject(Error("Modal blocked snapshot")), 1000).unref(),
    ),
  ]);
  assert.equal(modal.pendingDialog.message, "message");
  assert.deepEqual(modal.elements, []);
  assert.equal(modal.text, "");
  assert.equal(modal.accessibilityTree, "");
  assert.equal(modal.ariaSnapshot, "");
  assert.equal(modal.image, undefined);
  await s.handleDialog();
});

test("a subframe detached during snapshot collection is skipped", async (t) => {
  const { session: s } = await fixture(t);
  await s.evaluate(() =>
    document.body.append(document.createElement("iframe")),
  );
  const frame = s.page.frames()[1];
  const locator = frame.locator.bind(frame);
  t.mock.method(frame, "locator", (...args) => {
    const found = locator(...args);
    return {
      filter: (opts) => ({
        elementHandles: async () => {
          await s.page.evaluate(() =>
            document.querySelector("iframe").remove(),
          );
          return found.filter(opts).elementHandles();
        },
      }),
    };
  });
  assert.ok((await s.snapshot()).elements.some((el) => el.name === "Run"));
});

test("evaluation values, error types, byte limits and session deadlines", async (t) => {
  const { session: s } = await fixture(t);
  assert.deepEqual(await s.evaluate("{ a: 1 }"), { a: 1 });
  assert.equal(await s.evaluate("let value = 3; value + 1"), 4);
  assert.equal(await s.evaluate("undefined", { maxResultBytes: 0 }), undefined);
  assert.equal(
    await s.evaluate("Promise.reject(Error())", { awaitPromise: false }),
    undefined,
  );
  await assert.rejects(
    s.evaluate(() => "é", { maxResultBytes: 3 }),
    { code: "ACTION_FAILED" },
  );
  for (const expr of ["1n", "(() => {let x={}; x.x=x; return x})()"]) {
    await assert.rejects(s.evaluate(expr), {
      code: "ACTION_FAILED",
      message: "Evaluation result is not JSON-serializable",
    });
  }
  await assert.rejects(s.evaluate("throw Error('broken')"), {
    code: "ACTION_FAILED",
  });
  s.options.timeoutMs = 100;
  await assert.rejects(s.waitFor({ selector: "#missing" }), {
    name: "TimeoutError",
  });
  await assert.rejects(s.evaluate("new Promise(()=>{})"), {
    name: "TimeoutError",
  });
  assert.equal(await s.evaluate("42"), 42);
});

test("last tab protection and externally closed pages", async (t) => {
  const { session: s } = await fixture(t);
  await assert.rejects(s.closeTab(s.activeTabId), { code: "LAST_TAB" });
  await s.take("viewer");
  await s.page.close();
  assert.throws(() => s.page, { code: "TAB_NOT_FOUND" });
  await assert.rejects(s.input("viewer", { type: "text", text: "a" }), {
    code: "TAB_NOT_FOUND",
  });
});

test("viewer pointer and key events use sanitized inputs and bounded text", async (t) => {
  const { session: s } = await fixture(t);
  await s.take("viewer");
  const input = (e) => s.input("viewer", e);
  for (const event of [null, [], new Date()])
    assert.throws(() => input(event), { code: "INVALID_INPUT" });
  for (const type of ["text", "paste"])
    await assert.rejects(input({ type, text: "x".repeat(65537) }), {
      code: "INVALID_INPUT",
    });
  for (const after of [-1, 0.5, NaN])
    await assert.rejects(s.view(after), { code: "INVALID_INPUT" });
  await s.page.evaluate(() =>
    document.addEventListener(
      "click",
      (e) => (window.hit = [e.clientX, e.clientY]),
    ),
  );
  await input({
    type: "click",
    x: 1e6,
    y: -20,
    selector: "#alert",
    target: "#button",
  });
  assert.deepEqual(await s.page.evaluate(() => window.hit), [
    s.viewport.width - 1,
    0,
  ]);
  await assert.rejects(input({ type: "click", selector: "#button" }), {
    code: "INVALID_INPUT",
  });
  await input({ type: "key", key: "z", locator: "#name" });
  assert.equal(await s.page.locator("#name").inputValue(), "");
});

test("generic actions accept string targets and clear editable elements", async (t) => {
  const { session: s } = await fixture(t);
  await s.act({ type: "drag", source: "#source", target: "#dest" });
  assert.equal(await s.evaluate("dest.textContent"), "dropped");
  await s.evaluate(() =>
    document.body.insertAdjacentHTML(
      "afterbegin",
      '<div id="panel" style="height:60px;overflow:auto"><div style="height:300px"></div></div><input id="num" type="number" value="22"><div id="ed" contenteditable>before</div>',
    ),
  );
  await s.act({ type: "scroll", target: "#panel", deltaX: 0, deltaY: 100 });
  await s.page.waitForFunction(() => panel.scrollTop > 0);
  await s.type("#num", "8", { clear: true });
  await s.type("#ed", "after", { clear: true });
  assert.deepEqual(await s.evaluate("[num.value, ed.textContent]"), [
    "8",
    "after",
  ]);
});

test("equivalent viewport preserves screencast and pause messages are customizable", async (t) => {
  const { session: s } = await fixture(t);
  const starts = t.mock.method(s.context, "newCDPSession");
  await s.view(0);
  await s.resize({ ...s.viewport });
  assert.equal(starts.mock.callCount(), 1);
  assert.equal(
    new BrowserSessionPausedError().message,
    "Browser session is paused awaiting human resume",
  );
  assert.equal(new BrowserSessionPausedError("Custom").message, "Custom");
});

test("browser shutdown drains concurrent opens and blocks new sessions", async (t) => {
  const { browser } = await fixture(t);
  const opening = browser.open("another");
  const closing = browser.close();
  await assert.rejects(browser.open("late"), { reason: "closed" });
  const session = await opening;
  await closing;
  assert.deepEqual(browser.list(), []);
  assert.equal(session.control.closed, true);
  assert.equal(session.context.pages().length, 0);
});
