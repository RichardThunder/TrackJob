import { realpath, stat } from "node:fs/promises";
import { relative, isAbsolute, sep } from "node:path";
import {
  BrowserActionError,
  BrowserInvalidInputError,
  BrowserPolicyError,
  PreviewSdkError,
} from "./errors.mjs";
import { stale } from "./snapshot.mjs";

export function requireInput(ok, message) {
  if (!ok) throw new BrowserInvalidInputError(message);
}
export function duration(n) {
  requireInput(
    Number.isSafeInteger(n) && n >= 0 && n <= 2147483647,
    "Invalid duration",
  );
  return n;
}
export async function checkUrl(value, { allowedOrigins, urlPolicy }) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new BrowserInvalidInputError("An absolute URL is required");
  }
  if (
    (allowedOrigins && !allowedOrigins.includes(url.origin)) ||
    (urlPolicy && !(await urlPolicy(url.href)))
  )
    throw new BrowserPolicyError("Navigation denied", { url: url.href });
  return url.href;
}
export async function uploadPaths(paths, uploadRoot) {
  requireInput(
    Array.isArray(paths) &&
      paths.every((p) => typeof p === "string" && p.length),
    "Expected an array of file paths",
  );
  if (!uploadRoot) return paths;
  try {
    const root = await realpath(uploadRoot);
    return await Promise.all(
      paths.map(async (path) => {
        const file = await realpath(path);
        const rel = relative(root, file);
        if (
          !rel ||
          rel === ".." ||
          rel.startsWith(".." + sep) ||
          isAbsolute(rel) ||
          !(await stat(file)).isFile()
        )
          throw new BrowserPolicyError(
            "Upload outside the permitted directory",
          );
        return file;
      }),
    );
  } catch (error) {
    if (error instanceof BrowserPolicyError) throw error;
    throw new BrowserPolicyError("Upload path is unavailable");
  }
}
export function coords(target) {
  requireInput(
    Number.isFinite(target.x) && Number.isFinite(target.y),
    "Expected finite coordinates",
  );
  return [target.x, target.y];
}
async function element(tab, target) {
  const query = target.locator ?? target.selector;
  requireInput(
    typeof query === "string" && query.length,
    "A locator or selector is required",
  );
  if (query.startsWith("aria-ref=")) {
    const handle = tab.refs.get(query.slice(9));
    if (
      !handle ||
      !(await handle.evaluate((el) => el.isConnected).catch(() => false))
    )
      throw stale();
    return handle;
  }
  return tab.page.locator(query);
}
async function point(tab, target) {
  if (target.x !== undefined || target.y !== undefined) return coords(target);
  const el = await element(tab, target);
  await el.scrollIntoViewIfNeeded();
  const box = await el.boundingBox();
  if (!box) throw new BrowserActionError("Target has no bounding box");
  return [box.x + box.width / 2, box.y + box.height / 2];
}
export function modifiers(keys = []) {
  requireInput(
    Array.isArray(keys) &&
      keys.every((k) => ["Alt", "Control", "Meta", "Shift"].includes(k)),
    "Invalid modifiers",
  );
  return [...new Set(keys)];
}
async function withModifiers(page, keys, run) {
  const held = [];
  try {
    for (const key of keys) {
      await page.keyboard.down(key);
      held.push(key);
    }
    return await run();
  } finally {
    for (const key of held.reverse()) await page.keyboard.up(key);
  }
}
export async function executeAction(session, tab, a) {
  const { page } = tab;
  const target =
    typeof a.target === "string" ? { locator: a.target } : (a.target ?? a);
  const hasElement =
    target.selector !== undefined || target.locator !== undefined;
  const hasTarget =
    hasElement || target.x !== undefined || target.y !== undefined;
  const options = {
    timeout: duration(a.timeoutMs ?? session.options.timeoutMs),
  };
  const delay = duration(a.delayMs ?? 0);
  try {
    switch (a.type) {
      case "click": {
        const { button = "left", clickCount = 1 } = a;
        requireInput(
          ["left", "right", "middle"].includes(button) &&
            [1, 2, 3].includes(clickCount),
          "Invalid click options",
        );
        const keys = modifiers(a.modifiers);
        const opts = { button, clickCount, delay };
        if (hasElement)
          return await (
            await element(tab, target)
          ).click({ ...options, ...opts, modifiers: keys });
        return await withModifiers(page, keys, () =>
          page.mouse.click(...coords(target), opts),
        );
      }
      case "type": {
        requireInput(
          typeof a.text === "string" &&
            (a.clear === undefined || typeof a.clear === "boolean"),
          "Invalid typing options",
        );
        let cleared = false;
        if (hasElement) {
          const el = await element(tab, target);
          if (a.clear) {
            try {
              await el.fill("", options);
              cleared = true;
            } catch (error) {
              if (!/not an? |cannot be filled/i.test(error.message))
                throw error;
            }
          }
          await el.focus();
        } else if (hasTarget) await page.mouse.click(...coords(target));
        if (a.clear && !cleared) {
          await page.keyboard.press("ControlOrMeta+a");
          await page.keyboard.press("Backspace");
        }
        return await page.keyboard.type(a.text, { delay });
      }
      case "fill":
        requireInput(typeof a.value === "string", "Expected a string value");
        return await (await element(tab, target)).fill(a.value, options);
      case "hover":
        if (hasElement)
          return await (await element(tab, target)).hover(options);
        return await page.mouse.move(...coords(target));
      case "select": {
        const values = Array.isArray(a.values) ? a.values : [a.values];
        requireInput(
          values.every((v) => typeof v === "string"),
          "Invalid option values",
        );
        const el = await element(tab, target);
        const available = await el.evaluate((node) =>
          Array.from(node.options, (o) => ({ value: o.value, label: o.label })),
        );
        return await el.selectOption(
          values.map((value) =>
            available.some((o) => o.value === value)
              ? { value }
              : { label: value },
          ),
          options,
        );
      }
      case "drag": {
        const steps = a.steps ?? 10;
        requireInput(
          Number.isInteger(steps) &&
            steps > 0 &&
            steps <= 1000 &&
            a.source &&
            a.target,
          "Invalid drag",
        );
        await page.mouse.move(
          ...(await point(
            tab,
            typeof a.source === "string" ? { locator: a.source } : a.source,
          )),
        );
        await page.mouse.down();
        try {
          await page.mouse.move(...(await point(tab, target)), { steps });
        } finally {
          await page.mouse.up();
        }
        return;
      }
      case "press":
        requireInput(typeof a.key === "string" && a.key, "Expected key");
        if (hasElement) await (await element(tab, target)).focus();
        return await page.keyboard.press(
          [...modifiers(a.modifiers), a.key].join("+"),
        );
      case "scroll":
        requireInput(
          Number.isFinite(a.deltaX) && Number.isFinite(a.deltaY),
          "Invalid scroll deltas",
        );
        if (hasTarget) await page.mouse.move(...(await point(tab, target)));
        return await page.mouse.wheel(a.deltaX, a.deltaY);
      case "upload": {
        const paths = await uploadPaths(a.paths, session.options.uploadRoot);
        if (tab.chooser) {
          const chooser = tab.chooser;
          await chooser.setFiles(paths, options);
          if (chooser === tab.chooser) tab.chooser = null;
          return;
        }
        if (!hasElement)
          throw new BrowserActionError(
            "No pending file chooser",
            "NO_PENDING_FILE_CHOOSER",
          );
        return await (await element(tab, target)).setInputFiles(paths, options);
      }
      default:
        throw new BrowserInvalidInputError("Unknown browser action");
    }
  } catch (error) {
    if (error instanceof PreviewSdkError) throw error;
    if (
      target.locator?.startsWith("aria-ref=") &&
      /detached|not attached|disposed|context was destroyed/i.test(
        error.message,
      )
    )
      throw stale();
    throw new BrowserActionError(error.message);
  }
}

