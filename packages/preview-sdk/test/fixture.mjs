import { createServer } from "node:http";
import { mkdtemp, rm, mkdir, writeFile, access } from "node:fs/promises";
import { constants } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { PreviewBrowser } from "../src/index.mjs";

const html = `<!doctype html><title>Local fixture</title><style>body{height:250vh}button{margin:5px}</style>
<button id="button" onclick="this.dataset.clicked='yes'" ondblclick="this.dataset.double='yes'"
 oncontextmenu="event.preventDefault();this.dataset.right='yes'">Run</button>
<label>Name<input id="name"></label><select id="choice"><option value="a">Alpha</option><option value="b">Beta</option></select>
<input id="file" type="file"><button id="choose" onclick="file.click()">Choose</button>
<a id="popup" href="/popup" target="_blank">Popup</a>
<button id="alert" onclick="alert('message')">Alert</button>
<button id="confirm" onclick="window.answer=confirm('sure?')">Confirm</button>
<button id="prompt" onclick="window.answer=prompt('value','default')">Prompt</button>
<div id="source" draggable="true" ondragstart="event.dataTransfer.setData('text/plain','data')">source</div>
<div id="dest" ondragover="event.preventDefault()" ondrop="this.textContent='dropped'">destination</div>`;

export async function fixtureSite(t) {
  const dir = await mkdtemp(join(tmpdir(), "preview-sdk-"));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));
  const server = createServer((req,res) => {
    if (req.url === "/document.svg") {
      res.writeHead(200, { "Content-Type": "image/svg+xml" });
      return res.end('<svg xmlns="http://www.w3.org/2000/svg"><title>Vector</title></svg>');
    }
    if (req.url === "/fail") return req.socket.destroy();
    res.writeHead(req.url === "/missing" ? 404 : 200, { "Content-Type": "text/html" });
    if(req.url.startsWith("/slow?")) return setTimeout(()=>res.end(html),Number(new URL(req.url,"http://localhost").searchParams.get("ms")));
    res.end(html);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const url = "http://127.0.0.1:" + server.address().port;
  const uploadRoot = join(dir, "files");
  await mkdir(uploadRoot);
  const file = join(uploadRoot, "sample.txt");
  await writeFile(file, "sample");
  let executablePath = process.env.PREVIEW_SDK_CHROMIUM || process.env.TRACKJOB_PREVIEW_CHROMIUM;
  if (!executablePath) {
    for (const candidate of [chromium.executablePath(), "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"]) {
      if (await access(candidate, constants.X_OK).then(() => true, () => false)) { executablePath = candidate; break; }
    }
  }
  return { dir, file, url, uploadRoot, executablePath };
}

export async function fixture(t, options = {}) {
  const { dir, file, url, uploadRoot, executablePath } = await fixtureSite(t);
  const browser = new PreviewBrowser({ profileRoot: join(dir, "profiles"), uploadRoot, allowedOrigins: [url],
    launchOptions: { executablePath, headless: true }, timeoutMs: 5000, ...options });
  t.after(() => browser.close());
  const session = await browser.open("test");
  await session.navigate(url);
  return { browser, session, url, file, dir };
}
