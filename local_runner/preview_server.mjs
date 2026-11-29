import { createServer } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { PreviewBrowser } from "../packages/preview-sdk/src/index.mjs";
import { runBrowserOperation } from "./browser_operation.mjs";

const token = process.env.TRACKJOB_PREVIEW_TOKEN;
if (!token) throw new Error("TRACKJOB_PREVIEW_TOKEN is required");
const profileRoot = process.env.TRACKJOB_PREVIEW_PROFILES;
const uploadRoot = resolve(process.env.TRACKJOB_PREVIEW_UPLOAD_ROOT ?? "/vault/upload");
const chrome = process.env.TRACKJOB_PREVIEW_CHROMIUM;
const browser = new PreviewBrowser({
  profileRoot,
  launchOptions: chrome ? { executablePath: chrome } : {},
});

function authorized(value = "") {
  const actual = Buffer.from(value);
  const expected = Buffer.from("Bearer " + token);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

// Match the existing workflow browser interface so checkpoints and receipt validation
// stay in the runner, regardless of which browser executes a request.
function pageAdapter(page) {
  return {
    url: async () => page.url(),
    title: () => page.title(),
    goto: (url) => page.goto(url, { waitUntil: "domcontentloaded" }),
    waitForSelector: (selector, options) => page.locator(selector).first().waitFor(options),
    evaluate: (fn, args) => page.evaluate(fn, args),
    fill: (selector, value) => page.locator(selector).fill(value),
    selectOption: (selector, value) => page.locator(selector).selectOption(value),
    click: (selector) => page.locator(selector).click(),
    async setInputFiles(selector, paths) {
      const root = await realpath(uploadRoot);
      const verified = await Promise.all(paths.map(async (file) => {
        const path = await realpath(file);
        if (!path.startsWith(root + sep) || !(await stat(path)).isFile()) {
          throw new Error("Invalid upload path");
        }
        return path;
      }));
      await page.locator(selector).setInputFiles(verified);
    },
    snapshot: () => page.locator("body").ariaSnapshot(),
    close: () => page.close(),
  };
}

async function runOperation(input) {
  let session;
  let image;
  try {
    session = input.space ? browser.get(input.space) : null;
    if (!session) {
      if (input.space || input.op !== "open") {
        return { ok: false, space: input.space ?? null, reason: "原 Preview 工作空间已关闭，请核实现场" };
      }
      session = await browser.open(input.name);
    }
    if (input.op === "handoff") await session.handoff();
    else if (input.op === "finish") await session.close();
    else {
      const result = await session.agent((page) => runBrowserOperation(
        input,
        { newPage: async () => pageAdapter(await session.context.newPage()) },
        pageAdapter(page),
        async () => { image = (await page.screenshot()).toString("base64"); },
      ), { resume: input.resume });
      return { ok: true, space: session.id, result, image };
    }
    return { ok: true, space: session.id, result: {} };
  } catch (error) {
    const reason = error.name === "BrowserControlInterrupted" || session?.control.controller
      ? "浏览器正由用户接手，请先交还后继续任务"
      : "Preview 页面未达到预期状态，请检查原空间";
    return { ok: false, space: session?.id ?? input.space ?? null, reason };
  }
}

async function bodyOf(request) {
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 256 * 1024) throw new Error("Request too large");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString());
}

const server = createServer(async (request, response) => {
  const reply = (status, data) => {
    response.writeHead(status, {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    });
    response.end(JSON.stringify(data));
  };
  if (!authorized(request.headers.authorization)) return reply(403, { error: "Forbidden" });
  if (request.method !== "POST") return reply(405, { error: "Method not allowed" });
  try {
    const data = await bodyOf(request);
    if (request.url === "/operations") return reply(200, await runOperation(data));
    if (request.url !== "/viewer") return reply(404, { error: "Unknown route" });
    const session = browser.get(data.space);
    if (!session) return reply(404, { error: "原 Preview 工作空间已关闭" });
    switch (data.action) {
      case "view": return reply(200, await session.view(data.after, data.viewer));
      case "take": await session.take(data.viewer); break;
      case "release": await session.release(data.viewer); break;
      case "input": await session.input(data.viewer, data.event); break;
      default: return reply(400, { error: "未知的浏览器操作" });
    }
    return reply(200, { ok: true });
  } catch (error) {
    return reply(409, { error: error.name === "BrowserControlInterrupted"
      ? "此标签页由另一窗口控制，请在原窗口交还"
      : "Preview 请求未完成，请核对浏览器状态" });
  }
});
server.listen(Number(process.env.PORT ?? 8003), process.env.HOST ?? "127.0.0.1");
for (const signal of ["SIGTERM", "SIGINT"]) {
  process.once(signal, async () => {
    server.close();
    await browser.close();
  });
}
