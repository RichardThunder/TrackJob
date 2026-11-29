import { readFile, writeFile, rename, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { join } from "node:path";

export const readJson = async (dir, name) =>
  JSON.parse(await readFile(join(dir, name), "utf8"));
export async function writeJson(dir, name, value) {
  const dest = join(dir, name),
    tmp = dest + "." + randomUUID();
  try {
    await writeFile(tmp, JSON.stringify(value), { mode: 0o600, flag: "wx" });
    await rename(tmp, dest);
  } finally {
    await rm(tmp, { force: true });
  }
}

function put(map, key, value) {
  Object.defineProperty(map, key, {
    value,
    configurable: true,
    enumerable: true,
    writable: true,
  });
}

export async function observeStorage(tab) {
  const page = tab.page;
  const cdp = await page.context().newCDPSession(page);
  const origins = tab.sessionStorageByOrigin;
  for (const kind of ["Added", "Updated", "Removed", "ItemsCleared"]) {
    const event =
      kind === "ItemsCleared"
        ? "domStorageItemsCleared"
        : "domStorageItem" + kind;
    cdp.on("DOMStorage." + event, ({ storageId, key, newValue }) => {
      if (storageId.isLocalStorage) return;
      const origin = storageId.securityOrigin;
      if (!Object.hasOwn(origins, origin) || kind === "ItemsCleared")
        put(origins, origin, Object.create(null));
      if (kind === "Removed") delete origins[origin][key];
      else if (kind !== "ItemsCleared") put(origins[origin], key, newValue);
    });
  }
  await cdp.send("DOMStorage.enable");
  return cdp;
}

export async function preloadStorage(tab, state) {
  const origins = Object.entries(state.sessionStorageByOrigin ?? {});
  if (!origins.length && state.url !== "about:blank")
    origins.push([new URL(state.url).origin, state.sessionStorage ?? {}]);
  if (!origins.length) return;
  const cdp = await tab.storageObserver;
  const scripts = new Map();
  await cdp.send("Page.enable");
  const committed = ({ frame }) => {
    if (frame.parentId || !scripts.has(frame.securityOrigin)) return;
    const identifier = scripts.get(frame.securityOrigin);
    scripts.delete(frame.securityOrigin);
    void cdp
      .send("Page.removeScriptToEvaluateOnNewDocument", { identifier })
      .catch(() => {});
    if (!scripts.size) cdp.off("Page.frameNavigated", committed);
  };
  // Pair arrays keep arbitrary storage keys out of JavaScript object literals.
  const seed = (origin, entries) => {
    if (window === top && location.origin === origin)
      for (const [key, value] of entries)
        Storage.prototype.setItem.call(sessionStorage, key, value);
  };
  await Promise.all(
    origins.map(async ([origin, values]) => {
      const entries = Object.entries(values);
      const snapshot = Object.create(null);
      for (const [key, value] of entries) put(snapshot, key, value);
      put(tab.sessionStorageByOrigin, origin, snapshot);
      const { identifier } = await cdp.send(
        "Page.addScriptToEvaluateOnNewDocument",
        {
          source:
            "(" +
            seed +
            ")(" +
            JSON.stringify(origin) +
            "," +
            JSON.stringify(entries) +
            ")",
        },
      );
      scripts.set(origin, identifier);
    }),
  );
  cdp.on("Page.frameNavigated", committed);
}

export function captureDocument() {
  const formDraft = [];
  for (const el of document.querySelectorAll("input,select,textarea")) {
    if (["file", "password", "hidden"].includes(el.type)) continue;
    const path = [];
    for (let node = el; node; node = node.parentElement) {
      const index =
        [...(node.parentElement?.children ?? [node])].indexOf(node) + 1;
      path.unshift(node.localName + ":nth-child(" + index + ")");
    }
    formDraft.push({
      selector: path.join(">"),
      value: el.value,
      checked: el.checked,
    });
  }
  const storageEntries = [];
  try {
    const proto = Storage.prototype;
    const length = Object.getOwnPropertyDescriptor(proto, "length").get.call(
      sessionStorage,
    );
    for (let index = 0; index < length; index++) {
      const key = proto.key.call(sessionStorage, index);
      storageEntries.push([key, proto.getItem.call(sessionStorage, key)]);
    }
  } catch {}
  return {
    url: location.href,
    title: document.title,
    scroll: { x: scrollX, y: scrollY },
    storageEntries,
    formDraft,
  };
}

export function restoreDocument(state) {
  if (location.href !== state.url) return;
  for (const { selector, value, checked } of state.formDraft) {
    const el = document.querySelector(selector);
    if (!el || ["file", "password", "hidden"].includes(el.type)) continue;
    const prototype =
      el instanceof HTMLInputElement
        ? HTMLInputElement.prototype
        : el instanceof HTMLSelectElement
          ? HTMLSelectElement.prototype
          : HTMLTextAreaElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value").set.call(el, value);
    if (checked !== undefined && el instanceof HTMLInputElement)
      Object.getOwnPropertyDescriptor(prototype, "checked").set.call(
        el,
        checked,
      );
    for (const name of ["input", "change"])
      el.dispatchEvent(new Event(name, { bubbles: true }));
  }
  scrollTo(state.scroll.x, state.scroll.y);
}

function databaseContents(state) {
  const databases = new Map();
  for (const { origin, indexedDB = [] } of state.origins) {
    for (const db of indexedDB) {
      databases.set(JSON.stringify([origin, db.name]), {
        version: db.version,
        stores: new Map(db.stores.map((store) => [store.name, store])),
      });
    }
  }
  return databases;
}

export async function restoreContext(browser, options) {
  const expected =
    options.storageState && databaseContents(options.storageState);
  // Playwright 1.58 can close its temporary restoration page after the final
  // add request succeeds but before Chromium commits the transaction. Check
  // the portable snapshot before publishing the context to any consumers.
  for (let attempt = 0; attempt < 3; attempt++) {
    const context = await browser.newContext(options);
    if (!expected?.size) return context;
    try {
      const restored = await context.storageState({ indexedDB: true });
      if (isDeepStrictEqual(expected, databaseContents(restored)))
        return context;
    } catch (error) {
      await context.close();
      throw error;
    }
    await context.close();
  }
  throw new Error(
    "IndexedDB contents differ from the workspace checkpoint after restore",
  );
}