export async function waitForCondition(
  tab,
  { locator, selector, text, urlIncludes, state = "visible", timeoutMs },
) {
  const timeout = duration(timeoutMs);
  requireInput(
    locator || selector || text !== undefined || urlIncludes !== undefined,
    "Expected a wait condition",
  );
  requireInput(
    ["attached", "detached", "visible", "hidden"].includes(state),
    "Invalid wait state",
  );
  const target =
    locator || selector ? await element(tab, { locator, selector }) : null;
  const textTarget =
    text === undefined ? null : tab.page.getByText(text).first();
  const deadline = timeout ? performance.now() + timeout : Infinity;
  while (!tab.page.isClosed()) {
    if (locator?.startsWith("aria-ref=") && !tab.refs.has(locator.slice(9)))
      throw stale();
    let matched = !target;
    if (target) {
      if (state === "visible" || state === "hidden")
        matched = (await target.isVisible()) === (state === "visible");
      else {
        const attached = target.count
          ? (await target.count()) > 0
          : await target.evaluate((el) => el.isConnected);
        matched = attached === (state === "attached");
      }
    }
    if (
      matched &&
      (!textTarget || (await textTarget.isVisible())) &&
      (urlIncludes === undefined || tab.page.url().includes(urlIncludes))
    )
      return;
    if (performance.now() >= deadline)
      throw new DOMException("Wait conditions did not match", "TimeoutError");
    await new Promise((resolve) =>
      setTimeout(resolve, Math.min(50, deadline - performance.now())),
    );
  }
  throw new BrowserActionError("Tab closed while waiting");
}

export async function bounded(work, timeoutMs) {
  duration(timeoutMs);
  if (!timeoutMs) return work;
  let timer;
  try {
    return await Promise.race([
      work,
      new Promise((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new DOMException("Browser operation timed out", "TimeoutError"),
            ),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function evaluateExpression(
  tab,
  expression,
  { arg, awaitPromise = true, timeoutMs, maxResultBytes = 65536 } = {},
) {
  requireInput(
    typeof expression === "function" || typeof expression === "string",
    "Expected a function or JavaScript expression",
  );
  requireInput(
    Number.isSafeInteger(maxResultBytes) && maxResultBytes >= 0,
    "Invalid result size limit",
  );
  try {
    const result = await bounded(
      tab.page.evaluate(
        async ({ source, callable, arg, awaitPromise, limit }) => {
          let read;
          try {
            read = new Function("return (" + source + "\n)");
          } catch (error) {
            if (callable || !(error instanceof SyntaxError)) throw error;
            read = () => (0, eval)(source);
          }
          let value = callable ? read()(arg) : read();
          if (awaitPromise) value = await value;
          else if (typeof value?.then === "function") {
            Promise.resolve(value).catch(() => {});
            return {};
          }
          if (value === undefined) return {};
          let json;
          try {
            json = JSON.stringify(value);
          } catch {}
          if (json === undefined)
            return { error: "Evaluation result is not JSON-serializable" };
          if (new TextEncoder().encode(json).length > limit)
            return { error: "Evaluation result exceeds maxResultBytes" };
          return { value };
        },
        {
          source: String(expression),
          callable: typeof expression === "function",
          arg,
          awaitPromise,
          limit: maxResultBytes,
        },
      ),
      timeoutMs,
    );
    if (result.error) throw new BrowserActionError(result.error);
    return result.value;
  } catch (error) {
    if (error instanceof PreviewSdkError || error.name === "TimeoutError")
      throw error;
    throw new BrowserActionError(error.message);
  }
}
