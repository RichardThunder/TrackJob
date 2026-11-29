import { createServer } from "node:http";
import { access, mkdtemp, rm } from "node:fs/promises";
import { constants } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { chromium } from "playwright";

async function chromiumPath() {
  const override =
    process.env.PREVIEW_SDK_CHROMIUM || process.env.TRACKJOB_PREVIEW_CHROMIUM;
  if (override) return override;
  for (const path of [
    chromium.executablePath(),
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  ]) {
    if (
      await access(path, constants.X_OK).then(
        () => true,
        () => false,
      )
    )
      return path;
  }
}

export async function withDemoSite(run) {
  const executablePath = await chromiumPath();
  const profileRoot = await mkdtemp(join(tmpdir(), "preview-example-"));
  const site = createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(
      "<!doctype html><title>Draft editor</title><button onclick=\"document.querySelector('input').focus()\">Edit</button><label>Draft <input></label>",
    );
  });
  try {
    site.listen(0, "127.0.0.1");
    await once(site, "listening");
    const url = "http://127.0.0.1:" + site.address().port;
    await run(url, {
      profileRoot,
      allowedOrigins: [url],
      launchOptions: { executablePath },
    });
  } finally {
    await new Promise((resolve) => {
      site.close(resolve);
      site.closeAllConnections();
    });
    await rm(profileRoot, { recursive: true, force: true, maxRetries: 5 });
  }
}

export function ref(snapshot, role) {
  const control = snapshot.elements.find((element) => element.role === role);
  if (!control) throw new Error("Missing demo control: " + role);
  return "aria-ref=" + control.ref;
}
