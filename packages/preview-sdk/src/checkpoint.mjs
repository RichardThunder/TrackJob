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
  let storage = {};
  try {
    storage = Object.fromEntries(Object.entries(sessionStorage));
  } catch {}
  return {
    url: location.href,
    title: document.title,
    scroll: { x: scrollX, y: scrollY },
    sessionStorage: storage,
    formDraft,
  };
}

export function restoreDocument(state) {
  if (location.href !== state.url) return;
  for (const { selector, value, checked } of state.formDraft) {
    const el = document.querySelector(selector);
    if (!el || ["file", "password", "hidden"].includes(el.type)) continue;
    el.value = value;
    if (checked !== undefined) el.checked = checked;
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
