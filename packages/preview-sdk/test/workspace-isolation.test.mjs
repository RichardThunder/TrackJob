import test from "node:test";
import { scenario } from "./workspace-scenario.mjs";
for (const mode of ["profile", "context"])
  test(
    mode + " workspace isolation, parallel controls, restart and clone",
    () => scenario(mode),
  );

import assert from "node:assert/strict";
import { fixture } from "./fixture.mjs";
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
