import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { once } from "node:events";
import { access } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { fixtureSite } from "./fixture.mjs";

test("legacy runner operations and human viewer use the SDK together", async (t) => {
  const legacyServerPath = fileURLToPath(new URL("../../../local_runner/preview_server.mjs", import.meta.url));
  try {
    await access(legacyServerPath);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    t.skip("TrackJob host runner not present in standalone repository");
    return;
  }
  const { url, uploadRoot, dir, executablePath } = await fixtureSite(t);
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  const token = "legacy-test-token";
  const child = spawn(
    process.execPath,
    [legacyServerPath],
    {
      env: {
        ...process.env,
        HOST: "127.0.0.1",
        PORT: String(port),
        TRACKJOB_PREVIEW_TOKEN: token,
        TRACKJOB_PREVIEW_PROFILES: join(dir, "legacy-profiles"),
        TRACKJOB_PREVIEW_UPLOAD_ROOT: uploadRoot,
        TRACKJOB_PREVIEW_CHROMIUM: executablePath ?? "",
      },
      stdio: ["ignore", "ignore", "pipe"],
    },
  );
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (chunk) => {
    stderr += chunk;
  });
  const exited = once(child, "exit");
  t.after(async () => {
    child.kill("SIGTERM");
    const force = setTimeout(() => child.kill("SIGKILL"), 5000);
    try {
      assert.deepEqual(await exited, [0, null], stderr);
    } finally {
      clearTimeout(force);
    }
  });
  const endpoint = "http://127.0.0.1:" + port;
  const deadline = Date.now() + 10000;
  while (true) {
    if (child.exitCode !== null) assert.fail(stderr);
    const response = await fetch(endpoint).catch(() => null);
    if (response) {
      assert.equal(response.status, 403);
      await response.body.cancel();
      break;
    }
    assert.ok(Date.now() < deadline, "runner readiness timed out: " + stderr);
    await delay(25);
  }

  async function post(path, data) {
    const response = await fetch(endpoint + path, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(data),
      signal: AbortSignal.timeout(10000),
    });
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    assert.notEqual(result.ok, false, JSON.stringify(result));
    return result;
  }
  const origins = [url];
  const { space, result } = await post("/operations", {
    op: "open",
    name: "legacy",
    url,
    origins,
  });
  assert.equal(result.title, "Local fixture");
  const op = (op, args) => post("/operations", { op, space, origins, ...args });
  const viewer = (action, args) =>
    post("/viewer", { action, space, viewer: "human", ...args });
  await op("write", {
    actions: [{ kind: "fill", selector: "#name", value: "legacy" }],
  });
  const read = (resume) =>
    op("read", { args: { selectors: { buttons: "#button" } }, resume });
  assert.deepEqual((await read()).result.values.buttons, ["Run"]);
  await op("handoff");
  await viewer("take");
  assert.equal((await viewer("view")).owner, "human");
  await viewer("input", { event: { type: "text", text: "-viewer" } });
  await viewer("release");
  const resumed = await read(true);
  assert.equal(
    resumed.result.controls.find((c) => c.selector === "#name").value,
    "legacy-viewer",
  );
  await op("finish");
});
