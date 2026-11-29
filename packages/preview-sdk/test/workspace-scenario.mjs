import assert from "node:assert/strict";
import { join } from "node:path";
import { PreviewBrowser } from "../src/index.mjs";
import { PreviewClient } from "../src/client.mjs";
import { startPreviewServer } from "../src/server.mjs";
import { fixtureSite } from "./fixture.mjs";

async function elapsed(run) {
  const start = performance.now();
  await run();
  return Math.round(performance.now() - start);
}

async function putData(value) {
  localStorage.account = value;
  sessionStorage.account = value;
  document.cookie = "account=" + value + "; path=/";
  await new Promise((resolve, reject) => {
    const req = indexedDB.open("accounts", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("data");
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result,
        tx = db.transaction("data", "readwrite");
      tx.objectStore("data").put(value, "account");
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => reject(tx.error);
    };
  });
}
async function getData() {
  const indexedDBValue = await new Promise((resolve, reject) => {
    const req = indexedDB.open("accounts");
    req.onsuccess = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("data")) {
        db.close();
        return resolve(null);
      }
      const read = db.transaction("data").objectStore("data").get("account");
      read.onsuccess = () => {
        db.close();
        resolve(read.result);
      };
      read.onerror = () => reject(read.error);
    };
  });
  return {
    cookies: document.cookie,
    localStorage: localStorage.account,
    sessionStorage: sessionStorage.account,
    indexedDB: indexedDBValue,
  };
}
function verifyData(actual, value) {
  assert.deepEqual(actual, {
    cookies: "account=" + value,
    localStorage: value,
    sessionStorage: value,
    indexedDB: value,
  });
}

export async function scenario(mode) {
  const cleanup = [];
  try {
    const site = await fixtureSite({ after: (fn) => cleanup.push(fn) });
    const options = {
      profileRoot: join(site.dir, "profiles"),
      isolation: mode,
      launchOptions: { executablePath: site.executablePath },
    };
    let browser = new PreviewBrowser(options);
    cleanup.push(() => browser.close());
    let spaces;
    const cold = await elapsed(async () => {
      spaces = await Promise.all(
        ["a", "b", "c"].map((k) => browser.openWorkspace(k)),
      );
    });
    let [s, other] = spaces;
    const engines = new Set(spaces.map((w) => w.context.browser()));
    const mainProcesses = new Set();
    const processes = new Set();
    for (const engine of engines) {
      const cdp = await engine.newBrowserCDPSession();
      const { processInfo } = await cdp.send("SystemInfo.getProcessInfo");
      for (const item of processInfo) {
        processes.add(item.id);
        if (item.type === "browser") mainProcesses.add(item.id);
      }
      await cdp.detach();
    }
    await Promise.all(spaces.map((w) => w.navigate(site.url)));
    await Promise.all(
      [s, other].map((w, i) => w.page.evaluate(putData, "w" + i)),
    );
    verifyData(await s.page.evaluate(getData), "w0");
    verifyData(await other.page.evaluate(getData), "w1");
    const ids = [s.activeTabId];
    for (const name of ["personal", "business"]) {
      const group = await s.createTabGroup(name, { isolated: true });
      ids.push(await s.newTab(site.url, { groupId: group.groupId }));
      await s.page.evaluate(putData, name);
    }
    const names = ["w0", "personal", "business"];
    for (const [i, id] of ids.entries())
      verifyData(await s.tab(id).page.evaluate(getData), names[i]);
    const service = await startPreviewServer({
      browser,
      allowUnauthenticated: true,
    });
    cleanup.push(() => service.close());
    const remote = new PreviewClient({ baseUrl: service.url }).session(s.id);
    const target = site.url + "/slow?ms=450";
    const tasks = ids.map((tabId) => ({
      tabId,
      method: "navigate",
      args: [target],
    }));
    const direct = await elapsed(() =>
      Promise.all(ids.map((tabId) => s.navigate(target, { tabId }))),
    );
    const parallel3TabsMs = await elapsed(() => s.parallel(tasks));
    const http = await elapsed(() => remote.parallel(tasks));
    for (const ms of [direct, parallel3TabsMs, http])
      assert.ok(ms < 1100, "Parallel navigation took " + ms + "ms");
    const serial3TabsMs = await elapsed(() =>
      s.parallel(tasks, { maxConcurrency: 1 }),
    );
    await remote.tab(ids[0]).take("viewer");
    assert.equal(await s.tab(ids[1]).evaluate("42"), 42);
    assert.equal(await other.evaluate("43"), 43);
    await remote.tab(ids[0]).release("viewer");
    await remote.tab(ids[0]).resume();
    await assert.rejects(s.tab(ids[0]).click("#alert"), {
      code: "DIALOG_PENDING",
    });
    assert.equal(await remote.tab(ids[1]).evaluate("42"), 42);
    await s.tab(ids[0]).handleDialog();
    await s.resize({ width: 820, height: 510 });
    await s.setAppearance("dark");
    await s.fill("#name", "saved draft");
    await s.evaluate("scrollTo(0,350)");
    await s.setMetadata({ project: "demo" });
    const savedId = s.activeTabId;
    await browser.close();
    browser = new PreviewBrowser(options);
    const restartRestoreMs = await elapsed(async () => {
      s = await browser.openWorkspace("a");
    });
    const verify = async (ws) => {
      assert.equal(ws.activeTabId, savedId);
      assert.deepEqual(
        ws.tabs().map((t) => [t.tabId, t.url]),
        ids.map((id) => [id, target]),
      );
      for (const [i, id] of ids.entries())
        verifyData(await ws.tab(id).page.evaluate(getData), names[i]);
      assert.deepEqual(
        await ws.evaluate(
          "[innerWidth,innerHeight,matchMedia('(prefers-color-scheme: dark)').matches,scrollY,document.querySelector('#name').value]",
        ),
        [820, 510, true, 350, "saved draft"],
      );
      assert.deepEqual(ws.metadata, { project: "demo" });
    };
    await verify(s);
    const clone = await browser.cloneWorkspace("a", "clone");
    await verify(clone);
    await clone.page.evaluate(putData, "changed");
    verifyData(await s.page.evaluate(getData), "business");
    await browser.deleteWorkspace("clone");
    return {
      cold,
      parallel3TabsMs,
      serial3TabsMs,
      parallelSpeedup: serial3TabsMs / parallel3TabsMs,
      restartRestoreMs,
      activeChromiumMainProcesses: mainProcesses.size,
      activeChromiumProcesses: processes.size,
      isolationChecks: {
        cookies: true,
        localStorage: true,
        sessionStorage: true,
        humanTakeoverNonBlocking: true,
        dialogNonBlocking: true,
      },
      persistenceChecks: {
        cookies: true,
        localStorage: true,
        sessionStorage: true,
        indexedDB: true,
        tabsAndUrls: true,
        activeTab: true,
        viewport: true,
        colorScheme: true,
        scrollPosition: true,
        formDraft: true,
        metadata: true,
      },
    };
  } finally {
    for (const fn of cleanup.reverse()) await fn();
  }
}
